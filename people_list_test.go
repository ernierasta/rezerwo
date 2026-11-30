package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gorilla/mux"
	"github.com/gorilla/sessions"
)

// Lista zapisanych: pod opcjami pola z people_list są imiona i nazwiska
// (gości i osób dopisanych przez menedżera), nigdy e-maile; pole bez
// ustawienia nie zdradza nikogo; /live oddaje listy na bieżąco.
func TestGuestPeopleList(t *testing.T) {
	if err := LoadLocales(); err != nil {
		t.Fatal(err)
	}
	db := newTestDB(t)
	userID := addUser(t, db, "org@example.com", "org")
	content := `[
	 {"type":"text","name":"name-REQUIRED","label":"Imię"},
	 {"type":"text","name":"surname-REQUIRED","label":"Nazwisko"},
	 {"type":"text","subtype":"email","name":"email-REQUIRED","label":"E-mail"},
	 {"type":"checkbox-group","name":"funkcje","label":"Pomoc","people_list":true,"people_slots":true,"panel_goal":3,"values":[{"label":"Szatnia","value":"szatnia"},{"label":"Bufet","value":"bufet"},{"label":"Kuchnia","value":"kuchnia"}]},
	 {"type":"checkbox-group","name":"inne","label":"Inne","people_list":true,"values":[{"label":"Tak","value":"tak"}]},
	 {"type":"checkbox-group","name":"zgoda","label":"Zgoda","values":[{"label":"Tak","value":"tak"}]}
	]`
	templID := must(t)(db.FormTemplateAdd(&FormTemplate{Name: "Bal", URL: "bal", Content: ToNS(content), UserID: userID, CreatedDate: 1}))
	fieldIDs := map[string]int64{}
	for _, n := range []string{"name-REQUIRED", "surname-REQUIRED", "email-REQUIRED", "funkcje", "inne", "zgoda"} {
		fieldIDs[n] = must(t)(db.FormFieldAdd(&FormField{Name: n, Display: n, Type: "text", FormTemplateID: templID}))
	}
	if _, err := db.DB.Exec(`UPDATE formtemplates SET language='en' WHERE id=$1`, templID); err != nil {
		t.Fatal(err)
	}
	cs := sessions.NewCookieStore([]byte("0123456789abcdef0123456789abcdef"))
	router := mux.NewRouter()
	router.HandleFunc("/form/{userurl}/{formurl}/send", GuestFormSendAPI(db, MailConfig{}))
	router.HandleFunc("/form/{userurl}/{formurl}/live", GuestFormLiveAPI(db, cs))
	router.HandleFunc("/form/{userurl}/{formurl}", GuestFormPage(db, cs))

	send := func(name, surname, email string, funkcje ...string) {
		t.Helper()
		body, _ := json.Marshal(gformSendMsg{Data: []FormAnswersJson{
			{Name: "name-REQUIRED", UserData: []string{name}}, {Name: "surname-REQUIRED", UserData: []string{surname}},
			{Name: "email-REQUIRED", UserData: []string{email}}, {Name: "funkcje", UserData: funkcje},
			{Name: "zgoda", UserData: []string{"tak"}},
		}})
		w := httptest.NewRecorder()
		router.ServeHTTP(w, httptest.NewRequest("POST", "/form/org/bal/send", bytes.NewReader(body)))
		if w.Code != http.StatusOK {
			t.Fatalf("send: %d %s", w.Code, w.Body)
		}
	}
	send("Jan", "Nowak", "jan@example.com", "szatnia", "bufet")
	send("Anna", "Kowalska", "anna@example.com", "szatnia")

	// osoba dopisana przez menedżera
	fid := must(t)(db.FormAdd(&Form{Name: ToNS("Ewa"), Surname: ToNS("Zając"), Email: ToNS("ewa@example.com"), CreatedDate: 1,
		UserID: userID, FormTemplateID: templID, AddedBy: ToNI(7)}))
	if err := db.FormAnswerSet(&FormAnswer{Value: ToNS("bufet"), FormFieldID: fieldIDs["funkcje"], FormID: fid, AddedBy: ToNI(7)}); err != nil {
		t.Fatal(err)
	}

	w := liveGet(t, router, "/form/org/bal/live", "")
	if w.Code != http.StatusOK {
		t.Fatalf("live: %d %s", w.Code, w.Body)
	}
	if strings.Contains(w.Body.String(), "@example.com") {
		t.Errorf("live leaks e-mails: %s", w.Body)
	}
	var r struct {
		Fields map[string]liveField `json:"fields"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &r); err != nil {
		t.Fatal(err)
	}
	p := r.Fields["funkcje"].People
	if got := strings.Join(p["szatnia"], "|"); got != "Anna Kowalska|Jan Nowak" {
		t.Errorf("szatnia = %q", got)
	}
	if got := strings.Join(p["bufet"], "|"); got != "Jan Nowak|Ewa Zając" {
		t.Errorf("bufet = %q", got)
	}
	if _, ok := r.Fields["zgoda"]; ok {
		t.Error("field without people_list must not list people")
	}

	w = httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequest("GET", "/form/org/bal", nil))
	page := w.Body.String()
	if !strings.Contains(page, `data-live="/form/org/bal/live"`) {
		t.Error("form page with a people list does not poll its live state")
	}
	if !strings.Contains(page, "ff-people-list") || !strings.Contains(page, "<li>Ewa Zając</li>") {
		t.Error("people list not rendered on the guest page")
	}
	// cel 3: szatnia 2 osoby + 1 puste, bufet 2 + 1, kuchnia 3 puste
	if n := strings.Count(page, `class="fpl-slot"`); n != 5 {
		t.Errorf("empty places = %d, want 5", n)
	}
	// pusta lista bez pustych miejsc się nie pokazuje
	if !strings.Contains(page, `class="fpl empty" data-v="tak"`) {
		t.Error("empty list without places must be hidden")
	}
	if strings.Contains(page, "jan@example.com") {
		t.Error("guest page leaks e-mails")
	}
}

// Pole liczbowe z listą zapisanych: gość deklaruje liczbę osób i może podać
// ich imiona (nieobowiązkowe, pierwsza osoba to on sam). Lista pokazuje
// wszystkie osoby, bez imienia jako "osoba od: …"; liczba zostaje zwykłą
// odpowiedzią; poprawka i usunięcie zgłoszenia zmieniają też imiona.
func TestGuestPeopleNumber(t *testing.T) {
	if err := LoadLocales(); err != nil {
		t.Fatal(err)
	}
	db := newTestDB(t)
	userID := addUser(t, db, "org@example.com", "org")
	content := `[
	 {"type":"text","name":"name-REQUIRED","label":"Imię"},
	 {"type":"text","name":"surname-REQUIRED","label":"Nazwisko"},
	 {"type":"text","subtype":"email","name":"email-REQUIRED","label":"E-mail"},
	 {"type":"number","name":"przed","label":"Przygotowanie","min":"0","people_list":true,"people_slots":true,"panel_goal":8},
	 {"type":"number","name":"ciasto","label":"Ciasto","min":"0"}
	]`
	templID := must(t)(db.FormTemplateAdd(&FormTemplate{Name: "Bal", URL: "bal", Content: ToNS(content), UserID: userID, CreatedDate: 1}))
	fieldIDs := map[string]int64{}
	for _, n := range []string{"name-REQUIRED", "surname-REQUIRED", "email-REQUIRED", "przed", "ciasto"} {
		fieldIDs[n] = must(t)(db.FormFieldAdd(&FormField{Name: n, Display: n, Type: "text", FormTemplateID: templID}))
	}
	cs := sessions.NewCookieStore([]byte("0123456789abcdef0123456789abcdef"))
	router := mux.NewRouter()
	router.HandleFunc("/form/{userurl}/{formurl}/send", GuestFormSendAPI(db, MailConfig{}))
	router.HandleFunc("/form/{userurl}/{formurl}/live", GuestFormLiveAPI(db, cs))
	router.HandleFunc("/form/{userurl}/{formurl}", GuestFormPage(db, cs))

	post := func(msg gformSendMsg) map[string]interface{} {
		t.Helper()
		body, _ := json.Marshal(msg)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, httptest.NewRequest("POST", "/form/org/bal/send", bytes.NewReader(body)))
		if w.Code != http.StatusOK {
			t.Fatalf("send: %d %s", w.Code, w.Body)
		}
		var r map[string]interface{}
		json.Unmarshal(w.Body.Bytes(), &r)
		return r
	}
	data := func(name, surname, email, przed string, people ...string) []FormAnswersJson {
		return []FormAnswersJson{
			{Name: "name-REQUIRED", UserData: []string{name}}, {Name: "surname-REQUIRED", UserData: []string{surname}},
			{Name: "email-REQUIRED", UserData: []string{email}}, {Name: "przed", UserData: []string{przed}, People: people},
			{Name: "ciasto", UserData: []string{"1"}},
		}
	}
	// pierwsza pusta = sam zgłaszający; imiona ponad liczbę osób odpadają
	post(gformSendMsg{Data: data("Lenka", "Padychová", "lenka@example.com", "2", "", " Petr  Padych ", "Nadmiarowy")})
	// pierwsza osoba to ktoś inny, dwie kolejne bez imion
	post(gformSendMsg{Data: data("Jan", "Nowak", "jan@example.com", "3", "Ewa Nowak", "", "")})
	// zgłaszający wpisany w pierwsze pole - zapisujemy jako pusty
	post(gformSendMsg{Data: data("Anna", "Kowalska", "anna@example.com", "1", "anna kowalska")})
	post(gformSendMsg{Data: data("Olga", "Zero", "olga@example.com", "0", "Ktoś")})

	live := func() liveField {
		t.Helper()
		w := liveGet(t, router, "/form/org/bal/live", "")
		var r struct {
			Fields map[string]liveField `json:"fields"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &r); err != nil {
			t.Fatal(err)
		}
		if strings.Contains(w.Body.String(), "@example.com") {
			t.Errorf("live leaks e-mails: %s", w.Body)
		}
		if _, ok := r.Fields["ciasto"]; ok {
			t.Error("number field without people_list must not list people")
		}
		return r.Fields["przed"]
	}
	lf := live()
	want := "Anna Kowalska|Ewa Nowak|osoba od: Ewa Nowak|osoba od: Ewa Nowak|Lenka Padychová|Petr Padych"
	if got := strings.Join(lf.People[""], "|"); got != want {
		t.Errorf("people = %q, want %q", got, want)
	}
	if lf.N != 6 {
		t.Errorf("n = %d, want 6", lf.N)
	}

	pp, err := db.FormPeopleForTemplate(templID)
	if err != nil {
		t.Fatal(err)
	}
	var stored []string
	for _, p := range pp {
		stored = append(stored, fmt.Sprintf("%d:%s", p.Idx, p.Name))
	}
	if got := strings.Join(stored, "|"); got != "1:Petr Padych|0:Ewa Nowak" {
		t.Errorf("stored = %q", got)
	}

	w := httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequest("GET", "/form/org/bal", nil))
	page := w.Body.String()
	for _, s := range []string{`class="ff-pnames" data-max="20"`, `data-n="6"`, "<li>Petr Padych</li>", "<li>osoba od: Ewa Nowak</li>"} {
		if !strings.Contains(page, s) {
			t.Errorf("guest page without %q", s)
		}
	}
	if n := strings.Count(page, `class="fpl-slot"`); n != 2 {
		t.Errorf("empty places = %d, want 2 (goal 8, 6 people)", n)
	}

	// poprawka bez liczby: "zastąp" ją czyści, "dopisz" niczego nie zmienia
	r := post(gformSendMsg{Data: data("Lenka", "Padychová", "lenka@example.com", "")})
	if add, ok := r["add"].([]interface{}); !ok || len(add) != 0 {
		t.Errorf("resubmit add without number: %v", r)
	}
	// zmiana imienia widać w oknie zmian
	r = post(gformSendMsg{Data: data("Lenka", "Padychová", "lenka@example.com", "2", "", "Pavel Padych")})
	ch, _ := json.Marshal(r["changes"])
	if !strings.Contains(string(ch), `"new":"2 (Pavel Padych)","old":"2 (Petr Padych)"`) {
		t.Errorf("changes = %s", ch)
	}
	// "dopisz" z pustym drugim polem zostawia poprzednie imię
	post(gformSendMsg{Data: data("Lenka", "Padychová", "lenka@example.com", "3", "", "", "Iva"), Confirm: true, Mode: "add"})
	if got := strings.Join(formPeople(db, 1)["przed"], "|"); got != "|Petr Padych|Iva" {
		t.Errorf("after add = %q", got)
	}
	// zastąp z mniejszą liczbą: imiona ponad liczbę znikają
	post(gformSendMsg{Data: data("Lenka", "Padychová", "lenka@example.com", "1", "", "Petr Padych", "Iva"), Confirm: true, Mode: "replace"})
	if got := formPeople(db, 1)["przed"]; len(got) != 0 {
		t.Errorf("after replace = %q", got)
	}

	// wyniki w panelu: imiona przy liczbie
	sch := loadAnswerSchema(db, FormTemplate{ID: templID, Content: ToNS(content)}, "pl")
	user, _ := db.UserGetByURL("org")
	for _, row := range answerRows(db, user, FormTemplate{ID: templID, Content: ToNS(content)}, sch) {
		if row.Surname == "Nowak" {
			if got := strings.Join(row.People["przed"], "|"); got != "Ewa Nowak" {
				t.Errorf("answers people = %q", got)
			}
		}
	}

	// usunięcie zgłoszenia usuwa imiona
	if err := db.FormDelWithAnswers(2, templID); err != nil {
		t.Fatal(err)
	}
	if pp, _ := db.FormPeopleForTemplate(templID); len(pp) != 0 {
		t.Errorf("people left after delete: %v", pp)
	}
}
