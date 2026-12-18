package main

// ticket_scan.go: podpisany kod QR na biletach PDF i skaner przy wejściu.
//
// Kod QR biletu to "RZ1-<id rezerwacji>-<podpis>". Podpis (HMAC kluczem z
// AuthenticationKey, SetSignKey) obejmuje rezerwację, klienta i zamówienie,
// więc bez klucza nie da się zrobić ważnego kodu, a anulowanie albo oddanie
// miejsca komuś innemu unieważnia stary bilet. Kopia ważnego biletu ma ten
// sam podpis - przed nią chroni zapis wejścia (reservations.checked_in): drugi
// skan tego samego biletu pokazuje "już wszedł o 19:42".
//
// Skaner to strona panelu (/admin/scan/{id}, js/n_scan.js) - kamera telefonu
// w przeglądarce, do zainstalowania jako aplikacja (PWA: manifest i service
// worker pod /admin/scan/). Działa online: każdy skan pyta serwer
// (POST /api/events/{id}/scan), więc kilka telefonów przy wejściu widzi
// nawzajem swoje skany. Bilety sprzed skanera mają w kodzie tylko
// "impreza|miejsce" - skaner pokazuje wtedy miejsce do sprawdzenia ręcznie.

import (
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/base32"
	"encoding/json"
	"fmt"
	"html/template"
	"log"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/gorilla/sessions"
)

const ticketTokenPrefix = "RZ1"

// ticketSig - podpis kodu biletu: 12 znaków base32 (60 bitów; zgadywanie
// i tak idzie przez serwer)
func ticketSig(resID, custID, orderID int64) string {
	m := hmac.New(sha256.New, doneKey)
	fmt.Fprintf(m, "ticket:%d:%d:%d", resID, custID, orderID)
	return base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(m.Sum(nil))[:12]
}

// ticketToken - treść kodu QR biletu miejsca. Same cyfry, wielkie litery
// i "-": kod QR w trybie alfanumerycznym jest mniejszy.
func ticketToken(r Reservation) string {
	return fmt.Sprintf("%s-%d-%s", ticketTokenPrefix, r.ID, ticketSig(r.ID, r.CustomerID, r.OrderID.Int64))
}

// parseTicketToken - id rezerwacji i podpis z kodu, ok=false dla innego tekstu
func parseTicketToken(code string) (id int64, sig string, ok bool) {
	p := strings.Split(strings.ToUpper(strings.TrimSpace(code)), "-")
	if len(p) != 3 || p[0] != ticketTokenPrefix {
		return 0, "", false
	}
	id, err := strconv.ParseInt(p[1], 10, 64)
	if err != nil || id <= 0 || p[2] == "" {
		return 0, "", false
	}
	return id, p[2], true
}

// ticketTokenValid - podpis zgadza się z rezerwacją
func ticketTokenValid(r Reservation, sig string) bool {
	return hmac.Equal([]byte(sig), []byte(ticketSig(r.ID, r.CustomerID, r.OrderID.Int64)))
}

// --- baza -----------------------------------------------------------------------

// ReservationOfSeat - rezerwacja krzesła numer number w sali roomID imprezy
func (db *DB) ReservationOfSeat(eventID, roomID int64, number int) (Reservation, error) {
	r := Reservation{}
	err := db.DB.Get(&r, `SELECT r.* FROM reservations r JOIN furnitures f ON r.furnitures_id_fk = f.id
		WHERE r.events_id_fk=$1 AND f.rooms_id_fk=$2 AND f.number=$3 AND f.type='chair'`, eventID, roomID, number)
	return r, err
}

// ReservationsOfChairNumber - rezerwacje krzeseł numer number we wszystkich
// salach imprezy (stary kod QR bez sali)
func (db *DB) ReservationsOfChairNumber(eventID int64, number int) ([]Reservation, error) {
	rr := []Reservation{}
	err := db.DB.Select(&rr, `SELECT r.* FROM reservations r JOIN furnitures f ON r.furnitures_id_fk = f.id
		WHERE r.events_id_fk=$1 AND f.number=$2 AND f.type='chair'`, eventID, number)
	return rr, err
}

// ReservationGetAny - rezerwacja po ID bez względu na imprezę
func (db *DB) ReservationGetAny(id int64) (Reservation, error) {
	r := Reservation{}
	err := db.DB.Get(&r, `SELECT * FROM reservations WHERE id=$1`, id)
	return r, err
}

// ReservationCheckIn zapisuje wejście; false = ktoś już wszedł na to miejsce
func (db *DB) ReservationCheckIn(id, eventID, at int64) (bool, error) {
	ret, err := db.DB.Exec(`UPDATE reservations SET checked_in=$1 WHERE id=$2 AND events_id_fk=$3 AND checked_in IS NULL`, at, id, eventID)
	if err != nil {
		return false, err
	}
	n, err := ret.RowsAffected()
	return n == 1, err
}

// ReservationCheckInUndo cofa wejście (skan przez pomyłkę)
func (db *DB) ReservationCheckInUndo(id, eventID int64) error {
	_, err := db.DB.Exec(`UPDATE reservations SET checked_in=NULL WHERE id=$1 AND events_id_fk=$2`, id, eventID)
	return err
}

// EventCheckInCount - ile miejsc imprezy weszło i ile jest sprzedanych
// (zamówione albo zapłacone)
func (db *DB) EventCheckInCount(eventID int64) (in, total int, err error) {
	row := db.DB.QueryRow(`SELECT COUNT(checked_in), COUNT(*) FROM reservations WHERE events_id_fk=$1 AND status IN ('ordered','payed')`, eventID)
	err = row.Scan(&in, &total)
	return
}

// --- wynik skanu ---------------------------------------------------------------------

// scanResult - odpowiedź skanera. State:
//
//	in      - wpuszczony teraz (zielony)
//	used    - ten bilet już wszedł (At)
//	unpaid  - miejsce zamówione, niezapłacone: obsługa decyduje
//	legacy  - stary bilet bez podpisu: sprawdzić ręcznie
//	other   - bilet na inną imprezę (Event)
//	invalid - podrobiony, anulowany albo nie nasz kod
//	out     - wejście cofnięte
type scanResult struct {
	State   string `json:"state"`
	ID      int64  `json:"id,omitempty"`
	Seat    int64  `json:"seat,omitempty"`
	Room    string `json:"room,omitempty"`
	TableNo int64  `json:"table_no,omitempty"`
	Table   string `json:"table,omitempty"`
	Name    string `json:"name,omitempty"`
	Vip     bool   `json:"vip,omitempty"`
	At      string `json:"at,omitempty"`
	Event   string `json:"event,omitempty"`
	// Order - miejsca tego samego zamówienia: ile weszło, ile ich jest
	OrderIn    int `json:"order_in,omitempty"`
	OrderTotal int `json:"order_total,omitempty"`
	In         int `json:"in"`
	Total      int `json:"total"`
}

// scanTime - godzina wejścia; z innego dnia z datą
func scanTime(unix int64, now time.Time) string {
	t := time.Unix(unix, 0)
	if y, m, d := t.Date(); y == now.Year() && m == now.Month() && d == now.Day() {
		return t.Format("15:04")
	}
	return fmt.Sprintf("%d.%d. %s", t.Day(), int(t.Month()), t.Format("15:04"))
}

// fillSeat dopisuje do wyniku miejsce, salę, stół i gościa rezerwacji
func fillSeat(db *DB, event Event, res scanResult, id int64, now time.Time) scanResult {
	rf, err := db.ReservationFullGetByID(id, event.ID)
	if err != nil {
		log.Printf("scan: reservation %d: %v", id, err)
		return res
	}
	res.ID = rf.ID
	res.Seat = rf.ChairNumber
	res.Room = rf.RoomName
	res.Name = strings.TrimSpace(rf.CustName.String + " " + rf.CustSurname.String)
	res.Vip = rf.Vip
	if rf.CheckedIn.Valid {
		res.At = scanTime(rf.CheckedIn.Int64, now)
	}
	if seats := ticketSeats(db, event, []int{int(rf.ChairNumber)}, []int64{rf.RoomID}, nil, nil, nil); len(seats) == 1 {
		res.TableNo, res.Table = seats[0].TableNo, seats[0].Table
	}
	if rf.OrderID.Valid {
		var in, total int
		if err := db.DB.QueryRow(`SELECT COUNT(checked_in), COUNT(*) FROM reservations WHERE orders_id_fk=$1 AND events_id_fk=$2`,
			rf.OrderID.Int64, event.ID).Scan(&in, &total); err == nil && total > 1 {
			res.OrderIn, res.OrderTotal = in, total
		}
	}
	return res
}

// paidOrVip - bilet opłacony (VIP jest za darmo)
func paidOrVip(r Reservation) bool {
	return r.Status == "payed" || r.Vip && r.Status == "ordered"
}

// admitState - wynik dla ważnej rezerwacji imprezy: wpuszcza od razu, jeśli
// opłacona i jeszcze nie weszła
func admitState(db *DB, r Reservation, now time.Time) string {
	switch {
	case r.Status != "ordered" && r.Status != "payed":
		return "invalid"
	case r.CheckedIn.Valid:
		return "used"
	case !paidOrVip(r):
		return "unpaid"
	}
	ok, err := db.ReservationCheckIn(r.ID, r.EventID, now.Unix())
	if err != nil {
		log.Printf("scan: check in %d: %v", r.ID, err)
		return "invalid"
	}
	if !ok { // drugi telefon był szybszy
		return "used"
	}
	return "in"
}

// scanCode sprawdza zeskanowany kod
func scanCode(db *DB, user User, event Event, code string, now time.Time) scanResult {
	if id, sig, ok := parseTicketToken(code); ok {
		r, err := db.ReservationGetAny(id)
		if err != nil || !ticketTokenValid(r, sig) {
			return scanResult{State: "invalid"}
		}
		if r.EventID != event.ID {
			res := scanResult{State: "other"}
			if ev, err := db.EventGetByID(r.EventID); err == nil && ev.UserID == user.ID {
				res.Event = ev.Name
			}
			return res
		}
		return fillSeat(db, event, scanResult{State: admitState(db, r, now)}, r.ID, now)
	}
	// stary bilet: "nazwa imprezy|numer miejsca", bez podpisu
	if i := strings.LastIndexByte(code, '|'); i > 0 {
		name, num := code[:i], code[i+1:]
		n, err := strconv.Atoi(strings.TrimSpace(num))
		if err != nil {
			return scanResult{State: "invalid"}
		}
		if strings.TrimSpace(name) != strings.TrimSpace(event.Name) {
			return scanResult{State: "other", Event: name}
		}
		res := scanResult{State: "legacy", Seat: int64(n)}
		rr, err := db.ReservationsOfChairNumber(event.ID, n)
		if err == nil && len(rr) == 1 { // przy kilku salach nie wiadomo, które
			res = fillSeat(db, event, res, rr[0].ID, now)
			if rr[0].Status != "ordered" && rr[0].Status != "payed" {
				res.State = "invalid"
			}
		}
		return res
	}
	return scanResult{State: "invalid"}
}

// --- API ---------------------------------------------------------------------------

type scanMsg struct {
	Code string `json:"code"`
	// Action na rezerwacji ID: admit (wpuść mimo braku zapłaty albo stary
	// bilet), pay (oznacz jako zapłacone i wpuść), undo (cofnij wejście)
	Action string `json:"action"`
	ID     int64  `json:"id"`
}

// ScanAPI: GET /api/events/{id}/scan - licznik wejść; POST {code} - skan,
// POST {action, id} - decyzja obsługi
func ScanAPI(db *DB, cs *sessions.CookieStore) func(w http.ResponseWriter, r *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		// wygasła sesja: JSON zamiast przekierowania na logowanie
		if _, ok := sessionLogin(r, db, cs); !ok {
			jsonMsg(w, http.StatusUnauthorized, map[string]string{"msg": "login"})
			return
		}
		user, event, ok := adminEvent(w, r, db, cs)
		if !ok {
			return
		}
		now := time.Now()
		res := scanResult{}
		if r.Method == http.MethodPost {
			var m scanMsg
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&m); err != nil {
				jsonMsg(w, http.StatusBadRequest, map[string]string{"msg": "bad request"})
				return
			}
			if m.Action == "" {
				res = scanCode(db, user, event, m.Code, now)
			} else {
				var err error
				if res, err = scanAction(db, r, cs, user, event, m, now); err != nil {
					log.Printf("ScanAPI: event %d: %v", event.ID, err)
					jsonMsg(w, http.StatusBadRequest, map[string]string{"msg": err.Error()})
					return
				}
			}
		}
		var err error
		if res.In, res.Total, err = db.EventCheckInCount(event.ID); err != nil {
			log.Printf("ScanAPI: count: %v", err)
		}
		jsonMsg(w, http.StatusOK, res)
	}
}

// scanAction - decyzja obsługi po skanie
func scanAction(db *DB, r *http.Request, cs *sessions.CookieStore, user User, event Event, m scanMsg, now time.Time) (scanResult, error) {
	res, err := db.ReservationGetByID(m.ID, event.ID)
	if err != nil {
		return scanResult{}, fmt.Errorf("reservation %d: %w", m.ID, err)
	}
	if res.Status != "ordered" && res.Status != "payed" {
		return scanResult{}, fmt.Errorf("reservation %d is %s", m.ID, res.Status)
	}
	state := "in"
	switch m.Action {
	case "pay":
		if res.Status != "payed" {
			if err := db.ReservationSetStatus(res.ID, event.ID, "payed", sql.NullInt64{Int64: now.Unix(), Valid: true}); err != nil {
				return scanResult{}, err
			}
			who := sessionAdmin(r, cs)
			if who == "" {
				who = user.Email
			}
			if _, err := db.ReservationStatusLogAdd(&ReservationStatusLog{Date: now.Unix(), Status: "payed", AdminEmail: ToNS(who), ReservationID: res.ID}); err != nil {
				log.Printf("scanAction: log %d: %v", res.ID, err)
			}
		}
		fallthrough
	case "admit":
		ok, err := db.ReservationCheckIn(res.ID, event.ID, now.Unix())
		if err != nil {
			return scanResult{}, err
		}
		if !ok {
			state = "used"
		}
	case "undo":
		if err := db.ReservationCheckInUndo(res.ID, event.ID); err != nil {
			return scanResult{}, err
		}
		state = "out"
	default:
		return scanResult{}, fmt.Errorf("unknown action %q", m.Action)
	}
	return fillSeat(db, event, scanResult{State: state}, res.ID, now), nil
}

// --- strony ------------------------------------------------------------------------

type scanEvent struct {
	ID   int64
	Name string
	Date string
	Past bool
}

type scanVars struct {
	Title string
	// Event - strona skanera; bez niej lista imprez
	Event *scanEvent
	// Events - imprezy do wyboru: nadchodzące, potem kilka ostatnich
	Events []scanEvent
	Org    string
}

// scanRender - strona skanera bez paska panelu (pełny ekran telefonu)
func scanRender(w http.ResponseWriter, lang string, vars scanVars) {
	t, err := template.New("n_scan.html").Funcs(TmplFuncs(lang)).ParseFiles("tmpl/n_scan.html")
	if err != nil {
		log.Printf("scanRender: %v", err)
		http.Error(w, "template error", http.StatusInternalServerError)
		return
	}
	if err := t.ExecuteTemplate(w, "scan", vars); err != nil {
		log.Printf("scanRender: %v", err)
	}
}

// scanLogin - bez sesji na logowanie z powrotem na skaner
func scanLogin(w http.ResponseWriter, r *http.Request, db *DB, cs *sessions.CookieStore) bool {
	if _, ok := sessionLogin(r, db, cs); ok {
		return true
	}
	http.Redirect(w, r, "/admin/login?next="+url.QueryEscape(r.URL.Path), http.StatusSeeOther)
	return false
}

// ScanListPage: GET /admin/scan/ - wybór imprezy (start aplikacji)
func ScanListPage(db *DB, cs *sessions.CookieStore) func(w http.ResponseWriter, r *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		if !scanLogin(w, r, db, cs) {
			return
		}
		user, ok := adminUser(w, r, db, cs)
		if !ok {
			return
		}
		lang := PanelLang(r)
		login := requestLogin(r)
		events, err := db.EventGetAllByUserID(user.ID)
		if err != nil {
			log.Printf("ScanListPage: %v", err)
		}
		// nadchodzące (i z ostatniej doby) od najbliższej, potem 5 ostatnich
		since := time.Now().Add(-36 * time.Hour).Unix()
		sort.Slice(events, func(i, k int) bool { return events[i].Date < events[k].Date })
		var next, past []scanEvent
		for _, e := range events {
			if e.Status.String == "draft" || login.Level(ACCEVENT, e.ID) == "" {
				continue
			}
			se := scanEvent{ID: e.ID, Name: e.Name, Date: FormatDate(lang, e.Date), Past: e.Date < since}
			if se.Past {
				past = append([]scanEvent{se}, past...)
			} else {
				next = append(next, se)
			}
		}
		if len(past) > 5 {
			past = past[:5]
		}
		scanRender(w, lang, scanVars{Title: T(lang, "scan.title"), Events: append(next, past...), Org: user.Organization.String})
	}
}

// ScanPage: GET /admin/scan/{id} - skaner biletów imprezy
func ScanPage(db *DB, cs *sessions.CookieStore) func(w http.ResponseWriter, r *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		if !scanLogin(w, r, db, cs) {
			return
		}
		user, event, ok := adminEventHTML(w, r, db, cs)
		if !ok {
			return
		}
		lang := PanelLang(r)
		scanRender(w, lang, scanVars{
			Title: T(lang, "scan.title") + " – " + event.Name,
			Event: &scanEvent{ID: event.ID, Name: event.Name, Date: FormatDate(lang, event.Date)},
			Org:   user.Organization.String,
		})
	}
}

// --- PWA -----------------------------------------------------------------------------

// ScanManifest: GET /admin/scan/manifest.webmanifest. Przeglądarka pobiera
// manifest bez ciasteczek, więc bez logowania (nic w nim nie ma).
func ScanManifest(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/manifest+json")
	w.Header().Set("Cache-Control", "no-cache")
	fmt.Fprint(w, `{
  "name": "Rezerwo – skaner biletów",
  "short_name": "Skaner",
  "id": "/admin/scan/",
  "start_url": "/admin/scan/",
  "scope": "/admin/scan/",
  "display": "standalone",
  "orientation": "portrait",
  "background_color": "#111418",
  "theme_color": "#111418",
  "icons": [
    {"src": "/img/scan-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any"},
    {"src": "/img/scan-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any"},
    {"src": "/img/scan-maskable-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable"}
  ]
}
`)
}

// ScanSW: GET /admin/scan/sw.js - service worker aplikacji skanera (zakres
// /admin/scan/). Niczego nie trzyma w pamięci podręcznej poza stroną "brak
// internetu": skaner i tak musi pytać serwer o każdy bilet.
func ScanSW(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	fmt.Fprint(w, scanSWScript)
}

const scanSWScript = `// service worker skanera biletów (ticket_scan.go)
var OFFLINE = '<!DOCTYPE html><html><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1">' +
  '<title>Rezerwo</title><style>body{margin:0;min-height:100vh;display:flex;' +
  'align-items:center;justify-content:center;background:#111418;color:#fff;' +
  'font:18px system-ui,sans-serif;text-align:center;padding:24px;box-sizing:border-box}' +
  'button{margin-top:20px;font:inherit;padding:12px 24px;border-radius:10px;border:0}</style></head>' +
  '<body><div><p>Brak połączenia z internetem.<br>Není připojení k internetu.<br>No internet connection.</p>' +
  '<button onclick="location.reload()">↻</button></div></body></html>';

self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', function (e) {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).catch(function () {
    return new Response(OFFLINE, {headers: {'Content-Type': 'text/html; charset=utf-8'}});
  }));
});
`
