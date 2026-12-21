package main

// Podpisany kod QR biletu i skaner przy wejściu (ticket_scan.go).

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/gorilla/mux"
	"github.com/gorilla/sessions"
)

func TestTicketToken(t *testing.T) {
	r := Reservation{ID: 42, CustomerID: 7, OrderID: ToNI(3)}
	tok := ticketToken(r)
	if !strings.HasPrefix(tok, "RZ1-42-") || !qrAlnum.MatchString(tok) {
		t.Fatalf("token %q", tok)
	}
	id, sig, ok := parseTicketToken(" " + strings.ToLower(tok) + "\n")
	if !ok || id != 42 || !ticketTokenValid(r, sig) {
		t.Fatalf("parse %q: %d %q %v", tok, id, sig, ok)
	}
	// miejsce oddane innemu klientowi albo w innym zamówieniu: stary kod nieważny
	for _, o := range []Reservation{{ID: 42, CustomerID: 8, OrderID: ToNI(3)}, {ID: 42, CustomerID: 7, OrderID: ToNI(4)}, {ID: 43, CustomerID: 7, OrderID: ToNI(3)}} {
		if ticketTokenValid(o, sig) {
			t.Errorf("token valid for %+v", o)
		}
	}
	for _, bad := range []string{"", "RZ1-42", "RZ2-42-" + sig, "RZ1-x-" + sig, "RZ1-0-" + sig, "Bal|12"} {
		if _, _, ok := parseTicketToken(bad); ok {
			t.Errorf("parsed %q", bad)
		}
	}
	if _, err := qrPNG(tok); err != nil {
		t.Errorf("qr: %v", err)
	}
}

type scanFixture struct {
	db           *DB
	h            http.Handler
	cookie       *http.Cookie
	eventID      int64
	roomID       int64
	cust, order  int64
	r1, r2, rOth int64
}

func newScanFixture(t *testing.T) *scanFixture {
	t.Helper()
	if err := LoadLocales(); err != nil {
		t.Fatal(err)
	}
	f := &scanFixture{db: newTestDB(t)}
	db := f.db
	userID := addUser(t, db, "org@example.com", "org")
	f.eventID = addEvent(t, db, userID, "Bal")
	otherEvent := addEvent(t, db, userID, "Koncert")
	f.roomID = addRoom(t, db, "Sala", 3)
	for _, e := range []int64{f.eventID, otherEvent} {
		if err := db.EventAddRoom(e, f.roomID); err != nil {
			t.Fatal(err)
		}
	}
	f.cust = must(t)(db.CustomerAdd(&Customer{Email: "guest@example.com", Name: ToNS("Jan"), Surname: ToNS("Nowak")}))
	f.order = must(t)(db.OrderAdd(&CustomerOrder{CreatedDate: 1000, EventID: f.eventID, CustomerID: f.cust}))
	reserve := func(event, number int64, status string) int64 {
		id := must(t)(db.ReservationAdd(&Reservation{Status: status, Price: ToNI(100), Currency: ToNS("Kč"),
			FurnitureID: chair(t, db, f.roomID, number), EventID: event, CustomerID: f.cust}))
		if event == f.eventID {
			if err := db.ReservationSetOrder(id, f.order); err != nil {
				t.Fatal(err)
			}
		}
		return id
	}
	f.r1 = reserve(f.eventID, 1, "payed")
	f.r2 = reserve(f.eventID, 2, "ordered")
	f.rOth = reserve(otherEvent, 1, "payed")

	cs := sessions.NewCookieStore([]byte("0123456789abcdef0123456789abcdef"))
	rtr := mux.NewRouter()
	rtr.HandleFunc("/api/events/{id:[0-9]+}/scan", ScanAPI(db, cs)).Methods("GET", "POST")
	f.h = rtr
	f.cookie = adminCookie(t, cs, "org@example.com")
	return f
}

func (f *scanFixture) token(t *testing.T, id int64) string {
	t.Helper()
	r, err := f.db.ReservationGetAny(id)
	if err != nil {
		t.Fatal(err)
	}
	return ticketToken(r)
}

func (f *scanFixture) post(t *testing.T, msg scanMsg) scanResult {
	t.Helper()
	b, _ := json.Marshal(msg)
	r := httptest.NewRequest("POST", "/api/events/"+strconv.FormatInt(f.eventID, 10)+"/scan", bytes.NewReader(b))
	r.AddCookie(f.cookie)
	w := httptest.NewRecorder()
	f.h.ServeHTTP(w, r)
	if w.Code != http.StatusOK {
		t.Fatalf("%+v: %d %s", msg, w.Code, w.Body)
	}
	var res scanResult
	if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
		t.Fatal(err)
	}
	return res
}

func TestScanFlow(t *testing.T) {
	f := newScanFixture(t)
	event, _ := f.db.EventGetByID(f.eventID)

	// bilet PDF dostaje podpisany kod rezerwacji
	seats := ticketSeats(f.db, event, []int{1}, []int64{f.roomID}, nil, nil, nil)
	if len(seats) != 1 || seats[0].Token != f.token(t, f.r1) {
		t.Fatalf("ticket token: %+v", seats)
	}
	j := &TicketJob{Event: "Bal"}
	if got := j.itemText(TicketItem{Key: "qr"}, seats[0]); got != seats[0].Token {
		t.Errorf("qr text %q", got)
	}
	if got := j.itemText(TicketItem{Key: "qr"}, TicketSeat{Number: 5}); got != "Bal|5" {
		t.Errorf("qr without reservation %q", got)
	}

	tok1 := f.token(t, f.r1)
	res := f.post(t, scanMsg{Code: tok1})
	if res.State != "in" || res.Seat != 1 || res.Room != "Sala" || res.Name != "Jan Nowak" || res.In != 1 || res.Total != 2 || res.OrderTotal != 2 || res.OrderIn != 1 {
		t.Fatalf("first scan: %+v", res)
	}
	// kopia tego samego biletu
	if res = f.post(t, scanMsg{Code: tok1}); res.State != "used" || res.At == "" || res.In != 1 {
		t.Fatalf("second scan: %+v", res)
	}
	if res = f.post(t, scanMsg{Action: "undo", ID: f.r1}); res.State != "out" || res.In != 0 {
		t.Fatalf("undo: %+v", res)
	}
	if res = f.post(t, scanMsg{Code: strings.ToLower(tok1)}); res.State != "in" {
		t.Fatalf("scan after undo: %+v", res)
	}

	// niezapłacony: obsługa decyduje, "pay" zapisuje zapłatę i wpuszcza
	tok2 := f.token(t, f.r2)
	if res = f.post(t, scanMsg{Code: tok2}); res.State != "unpaid" || res.ID != f.r2 {
		t.Fatalf("unpaid: %+v", res)
	}
	if res = f.post(t, scanMsg{Action: "pay", ID: f.r2}); res.State != "in" || res.In != 2 {
		t.Fatalf("pay: %+v", res)
	}
	if r, _ := f.db.ReservationGetAny(f.r2); r.Status != "payed" || !r.PayedDate.Valid || !r.CheckedIn.Valid {
		t.Errorf("after pay: %+v", r)
	}

	// podrobiony podpis, inna impreza, śmieci
	last := "A"
	if strings.HasSuffix(tok1, last) { // podpis sam może kończyć się na A
		last = "B"
	}
	if res = f.post(t, scanMsg{Code: tok1[:len(tok1)-1] + last}); res.State != "invalid" || res.Seat != 0 {
		t.Errorf("forged: %+v", res)
	}
	if res = f.post(t, scanMsg{Code: f.token(t, f.rOth)}); res.State != "other" || res.Event != "Koncert" {
		t.Errorf("other event: %+v", res)
	}
	if res = f.post(t, scanMsg{Code: "https://example.com"}); res.State != "invalid" {
		t.Errorf("junk: %+v", res)
	}
	// akcja na rezerwacji innej imprezy
	b, _ := json.Marshal(scanMsg{Action: "admit", ID: f.rOth})
	r := httptest.NewRequest("POST", "/api/events/"+strconv.FormatInt(f.eventID, 10)+"/scan", bytes.NewReader(b))
	r.AddCookie(f.cookie)
	w := httptest.NewRecorder()
	f.h.ServeHTTP(w, r)
	if w.Code == http.StatusOK {
		t.Errorf("admitted a reservation of another event")
	}

	// stary bilet "impreza|miejsce": do sprawdzenia, z rezerwacją jednej sali
	if res = f.post(t, scanMsg{Code: "Bal|1"}); res.State != "legacy" || res.ID != f.r1 || res.At == "" {
		t.Errorf("legacy: %+v", res)
	}
	if res = f.post(t, scanMsg{Code: "Inny bal|1"}); res.State != "other" {
		t.Errorf("legacy other: %+v", res)
	}

	// miejsce oddane komuś innemu: stary kod nieważny, wejście skasowane
	other := must(t)(f.db.CustomerAdd(&Customer{Email: "x@example.com"}))
	rr, _ := f.db.ReservationGetAny(f.r1)
	rr.CustomerID = other
	if err := f.db.ReservationMod(&rr); err != nil {
		t.Fatal(err)
	}
	if rr, _ = f.db.ReservationGetAny(f.r1); rr.CheckedIn.Valid {
		t.Errorf("check-in kept after reassignment")
	}
	if res = f.post(t, scanMsg{Code: tok1}); res.State != "invalid" {
		t.Errorf("old ticket after reassignment: %+v", res)
	}

	// licznik i brak sesji
	r = httptest.NewRequest("GET", "/api/events/"+strconv.FormatInt(f.eventID, 10)+"/scan", nil)
	w = httptest.NewRecorder()
	f.h.ServeHTTP(w, r)
	if w.Code != http.StatusUnauthorized {
		t.Errorf("no session: %d", w.Code)
	}
}
