package main

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/mux"
	"github.com/gorilla/sessions"
)

// Stały link dla gości na stronie imprezy i kody QR imprezy i formularza.
func TestLinkQR(t *testing.T) {
	if err := LoadLocales(); err != nil {
		t.Fatal(err)
	}
	db := newTestDB(t)
	h, _ := hashPassword("owner-pass")
	orgID := must(t)(db.UserAdd(&User{Email: "org@example.com", URL: "org", Passwd: h}))
	ev := addEvent(t, db, orgID, "Bal Polski")
	next := addEvent(t, db, orgID, "Piknik")
	form := must(t)(db.FormTemplateAdd(&FormTemplate{Name: "Zgłoszenie", URL: "zgloszenie", Content: ToNS(`[]`), UserID: orgID, CreatedDate: 1}))
	other := addUser(t, db, "x@example.com", "x")
	foreign := addEvent(t, db, other, "Cudza")
	foreignForm := must(t)(db.FormTemplateAdd(&FormTemplate{Name: "Cudzy", URL: "cudzy", Content: ToNS(`[]`), UserID: other, CreatedDate: 1}))

	now := time.Now().Unix()
	sale := func(id, from, to int64) {
		t.Helper()
		if _, err := db.DB.Exec(`UPDATE events SET from_date=$1, to_date=$2 WHERE id=$3`, from, to, id); err != nil {
			t.Fatal(err)
		}
	}
	sale(ev, now-100, now+100000)
	sale(next, now+200000, now+300000)

	cs := sessions.NewCookieStore([]byte("0123456789abcdef0123456789abcdef"))
	rtr := mux.NewRouter()
	rtr.HandleFunc("/admin/events/{id:[0-9]+}", EventPage(db, cs))
	rtr.HandleFunc("/admin/forms/{id:[0-9]+}", FormPage(db, cs))
	rtr.HandleFunc("/api/events/{id:[0-9]+}/qr.{ext:png|svg}", EventQRAPI(db, cs)).Methods("GET")
	rtr.HandleFunc("/api/forms/{id:[0-9]+}/qr.{ext:png|svg}", FormQRAPI(db, cs)).Methods("GET")
	rtr.HandleFunc("/api/login", LoginAPI(db, cs))
	do := func(method, path, body string, cookies []*http.Cookie) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, bytes.NewBufferString(body))
		for _, c := range cookies {
			req.AddCookie(c)
		}
		rec := httptest.NewRecorder()
		rtr.ServeHTTP(rec, req)
		return rec
	}
	owner := do("POST", "/api/login", `{"email":"org@example.com","password":"owner-pass"}`, nil).Result().Cookies()

	page := do("GET", "/admin/events/"+itoa(ev), "", owner).Body.String()
	for _, want := range []string{`>http://example.com/res/org</a>`, `id="event-link-note" hidden`, `/api/events/` + itoa(ev) + `/qr.png?download=1`} {
		if !strings.Contains(page, want) {
			t.Errorf("event page: no %q", want)
		}
	}
	// druga edycja: link pokazuje na razie tę w sprzedaży
	if page := do("GET", "/admin/events/"+itoa(next), "", owner).Body.String(); !strings.Contains(page, T("pl", "event.link_other", "Bal Polski")) {
		t.Error("no note about the other event on sale")
	}
	sale(ev, 1, 2)
	if page := do("GET", "/admin/events/"+itoa(ev), "", owner).Body.String(); !strings.Contains(page, T("pl", "event.link_none")) {
		t.Error("no note about closed sales")
	}
	if page := do("GET", "/admin/forms/"+itoa(form), "", owner).Body.String(); !strings.Contains(page, `http://example.com/form/org/zgloszenie`) ||
		!strings.Contains(page, `/api/forms/`+itoa(form)+`/qr.svg?download=1`) {
		t.Error("form page: no QR section")
	}

	for path, file := range map[string]string{
		"/api/events/" + itoa(ev) + "/qr":  "qr-org",
		"/api/forms/" + itoa(form) + "/qr": "qr-org-zgloszenie",
	} {
		png := do("GET", path+".png?download=1", "", owner)
		if png.Code != 200 || !bytes.HasPrefix(png.Body.Bytes(), []byte("\x89PNG")) ||
			!strings.Contains(png.Header().Get("Content-Disposition"), `"`+file+`.png"`) {
			t.Errorf("%s.png: %d %v", path, png.Code, png.Header())
		}
		svg := do("GET", path+".svg", "", owner)
		if svg.Code != 200 || svg.Header().Get("Content-Type") != "image/svg+xml" || !strings.Contains(svg.Body.String(), "<svg") {
			t.Errorf("%s.svg: %d %v", path, svg.Code, svg.Header())
		}
		if rec := do("GET", path+".png", "", nil); rec.Code == 200 {
			t.Errorf("%s.png without login: 200", path)
		}
	}
	for _, path := range []string{"/api/events/" + itoa(foreign), "/api/forms/" + itoa(foreignForm)} {
		if rec := do("GET", path+"/qr.png", "", owner); rec.Code != 404 {
			t.Errorf("foreign %s: %d", path, rec.Code)
		}
	}
}
