package main

// vip.go: bilety VIP - miejsca za darmo dla sponsorów.
//
// W formularzu zamówienia (orderform.go) może być jedno pole "Bilety VIP"
// (VIPTYPE): gość podaje liczbę biletów VIP (najwyżej tyle, ile miejsc
// zamawia), a gdy jest większa od zera, musi wpisać nazwę firmy. Tyle
// najdroższych miejsc zamówienia dostaje od razu cenę 0 (reservations.vip),
// więc kwota w mailu i kod QR są już bez nich; firma idzie do odpowiedzi
// dodatków jak każde inne pole.
//
// Admin w raporcie rezerwacji (js/n_reservations.js) może miejscu VIP zdjąć
// (wraca cena z cennika, a dokładniej ta sprzed VIP) albo nadać. Każda
// zmiana trafia do vip_log z ceną przed i po i tym, czy miejsce było już
// zapłacone - stąd raport wie, komu trzeba oddać pieniądze, kto ma dopłacić
// i komu wysłać nowy mail z kodem QR. Mail admin wysyła ręcznie (wysyłka
// z raportu zaznacza zmiany tych miejsc jako zgłoszone gościowi, mailed_date).
// Zmiana cofnięta, zanim gość dostał mail, po prostu znika z dziennika.
// Statusów miejsc (zapłacone / zamówione) zmiana VIP nie rusza.

import (
	"database/sql"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/gorilla/sessions"
)

// VIPCOMPANYMAX - najdłuższa nazwa firmy, jaką zapisujemy
const VIPCOMPANYMAX = 200

// vipCompanyInput - nazwa pola z firmą w formularzu zamówienia
func vipCompanyInput(f AddonField) string { return AddonInputName(f, 0) + "-company" }

// vipRequest czyta z formularza zamówienia liczbę biletów VIP (0..miejsca)
// i nazwę firmy.
func vipRequest(f AddonField, form map[string][]string, seats int64) (int64, string) {
	n := intFromString(first(form[AddonInputName(f, 0)]))
	if n < 0 {
		n = 0
	}
	if n > seats {
		n = seats
	}
	company := strings.TrimSpace(first(form[vipCompanyInput(f)]))
	if r := []rune(company); len(r) > VIPCOMPANYMAX {
		company = string(r[:VIPCOMPANYMAX])
	}
	return n, company
}

// orderVipField zwraca pole biletów VIP formularza zamówienia, jeśli jest.
func orderVipField(fields []AddonField) (AddonField, bool) {
	for _, f := range fields {
		if f.IsVip() {
			return f, true
		}
	}
	return AddonField{}, false
}

// oneVipField zostawia w definicji tylko pierwsze pole biletów VIP.
func oneVipField(defs []FormDefField) []FormDefField {
	out := defs[:0:0]
	seen := false
	for _, d := range defs {
		if d.S("type") == VIPTYPE {
			if seen {
				continue
			}
			seen = true
		}
		out = append(out, d)
	}
	return out
}

// pickVipSeats wybiera n najdroższych miejsc zamówienia (przy równych cenach
// w kolejności zamówienia) i zwraca ich ID.
func pickVipSeats(res []Reservation, n int64) map[int64]bool {
	idx := make([]int, len(res))
	for i := range idx {
		idx[i] = i
	}
	sort.SliceStable(idx, func(a, b int) bool { return res[idx[a]].Price.Int64 > res[idx[b]].Price.Int64 })
	out := map[int64]bool{}
	for _, i := range idx {
		if int64(len(out)) >= n {
			break
		}
		out[res[i].ID] = true
	}
	return out
}

// eventVipEnabled mówi, czy formularz zamówienia imprezy ma pole VIP.
func eventVipEnabled(db *DB, event Event) bool {
	_, ok := orderVipField(EventAddonFields(db, event))
	return ok
}

// normalSeatPrice - cena miejsca bez VIP: sprzed ostatniego nadania VIP
// (z dziennika), a gdy go nie ma - z cennika imprezy.
func normalSeatPrice(db *DB, event Event, r Reservation) int64 {
	ll, err := db.VipLogGet([]int64{r.ID})
	if err != nil {
		log.Printf("normalSeatPrice: log of %d: %v", r.ID, err)
	}
	for _, l := range ll { // od najnowszej
		if l.Vip && l.PriceBefore > 0 {
			return l.PriceBefore
		}
	}
	p, ok, err := db.ChairPriceGet(event.ID, r.FurnitureID)
	if err != nil {
		log.Printf("normalSeatPrice: price of %d: %v", r.FurnitureID, err)
	}
	if !ok || p == 0 {
		p = event.DefaultPrice
	}
	return p
}

// setSeatVip zmienia VIP jednego miejsca i zapisuje to w dzienniku. Zmiana,
// która tylko cofa poprzednią niezgłoszoną gościowi, usuwa tamten wpis
// zamiast dopisywać nowy. Zwraca false, gdy nie było czego zmieniać.
func setSeatVip(db *DB, event Event, r Reservation, vip bool, who string) (bool, error) {
	if r.Vip == vip {
		return false, nil
	}
	ll, err := db.VipLogGet([]int64{r.ID})
	if err != nil {
		return false, err
	}
	// cofnięcie: ostatnia zmiana tego miejsca była odwrotna, od admina
	// i gość jeszcze o niej nie wie - przywracamy cenę sprzed niej
	if len(ll) > 0 {
		last := ll[0]
		if last.Vip != vip && !last.MailedDate.Valid && last.AdminEmail.String != "" && last.PriceAfter == r.Price.Int64 {
			if err := db.ReservationSetVip(r.ID, event.ID, vip, last.PriceBefore); err != nil {
				return false, err
			}
			return true, db.VipLogDel(last.ID)
		}
	}

	price := int64(0)
	if !vip {
		price = normalSeatPrice(db, event, r)
	}
	if err := db.ReservationSetVip(r.ID, event.ID, vip, price); err != nil {
		return false, err
	}
	_, err = db.VipLogAdd(&VipLog{
		Date:          time.Now().Unix(),
		Vip:           vip,
		PriceBefore:   r.Price.Int64,
		PriceAfter:    price,
		WasPayed:      r.Status == "payed",
		AdminEmail:    ToNS(who),
		ReservationID: r.ID,
		OrderID:       r.OrderID,
	})
	return true, err
}

// applyGuestVip - przy zamówieniu: wybrane miejsca dostają cenę 0, a dziennik
// zapis "od gościa" (zgłoszony od razu, bo gość dostaje mail z zamówieniem).
func applyGuestVip(db *DB, res []Reservation, vipIDs map[int64]bool, orderID int64) {
	now := time.Now().Unix()
	for _, r := range res {
		if !vipIDs[r.ID] {
			continue
		}
		if _, err := db.VipLogAdd(&VipLog{
			Date:          now,
			Vip:           true,
			PriceBefore:   r.Price.Int64,
			PriceAfter:    0,
			MailedDate:    sql.NullInt64{Int64: now, Valid: true},
			ReservationID: r.ID,
			OrderID:       ToNI(orderID),
		}); err != nil {
			log.Printf("applyGuestVip: log %d: %v", r.ID, err)
		}
	}
}

// --- raport rezerwacji -------------------------------------------------------

// nVipPending - niezgłoszone gościowi zmiany VIP jednego zamówienia
// (albo adresu, gdy rezerwacje nie mają zamówienia): Refund - do zwrotu
// (miejsca już zapłacone, teraz VIP), Extra - do dopłaty (zapłacone miejsca,
// które przestały być VIP), Diff - o ile zmieniła się kwota zamówienia.
type nVipPending struct {
	Refund int64 `json:"refund"`
	Extra  int64 `json:"extra"`
	Diff   int64 `json:"diff"`
	Since  int64 `json:"since"`
}

// vipPendingByRes zbiera niezgłoszone zmiany VIP imprezy po miejscu.
func vipPendingByRes(db *DB, eventID int64) map[int64]nVipPending {
	ll, err := db.VipLogByEvent(eventID)
	if err != nil {
		log.Printf("vipPendingByRes: %v", err)
		return nil
	}
	out := map[int64]nVipPending{}
	for _, l := range ll {
		if l.MailedDate.Valid || l.AdminEmail.String == "" {
			continue
		}
		p := out[l.ReservationID]
		p.Diff += l.PriceAfter - l.PriceBefore
		if l.WasPayed {
			if l.Vip {
				p.Refund += l.PriceBefore
			} else {
				p.Extra += l.PriceAfter
			}
		}
		if p.Since == 0 {
			p.Since = l.Date
		}
		out[l.ReservationID] = p
	}
	return out
}

// nVipMsg - POST /api/events/{id}/reservations/vip {"ids": [...], "vip": true}
type nVipMsg struct {
	IDs []int64 `json:"ids"`
	Vip bool    `json:"vip"`
}

// ReservationsVipAPI nadaje albo zdejmuje VIP zaznaczonym miejscom.
func ReservationsVipAPI(db *DB, cs *sessions.CookieStore) func(w http.ResponseWriter, r *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		user, event, ok := adminEvent(w, r, db, cs)
		if !ok {
			return
		}
		var m nVipMsg
		if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&m); err != nil {
			jsonMsg(w, http.StatusBadRequest, map[string]string{"msg": err.Error()})
			return
		}
		if len(m.IDs) == 0 {
			jsonMsg(w, http.StatusBadRequest, map[string]string{"msg": "no ids"})
			return
		}
		who := sessionAdmin(r, cs)
		if who == "" {
			who = user.Email
		}
		var failed []int64
		changed := 0
		for _, id := range m.IDs {
			res, err := db.ReservationGetByID(id, event.ID)
			if err != nil || (res.Status != "ordered" && res.Status != "payed") {
				log.Printf("ReservationsVipAPI: reservation %d of event %d (%q): %v", id, event.ID, res.Status, err)
				failed = append(failed, id)
				continue
			}
			ch, err := setSeatVip(db, event, res, m.Vip, who)
			if err != nil {
				log.Printf("ReservationsVipAPI: %d: %v", id, err)
				failed = append(failed, id)
				continue
			}
			if ch {
				changed++
			}
		}
		if len(failed) > 0 {
			jsonMsg(w, http.StatusTeapot, map[string]interface{}{"msg": "some reservations not updated", "failed": failed,
				"rows": reservationRows(db, user, event), "vip_pending": vipPendingByRes(db, event.ID)})
			return
		}
		jsonMsg(w, http.StatusOK, map[string]interface{}{"msg": "ok", "changed": changed,
			"rows": reservationRows(db, user, event), "vip_pending": vipPendingByRes(db, event.ID)})
	}
}
