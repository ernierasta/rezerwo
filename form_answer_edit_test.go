package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gorilla/mux"
	"github.com/gorilla/sessions"
)

const editForm = `[
 {"type":"text","name":"name-REQUIRED","label":"Imię","required":true},
 {"type":"text","name":"surname-REQUIRED","label":"Nazwisko","required":true},
 {"type":"text","name":"email-REQUIRED","label":"E-mail","subtype":"email","required":true},
 {"type":"text","name":"telefon","label":"Telefon"},
 {"type":"radio-group","name":"klasa","label":"Klasa","required":true,"values":[{"label":"1","value":"1"},{"label":"2","value":"2"}]},
 {"type":"header","label":"Klasa 2","show_if":{"field":"klasa","values":["2"]}},
 {"type":"number","name":"bufet","label":"Bufet","required":true}
]`

// Administrator poprawia zgłoszenie z raportu: odpowiedzi i e-mail się
// zmieniają, zmiana trafia do historii (kto, co z czego na co), cudzy adres
// e-mail i cudze zgłoszenie są odrzucane, zapis bez zmian nie zostawia śladu.
func TestFormAnswerEdit(t *testing.T) {
	db := newTestDB(t)
	h, _ := hashPassword("owner-pass")
	orgID := must(t)(db.UserAdd(&User{Email: "org@example.com", URL: "org", Passwd: h}))
	otherID := must(t)(db.UserAdd(&User{Email: "other@example.com", URL: "other", Passwd: h}))
	ft := must(t)(db.FormTemplateAdd(&FormTemplate{Name: "Bal", URL: "bal", Content: ToNS(editForm), UserID: orgID, CreatedDate: 1}))
	ftOther := must(t)(db.FormTemplateAdd(&FormTemplate{Name: "Inny", URL: "inny", Content: ToNS(editForm), UserID: otherID, CreatedDate: 1}))
	fields := map[string]int64{}
	for _, f := range []string{"name-REQUIRED", "surname-REQUIRED", "email-REQUIRED", "telefon", "klasa", "bufet"} {
		fields[f] = must(t)(db.FormFieldAdd(&FormField{Name: f, Display: f, Type: "text", FormTemplateID: ft}))
		must(t)(db.FormFieldAdd(&FormField{Name: f, Display: f, Type: "text", FormTemplateID: ftOther}))
	}
	add := func(tmpl int64, name, surname, email, tel string) int64 {
		id := must(t)(db.FormAdd(&Form{Name: ToNS(name), Surname: ToNS(surname), Email: ToNS(email), CreatedDate: 1, UserID: orgID, FormTemplateID: tmpl}))
		for f, v := range map[string]string{"name-REQUIRED": name, "surname-REQUIRED": surname, "email-REQUIRED": email, "telefon": tel, "klasa": "1", "bufet": ""} {
			must(t)(db.FormAnswerAdd(&FormAnswer{Value: ToNS(v), FormFieldID: fields[f], FormID: id}))
		}
		return id
	}
	jan := add(ft, "Jan", "Nowak", "jan@example.com", "111")
	add(ft, "Ewa", "Lis", "ewa@example.com", "222")

	cs := sessions.NewCookieStore([]byte("0123456789abcdef0123456789abcdef"))
	rtr := mux.NewRouter()
	rtr.HandleFunc("/api/login", LoginAPI(db, cs))
	rtr.HandleFunc("/admin/forms/{id:[0-9]+}/answers/{fid:[0-9]+}/edit", FormAnswerEditPage(db, cs))
	rtr.HandleFunc("/api/forms/{id:[0-9]+}/answers", AnswersListAPI(db, cs)).Methods("GET")
	rtr.HandleFunc("/api/forms/{id:[0-9]+}/answers/{fid:[0-9]+}", FormAnswerEditAPI(db, cs)).Methods("POST")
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
	rec := do("POST", "/api/login", `{"email":"org@example.com","password":"owner-pass"}`, nil)
	if rec.Code != 200 {
		t.Fatalf("login: %d %s", rec.Code, rec.Body)
	}
	owner := rec.Result().Cookies()

	body := func(email, tel string) string {
		return `{"data":[{"name":"name-REQUIRED","userData":["Jan"]},{"name":"surname-REQUIRED","userData":["Nowak"]},` +
			`{"name":"email-REQUIRED","userData":["` + email + `"]},{"name":"telefon","userData":["` + tel + `"]},` +
			`{"name":"klasa","userData":["1"]},{"name":"bufet","userData":[]}]}`
	}
	url := "/api/forms/" + itoa(ft) + "/answers/" + itoa(jan)

	// strona poprawki: formularz z wpisanymi odpowiedziami
	if rec := do("GET", "/admin/forms/"+itoa(ft)+"/answers/"+itoa(jan)+"/edit", "", owner); rec.Code != 200 || !strings.Contains(rec.Body.String(), "data-admin") || !strings.Contains(rec.Body.String(), "111") {
		t.Fatalf("edit page: %d", rec.Code)
	}
	if rec := do("GET", "/admin/forms/"+itoa(ft)+"/answers/"+itoa(jan)+"/edit", "", nil); rec.Code == 200 {
		t.Fatalf("edit page without login: %d", rec.Code)
	}

	if rec := do("POST", url, body("ewa@example.com", "111"), owner); rec.Code != http.StatusConflict {
		t.Fatalf("e-mail of another submission: %d %s", rec.Code, rec.Body)
	}
	if rec := do("POST", url, body("jan@example.com", "111"), owner); rec.Code != 200 {
		t.Fatalf("no change: %d %s", rec.Code, rec.Body)
	}
	if rec := do("POST", "/api/forms/"+itoa(ftOther)+"/answers/"+itoa(jan), body("x@example.com", "1"), owner); rec.Code == 200 {
		t.Fatalf("other organization's form: %d", rec.Code)
	}
	if rec := do("POST", url, body("jan2@example.com", "999"), owner); rec.Code != 200 {
		t.Fatalf("edit: %d %s", rec.Code, rec.Body)
	}

	f, err := db.FormGet(jan, ft)
	if err != nil || f.Email.String != "jan2@example.com" {
		t.Fatalf("e-mail not changed: %v %q", err, f.Email.String)
	}
	if v := prevAnswers(db, f)["telefon"]; v != "999" {
		t.Fatalf("telefon = %q", v)
	}

	rec = do("GET", "/api/forms/"+itoa(ft)+"/answers", "", owner)
	var resp nAnswersResp
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	for _, r := range resp.Rows {
		switch r.ID {
		case jan:
			if len(r.Edits) != 1 || r.Edits[0].Admin != "org@example.com" || len(r.Edits[0].Changes) != 2 {
				t.Fatalf("history: %+v", r.Edits)
			}
			c := r.Edits[0].Changes[1]
			if c.Label != "Telefon" || c.Old != "111" || c.New != "999" {
				t.Fatalf("change: %+v", c)
			}
		default:
			if len(r.Edits) != 0 {
				t.Fatalf("untouched row has history: %+v", r.Edits)
			}
		}
	}

	// funkcja innej klasy (pole sekcji "Klasa 2") bez zaznaczania tej klasy:
	// zapisuje się, a wymagana nie jest, bo gość klasy 1 jej nie widzi
	withBufet := strings.Replace(body("jan2@example.com", "999"), `"bufet","userData":[]`, `"bufet","userData":["2"]`, 1)
	if rec := do("POST", url, withBufet, owner); rec.Code != 200 {
		t.Fatalf("out-of-condition field: %d %s", rec.Code, rec.Body)
	}
	if a := prevAnswers(db, f); a["bufet"] != "2" || a["klasa"] != "1" {
		t.Fatalf("out-of-condition field not saved: %q / %q", a["bufet"], a["klasa"])
	}
	if rec := do("POST", url, strings.Replace(withBufet, `"userData":["2"]`, `"userData":["x"]`, 1), owner); rec.Code != 400 {
		t.Fatalf("bad number outside condition accepted: %d", rec.Code)
	}

	// skasowanie zgłoszenia zabiera jego historię
	if err := db.FormDel(jan, ft); err != nil {
		t.Fatal(err)
	}
	if ll, _ := db.FormEditLogGetForTmpl(ft); len(ll) != 0 {
		t.Fatalf("log left after delete: %d", len(ll))
	}
}
