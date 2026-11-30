package main

import (
	"fmt"
	"net/url"
	"strings"
	"testing"
)

// Bilety VIP (vip.go) i nowe rodzaje pól formularza zamówienia: gość podaje
// liczbę biletów VIP i firmę, najdroższe miejsca są od razu za darmo; admin
// zmienia VIP w raporcie, a dziennik mówi, co trzeba oddać / dopłacić i komu
// wysłać nowy mail.
func TestVipOrderFlow(t *testing.T) {
	f := newGuestFixture(t)
	f.router.HandleFunc("/order/status", ReservationOrderStatusHTML(f.db, MailConfig{}))
	user, err := f.db.UserGetByID(f.userID)
	if err != nil {
		t.Fatal(err)
	}
	// miejsce 2 droższe od domyślnej ceny (100)
	if _, err := f.db.DB.Exec(`INSERT INTO prices (price, currency, disabled, events_id_fk, furnitures_id_fk) VALUES (500, 'Kč', 0, $1, $2)`,
		f.eventID, chair(t, f.db, f.roomID, 2)); err != nil {
		t.Fatal(err)
	}

	ev, _ := f.db.EventGetByID(f.eventID)
	defs := []FormDefField{
		{"type": "text", "subtype": "email", "name": ROLEEMAIL, "label": "E-mail"},
		{"type": "text", "name": ROLENAME, "label": "Imię"},
		{"type": "text", "name": ROLESURNAME, "label": "Nazwisko"},
		{"type": VIPTYPE, "name": "bilety-vip", "label": "Bilety VIP", "vip_label": "Firma"},
		{"type": VIPTYPE, "name": "drugie-vip", "label": "Drugie VIP"}, // tylko jedno pole VIP
		{"type": "number", "name": "wiek", "label": "Wiek", "min": "0", "max": "120"},
		{"type": "checkbox-group", "name": "opcje", "label": "Opcje",
			"values": []interface{}{map[string]interface{}{"label": "a", "value": "a"}, map[string]interface{}{"label": "b", "value": ""}}},
	}
	if _, err := newOrderTemplate(f.db, user, ev, "Formularz", NormalizeOrderDef(defs, ev)); err != nil {
		t.Fatal(err)
	}
	ev, _ = f.db.EventGetByID(f.eventID)
	if !eventVipEnabled(f.db, ev) {
		t.Fatal("vip field not found")
	}

	lock := f.mark(t, f.roomID, 1, 2)
	if lock == "" {
		t.Fatal("seats not locked")
	}
	body := f.post(t, "/order", url.Values{
		"event-id": {fmt.Sprint(f.eventID)}, "sits": {"3"}, "rooms": {fmt.Sprint(f.roomID)},
	})
	for _, want := range []string{`name="addon-bilety-vip"`, `name="addon-bilety-vip-company"`, ">Firma<", `name="addon-wiek"`, `max="120"`, `type="checkbox"`, `value="b"`} {
		if !strings.Contains(body, want) {
			t.Errorf("order page: missing %s", want)
		}
	}
	if strings.Contains(body, "addon-drugie-vip") {
		t.Error("second vip field rendered")
	}

	order := url.Values{
		"event-id": {fmt.Sprint(f.eventID)}, "sits": {"1,2"}, "rooms": {fmt.Sprintf("%d,%d", f.roomID, f.roomID)},
		"lock": {lock}, "total-price": {"600"},
		"email": {"jan@example.com"}, "name": {"Jan"}, "surname": {"Nowak"},
		"addon-bilety-vip": {"1"}, "addon-wiek": {"30"}, "addon-opcje": {"a", "zzz"},
	}
	// VIP bez firmy i wiek poza zakresem: zamówienie nie przechodzi
	f.post(t, "/order/status", order)
	if st, _ := f.seatStatus(t, 1); st != "marked" {
		t.Fatalf("vip without company: seat 1 %q, want marked", st)
	}
	order.Set("addon-bilety-vip-company", " Firma X ")
	order.Set("addon-wiek", "500")
	f.post(t, "/order/status", order)
	if st, _ := f.seatStatus(t, 1); st != "marked" {
		t.Fatalf("bad number: seat 1 %q, want marked", st)
	}
	order.Set("addon-wiek", "30")
	f.post(t, "/order/status", order)
	if st, p := f.seatStatus(t, 1); st != "ordered" || p != 100 {
		t.Fatalf("seat 1: %q %d, want ordered 100", st, p)
	}
	if st, p := f.seatStatus(t, 2); st != "ordered" || p != 0 {
		t.Fatalf("seat 2 (most expensive, VIP): %q %d, want ordered 0", st, p)
	}

	var answers []string
	if err := f.db.DB.Select(&answers, `SELECT ff.name || '=' || fa.value FROM formanswers fa JOIN formfields ff ON ff.id=fa.formfields_id_fk ORDER BY ff.name`); err != nil {
		t.Fatal(err)
	}
	if strings.Join(answers, " ") != "bilety-vip=Firma X opcje=a wiek=30" {
		t.Errorf("answers: %v", answers)
	}

	res2, err := f.db.ReservationGet(chair(t, f.db, f.roomID, 2), f.eventID)
	if err != nil || !res2.Vip {
		t.Fatalf("seat 2 vip: %+v %v", res2, err)
	}
	if p := vipPendingByRes(f.db, f.eventID); len(p) != 0 {
		t.Errorf("guest vip is mailed with the order: %+v", p)
	}

	// admin zdejmuje VIP: wraca cena sprzed VIP, kwota zamówienia +500
	if ch, err := setSeatVip(f.db, ev, res2, false, "admin@example.com"); !ch || err != nil {
		t.Fatalf("unset vip: %v %v", ch, err)
	}
	if _, p := f.seatStatus(t, 2); p != 500 {
		t.Errorf("seat 2 after unset: price %d, want 500", p)
	}
	if p := vipPendingByRes(f.db, f.eventID)[res2.ID]; p.Diff != 500 || p.Refund != 0 || p.Extra != 0 {
		t.Errorf("pending after unset: %+v", p)
	}
	// ponowne nadanie przed mailem: cofnięcie, dziennik bez zmian do zgłoszenia
	res2, _ = f.db.ReservationGet(chair(t, f.db, f.roomID, 2), f.eventID)
	if ch, err := setSeatVip(f.db, ev, res2, true, "admin@example.com"); !ch || err != nil {
		t.Fatalf("set vip again: %v %v", ch, err)
	}
	if _, p := f.seatStatus(t, 2); p != 0 {
		t.Errorf("seat 2 after undo: price %d, want 0", p)
	}
	if p := vipPendingByRes(f.db, f.eventID); len(p) != 0 {
		t.Errorf("pending after undo: %+v", p)
	}

	// zapłacone miejsce staje się VIP: do zwrotu, a po mailu już nic
	res1, _ := f.db.ReservationGet(chair(t, f.db, f.roomID, 1), f.eventID)
	if err := f.db.ReservationSetStatus(res1.ID, f.eventID, "payed", ToNI(1)); err != nil {
		t.Fatal(err)
	}
	res1, _ = f.db.ReservationGet(chair(t, f.db, f.roomID, 1), f.eventID)
	if _, err := setSeatVip(f.db, ev, res1, true, "admin@example.com"); err != nil {
		t.Fatal(err)
	}
	if p := vipPendingByRes(f.db, f.eventID)[res1.ID]; p.Refund != 100 || p.Diff != -100 {
		t.Errorf("pending refund: %+v", p)
	}
	if st, _ := f.seatStatus(t, 1); st != "payed" {
		t.Errorf("vip must not change status: %q", st)
	}
	if err := f.db.VipLogMarkMailed([]int64{res1.ID}, 2); err != nil {
		t.Fatal(err)
	}
	if p := vipPendingByRes(f.db, f.eventID); len(p) != 0 {
		t.Errorf("pending after mail: %+v", p)
	}
	ll, err := f.db.VipLogGet([]int64{res1.ID, res2.ID})
	if err != nil || len(ll) != 2 {
		t.Errorf("log: %d entries, %v", len(ll), err)
	}
}

func TestPickVipSeats(t *testing.T) {
	res := []Reservation{{ID: 1, Price: ToNI(100)}, {ID: 2, Price: ToNI(300)}, {ID: 3, Price: ToNI(300)}, {ID: 4, Price: ToNI(50)}}
	got := pickVipSeats(res, 2)
	if len(got) != 2 || !got[2] || !got[3] {
		t.Errorf("2 most expensive: %v", got)
	}
	if got := pickVipSeats(res, 0); len(got) != 0 {
		t.Errorf("none: %v", got)
	}
	form := url.Values{"addon-v": {"9"}, "addon-v-company": {"  ACME "}}
	if n, c := vipRequest(AddonField{Name: "v", Type: VIPTYPE}, form, 4); n != 4 || c != "ACME" {
		t.Errorf("vipRequest: %d %q", n, c)
	}
}
