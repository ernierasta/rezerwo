package main

// Panel superadmina: dostęp tylko dla e-maili z config.toml, dodawanie
// i zmiana organizacji, walidacja, przeniesienie media/<url>/.

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gorilla/mux"
	"github.com/gorilla/sessions"
)

func TestSuperAdmin(t *testing.T) {
	db := newTestDB(t)
	if err := LoadLocales(); err != nil {
		t.Fatal(err)
	}
	h, _ := hashPassword("super-pass")
	must(t)(db.UserAdd(&User{Email: "boss@example.com", URL: "boss", Passwd: h}))
	h2, _ := hashPassword("plain-pass")
	plainID := must(t)(db.UserAdd(&User{Email: "plain@example.com", URL: "plain", Passwd: h2}))
	SetSuperAdmins([]string{" Boss@Example.com "})
	t.Cleanup(func() { SetSuperAdmins(nil) })

	// media/ względem katalogu roboczego - test w katalogu tymczasowym
	wd, _ := os.Getwd()
	tmp := t.TempDir()
	for _, d := range []string{"tmpl", "locales", "js", "css"} {
		os.Symlink(filepath.Join(wd, d), filepath.Join(tmp, d))
	}
	os.Chdir(tmp)
	t.Cleanup(func() { os.Chdir(wd) })

	cs := sessions.NewCookieStore([]byte("0123456789abcdef0123456789abcdef"))
	rtr := mux.NewRouter()
	rtr.HandleFunc("/admin/super", SuperPage(db, cs))
	rtr.HandleFunc("/api/super/orgs", SuperOrgCreateAPI(db, cs)).Methods("POST")
	rtr.HandleFunc("/api/super/orgs/{id:[0-9]+}", SuperOrgSaveAPI(db, cs)).Methods("POST")
	rtr.HandleFunc("/api/super/orgs/{id:[0-9]+}/login", SuperLoginAsAPI(db, cs)).Methods("POST")
	rtr.HandleFunc("/admin/super/return", SuperReturn(db, cs)).Methods("POST")
	rtr.HandleFunc("/admin", func(w http.ResponseWriter, r *http.Request) {
		if l, ok := sessionLogin(r, db, cs); ok {
			w.Write([]byte(l.Email + "|" + l.SuperFrom))
		}
	})
	rtr.HandleFunc("/api/login", LoginAPI(db, cs))

	do := func(method, path, body string, cookies []*http.Cookie) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, path, bytes.NewBufferString(body))
		for _, c := range cookies {
			req.AddCookie(c)
		}
		rec := httptest.NewRecorder()
		rtr.ServeHTTP(rec, req)
		return rec
	}
	login := func(email, pass string) []*http.Cookie {
		t.Helper()
		rec := do("POST", "/api/login", `{"email":"`+email+`","password":"`+pass+`"}`, nil)
		if rec.Code != 200 {
			t.Fatalf("login %s: %d %s", email, rec.Code, rec.Body)
		}
		return rec.Result().Cookies()
	}

	// bez sesji i zwykła organizacja - brak dostępu
	if rec := do("GET", "/admin/super", "", nil); rec.Code != http.StatusSeeOther {
		t.Errorf("no session: %d", rec.Code)
	}
	plain := login("plain@example.com", "plain-pass")
	if rec := do("GET", "/admin/super", "", plain); rec.Code != http.StatusNotFound {
		t.Errorf("plain org page: %d", rec.Code)
	}
	if rec := do("POST", "/api/super/orgs", `{"email":"x@example.com","url":"xx","organization":"X","password":"dlugiehaslo"}`, plain); rec.Code != http.StatusForbidden {
		t.Errorf("plain org create: %d", rec.Code)
	}

	boss := login("boss@example.com", "super-pass")
	if rec := do("GET", "/admin/super", "", boss); rec.Code != 200 || !strings.Contains(rec.Body.String(), "plain@example.com") {
		t.Fatalf("super page: %d", rec.Code)
	}

	// walidacja
	for _, body := range []string{
		`{"email":"zly","url":"nowa","organization":"N","password":"dlugiehaslo"}`,
		`{"email":"PLAIN@example.com","url":"nowa","organization":"N","password":"dlugiehaslo"}`,
		`{"email":"n@example.com","url":"Zła url","organization":"N","password":"dlugiehaslo"}`,
		`{"email":"n@example.com","url":"plain","organization":"N","password":"dlugiehaslo"}`,
		`{"email":"n@example.com","url":"nowa","organization":"","password":"dlugiehaslo"}`,
		`{"email":"n@example.com","url":"nowa","organization":"N","password":"krotkie"}`,
	} {
		if rec := do("POST", "/api/super/orgs", body, boss); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: %d, want 400", body, rec.Code)
		}
	}

	rec := do("POST", "/api/super/orgs", `{"email":" Nowa@Example.com ","url":"nowa","organization":"Nowa Org","phone":"123","alt_email":"info@example.com","password":"haslo-nowej"}`, boss)
	if rec.Code != 200 {
		t.Fatalf("create: %d %s", rec.Code, rec.Body)
	}
	u, err := db.UserGetByEmail("nowa@example.com")
	if err != nil || u.URL != "nowa" || u.Organization.String != "Nowa Org" || u.Phone.String != "123" || u.AltEmail.String != "info@example.com" {
		t.Fatalf("created org: %+v %v", u, err)
	}
	login("nowa@example.com", "haslo-nowej")

	// zmiana: puste hasło zostaje, url przenosi media/
	os.MkdirAll(filepath.Join("media", "plain", "email"), 0o755)
	os.WriteFile(filepath.Join("media", "plain", "banner.png"), []byte("x"), 0o644)
	rec = do("POST", "/api/super/orgs/"+itoa(plainID), `{"email":"plain@example.com","url":"plain2","organization":"Plain","password":""}`, boss)
	if rec.Code != 200 {
		t.Fatalf("save: %d %s", rec.Code, rec.Body)
	}
	p, _ := db.UserGetByID(plainID)
	if p.URL != "plain2" || p.Organization.String != "Plain" {
		t.Errorf("saved: %+v", p)
	}
	if _, err := os.Stat(filepath.Join("media", "plain2", "banner.png")); err != nil {
		t.Errorf("media not moved: %v", err)
	}
	login("plain@example.com", "plain-pass")

	// nowe hasło
	if rec := do("POST", "/api/super/orgs/"+itoa(plainID), `{"email":"plain@example.com","url":"plain2","organization":"Plain","password":"zupelnie-nowe"}`, boss); rec.Code != 200 {
		t.Fatalf("new pass: %d %s", rec.Code, rec.Body)
	}
	login("plain@example.com", "zupelnie-nowe")

	// istniejący katalog docelowy blokuje zmianę adresu
	os.MkdirAll(filepath.Join("media", "zajete"), 0o755)
	if rec := do("POST", "/api/super/orgs/"+itoa(plainID), `{"email":"plain@example.com","url":"zajete","organization":"Plain"}`, boss); rec.Code != http.StatusBadRequest {
		t.Errorf("dir exists: %d", rec.Code)
	}
	if rec := do("POST", "/api/super/orgs/999", `{"email":"q@example.com","url":"qq","organization":"Q"}`, boss); rec.Code != http.StatusNotFound {
		t.Errorf("missing org: %d", rec.Code)
	}

	// zaloguj się jako: zwykła organizacja nie może
	if rec := do("POST", "/api/super/orgs/"+itoa(plainID)+"/login", "", plain); rec.Code != http.StatusForbidden {
		t.Errorf("plain login-as: %d", rec.Code)
	}
	if rec := do("POST", "/api/super/orgs/1/login", "", boss); rec.Code != http.StatusBadRequest {
		t.Errorf("login-as other superadmin: %d", rec.Code)
	}
	rec = do("POST", "/api/super/orgs/"+itoa(plainID)+"/login", "", boss)
	if rec.Code != 200 {
		t.Fatalf("login-as: %d %s", rec.Code, rec.Body)
	}
	as := rec.Result().Cookies()
	if rec := do("GET", "/admin", "", as); rec.Body.String() != "plain@example.com|boss@example.com" {
		t.Errorf("as org: %q", rec.Body)
	}
	// jako organizacja nie jest superadminem
	if rec := do("GET", "/admin/super", "", as); rec.Code != http.StatusNotFound {
		t.Errorf("super page as org: %d", rec.Code)
	}
	rec = do("POST", "/admin/super/return", "", as)
	if rec.Code != http.StatusSeeOther || rec.Header().Get("Location") != "/admin/super" {
		t.Fatalf("return: %d %s", rec.Code, rec.Header().Get("Location"))
	}
	back := rec.Result().Cookies()
	if rec := do("GET", "/admin", "", back); rec.Body.String() != "boss@example.com|" {
		t.Errorf("back: %q", rec.Body)
	}
	// zwykła sesja organizacji nie ma do czego wracać
	if rec := do("POST", "/admin/super/return", "", plain); rec.Header().Get("Location") != "/admin/login" {
		t.Errorf("return without super: %s", rec.Header().Get("Location"))
	}
	// pasek powrotu w panelu
	pr := mux.NewRouter()
	pr.HandleFunc("/admin/managers", ManagersPage(db, cs))
	req := httptest.NewRequest("GET", "/admin/managers", nil)
	for _, c := range as {
		req.AddCookie(c)
	}
	page := httptest.NewRecorder()
	pr.ServeHTTP(page, req)
	if !strings.Contains(page.Body.String(), `action="/admin/super/return"`) || !strings.Contains(page.Body.String(), "boss@example.com") {
		t.Errorf("no return bar: %d %s", page.Code, page.Body)
	}
}
