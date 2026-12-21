package main

// Mail z raportu (report_mail.go): treść zmieniona tylko na jedną wysyłkę nie
// może trafić do katalogu, a nowy mail zapisuje się z gotową treścią.

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gorilla/mux"
	"github.com/gorilla/sessions"
)

func TestReportMail(t *testing.T) {
	if err := LoadLocales(); err != nil {
		t.Fatal(err)
	}
	db := newTestDB(t)
	sent := captureMails(t)
	conf := MailConfig{Server: "smtp.test", From: "system@example.com"}
	cs := sessions.NewCookieStore([]byte("0123456789abcdef0123456789abcdef"))
	userID := addUser(t, db, "org@example.com", "org")
	otherID := addUser(t, db, "obca@example.com", "obca")

	addMail := func(owner int64, related, text string) int64 {
		return must(t)(db.NotificationAdd(&Notification{Name: "Potwierdzenie", Type: "mail", RelatedTo: related,
			Title: ToNS("Temat"), Text: text, CreatedDate: 1, UserID: owner}))
	}
	eventMail := addMail(userID, "events", "<p>{{.Name}}</p>")
	formMail := addMail(userID, "forms", "<p>{{.Name}}</p>")
	foreign := addMail(otherID, "events", "<p>obcy</p>")

	eventID := addEvent(t, db, userID, "Bal")
	roomID := addRoom(t, db, "sala", 2)
	if err := db.RoomAddToEventUnsafe(roomID, eventID); err != nil {
		t.Fatal(err)
	}
	custID := must(t)(db.CustomerAdd(&Customer{Email: "kupiec@example.com", Name: ToNS("Ewa"), Surname: ToNS("Nowak")}))
	resID := must(t)(db.ReservationAdd(&Reservation{Status: "ordered", FurnitureID: chair(t, db, roomID, 1),
		EventID: eventID, CustomerID: custID, Price: ToNI(100), Currency: ToNS("Kč")}))
	templID := must(t)(db.FormTemplateAdd(&FormTemplate{Name: "Deklaracja", URL: "dekl", UserID: userID, CreatedDate: 1,
		Content: ToNS(`[{"type":"text","name":"uwagi","label":"Uwagi"}]`)}))
	formID := must(t)(db.FormAdd(&Form{Name: ToNS("Jan"), Surname: ToNS("Kowalski"), Email: ToNS("jan@example.com"),
		CreatedDate: 1, UserID: userID, FormTemplateID: templID}))

	rtr := mux.NewRouter()
	rtr.HandleFunc("/api/events/{id:[0-9]+}/reservations/mail", ReservationsMailSourceAPI(db, cs)).Methods("GET")
	rtr.HandleFunc("/api/events/{id:[0-9]+}/reservations/mail", ReservationsMailAPI(db, conf, cs)).Methods("POST")
	rtr.HandleFunc("/api/events/{id:[0-9]+}/reservations/mail/preview", ReservationsMailPreviewAPI(db, cs))
	rtr.HandleFunc("/api/forms/{id:[0-9]+}/answers/mail", AnswersMailSourceAPI(db, cs)).Methods("GET")
	rtr.HandleFunc("/api/forms/{id:[0-9]+}/answers/mail", AnswersMailAPI(db, conf, cs)).Methods("POST")
	rtr.HandleFunc("/api/forms/{id:[0-9]+}/answers/mail/preview", AnswersMailPreviewAPI(db, cs))
	rtr.HandleFunc("/api/mails", MailCreateAPI(db, cs))
	cookie := adminCookie(t, cs, "org@example.com")
	call := func(method, url string, body interface{}, want int) map[string]interface{} {
		t.Helper()
		b, _ := json.Marshal(body)
		r := httptest.NewRequest(method, url, bytes.NewReader(b))
		r.AddCookie(cookie)
		w := httptest.NewRecorder()
		rtr.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s: %d, want %d: %s", method, url, w.Code, want, w.Body.String())
		}
		out := map[string]interface{}{}
		json.Unmarshal(w.Body.Bytes(), &out)
		return out
	}
	type obj = map[string]interface{}
	mails := func() (n int) {
		if err := db.DB.Get(&n, `SELECT count(*) FROM notifications`); err != nil {
			t.Fatal(err)
		}
		return n
	}
	before := mails()

	for _, c := range []struct {
		url      string
		id, mail int64
		to, name string
	}{
		{fmt.Sprintf("/api/events/%d/reservations/mail", eventID), resID, eventMail, "kupiec@example.com", "Ewa"},
		{fmt.Sprintf("/api/forms/%d/answers/mail", templID), formID, formMail, "jan@example.com", "Jan"},
	} {
		src := call("GET", fmt.Sprintf("%s?mail=%d", c.url, c.mail), nil, 200)
		if m, _ := src["mail"].(obj); m["text"] != "<p>{{.Name}}</p>" || src["vars"] == nil {
			t.Errorf("%s: source %v", c.url, src)
		}
		once := obj{"ids": []int64{c.id}, "notification_id": c.mail, "subject": "Jeszcze raz, {{.Name}}", "text": "<p>Poprawka dla {{.Name}}</p>"}
		p := call("POST", c.url+"/preview", once, 200)
		if p["to"] != c.to || p["html"] != "<p>Poprawka dla "+c.name+"</p>" || p["subject"] != "Jeszcze raz, "+c.name {
			t.Errorf("%s: preview %v", c.url, p)
		}
		if len(*sent) != 0 {
			t.Fatalf("%s: preview sent a mail", c.url)
		}

		call("POST", c.url, once, 200)
		if len(*sent) != 1 || !strings.Contains((*sent)[0].To, c.to) || (*sent)[0].Subject != "Jeszcze raz, "+c.name {
			t.Fatalf("%s: sent %+v", c.url, *sent)
		}
		checkHTMLMail(t, c.url, (*sent)[0], "Poprawka dla "+c.name)
		*sent = nil

		// katalog bez zmian
		m, err := db.NotificationGetByID(c.mail, userID)
		if err != nil || m.Text != "<p>{{.Name}}</p>" || m.Title.String != "Temat" || mails() != before {
			t.Errorf("%s: one-off text saved: %+v %v", c.url, m, err)
		}

		// następna zwykła wysyłka ma treść z katalogu
		call("POST", c.url, obj{"ids": []int64{c.id}, "notification_id": c.mail}, 200)
		if len(*sent) != 1 || strings.Contains((*sent)[0].HTML, "Poprawka") || (*sent)[0].Subject != "Temat" {
			t.Errorf("%s: catalog mail: %+v", c.url, *sent)
		}
		*sent = nil

		// błędna treść i cudzy mail: nic nie wychodzi
		for _, text := range []string{"", "<p><br></p>", "<p>{{.Name</p>", "<p>{{.Nieznane}}</p>"} {
			call("POST", c.url, obj{"ids": []int64{c.id}, "notification_id": c.mail, "subject": "x", "text": text}, 400)
		}
		call("POST", c.url, obj{"ids": []int64{c.id}, "notification_id": foreign, "subject": "x", "text": "<p>x</p>"}, 404)
		call("GET", fmt.Sprintf("%s?mail=%d", c.url, foreign), nil, 404)
		if len(*sent) != 0 {
			t.Errorf("%s: invalid mail sent: %+v", c.url, *sent)
		}
	}

	// nowy mail: cała treść w jednym zapisie, od razu do wysłania
	r := call("POST", "/api/mails", obj{"name": "Nowy", "related_to": "forms", "form_id": templID,
		"subject": "Nowy temat", "text": "<p>Nowa treść</p>", "attachments": "a.pdf; ../b.pdf"}, 200)
	m, err := db.NotificationGetByID(int64(r["id"].(float64)), userID)
	if err != nil || m.Name != "Nowy" || m.Title.String != "Nowy temat" || m.Text != "<p>Nowa treść</p>" ||
		m.RelatedTo != "forms" || m.FormTemplateID.Int64 != templID || m.AttachedFilesDelimited.String != "a.pdf" {
		t.Errorf("created mail %+v, %v", m, err)
	}
	call("POST", "/api/mails", obj{"name": "Pusty", "related_to": "events", "subject": "x", "text": ""}, 400)
}

// Obsługa imprezy (bez zarządzania organizacją) też może poprawić mail na raz,
// ale szablon nie da jej dostępu do bazy ani do konta organizacji.
func TestCheckMailRestricted(t *testing.T) {
	for _, s := range []string{
		`Zwykły tekst`, `{{.Name}} {{.QRPayMail "Konto"}}{{.PDF ""}}`, `{{.Field "klasa"}}`,
		`{{if .Phone}}{{.Phone}}{{else}}-{{end}}`, `{{range $i, $s := .RoomsL}}{{$s}}{{end}}`,
	} {
		if err := checkMailRestricted(s); err != nil {
			t.Errorf("%s: %v", s, err)
		}
	}
	for _, s := range []string{
		`{{.User.Passwd}}`, `{{.DB.FormDel 1 2}}`, `{{.}}`, `{{$}}`, `{{$.User}}`, `{{printf "%v" .}}`,
		`{{with .User}}x{{end}}`, `{{if .Name}}{{else}}{{.DB}}{{end}}`, `{{$x := .}}{{$x.Name}}`,
		`{{(.User).Passwd}}`, `{{define "a"}}{{.User}}{{end}}`, `{{range .RoomsL}}{{$.DB}}{{end}}`,
		`{{.Name | printf "%v%v" .User}}`,
	} {
		if err := checkMailRestricted(s); err == nil {
			t.Errorf("%s: accepted", s)
		}
	}
}
