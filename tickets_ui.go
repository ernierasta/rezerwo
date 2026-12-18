package main

// Projekt biletu PDF w panelu (/admin/events/{id}/ticket, js/n_ticket.js)
// i dane biletów zamówienia (miejsca ze stołami i salami). Sam układ
// i zapis biletów - tickets.go.

import (
	"encoding/json"
	"fmt"
	"html/template"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"sort"
	"strconv"

	"github.com/gorilla/sessions"
)

// seatTable - stół, przy którym stoi krzesło
type seatTable struct {
	No   int64
	Name string
}

// roomSeatTables - stoły krzeseł sali (po numerze krzesła) i numery
// krzeseł w kolejności
func roomSeatTables(db *DB, room Room, event Event) (map[int64]seatTable, []int64) {
	sr := buildSVGRoom(db, room, event)
	names := map[int64]string{}
	for _, t := range sr.Tables {
		names[t.Number] = t.Label
	}
	out := map[int64]seatTable{}
	var nums []int64
	for _, c := range sr.Chairs {
		nums = append(nums, c.Number)
		if no := tableOfChair(c, sr.Tables); no > 0 {
			out[c.Number] = seatTable{No: no, Name: names[no]}
		}
	}
	sort.Slice(nums, func(i, k int) bool { return nums[i] < nums[k] })
	return out, nums
}

// ticketSeats - miejsca zamówienia z salą i stołem. Sala po ID (roomIDs),
// a bez niego po nazwie spośród sal imprezy.
func ticketSeats(db *DB, event Event, nums []int, roomIDs []int64, roomNames []string, prices []int) []TicketSeat {
	var rooms []Room
	if db != nil && event.ID != 0 {
		var err error
		if rooms, err = db.EventGetRooms(event.ID); err != nil {
			log.Printf("ticketSeats: rooms of event %d: %v", event.ID, err)
		}
	}
	tables := map[int64]map[int64]seatTable{}
	tablesOf := func(r Room) map[int64]seatTable {
		if t, ok := tables[r.ID]; ok {
			return t
		}
		t, _ := roomSeatTables(db, r, event)
		tables[r.ID] = t
		return t
	}

	out := make([]TicketSeat, 0, len(nums))
	for i, n := range nums {
		s := TicketSeat{Number: n}
		if i < len(prices) && len(prices) == len(nums) {
			s.Price, s.HasPrice = int64(prices[i]), true
		}
		if i < len(roomNames) {
			s.Room = roomNames[i]
		}
		var room *Room
		for k := range rooms {
			if i < len(roomIDs) && rooms[k].ID == roomIDs[i] {
				room = &rooms[k]
			}
		}
		for k := range rooms {
			if room == nil && s.Room != "" && rooms[k].Name == s.Room {
				room = &rooms[k]
			}
		}
		if room == nil && len(rooms) == 1 {
			room = &rooms[0]
		}
		if room != nil {
			if s.Room == "" {
				s.Room = room.Name
			}
			if t, ok := tablesOf(*room)[int64(n)]; ok {
				s.TableNo, s.Table = t.No, t.Name
			}
		}
		out = append(out, s)
	}
	return out
}

var pdfAction = regexp.MustCompile(`\{\{\s*\.PDF\s+("(?:[^"\\]|\\.)*")\s*\}\}`)

// mailTicketInfo - dawny "Tekst na bilecie" z maila dla gościa imprezy
// ({{.PDF "..."}}), do domyślnego projektu
func mailTicketInfo(db *DB, user User, event Event) (info string, attached bool) {
	id := event.ThankYouNotificationsID.Int64
	if id <= 0 {
		return "", false
	}
	n, err := db.NotificationGetByID(id, user.ID)
	if err != nil {
		return "", false
	}
	m := pdfAction.FindStringSubmatch(n.Text)
	if m == nil {
		return "", false
	}
	s, err := strconv.Unquote(m[1])
	if err != nil {
		return "", true
	}
	return s, true
}

func eventRoomCount(db *DB, event Event) int {
	if db == nil || event.ID == 0 {
		return 0
	}
	rooms, err := db.EventGetRooms(event.ID)
	if err != nil {
		return 0
	}
	return len(rooms)
}

// eventTicketDesign - projekt biletu imprezy (bez zapisanego: domyślny
// z tekstem info); saved - impreza ma własny projekt
func eventTicketDesign(db *DB, event Event, info string) (TicketDesign, bool) {
	return ParseTicketDesign(event.Ticket, info, eventRoomCount(db, event) > 1)
}

// newTicketJob - bilety imprezy dla miejsc seats
func newTicketJob(user User, event Event, d TicketDesign, seats []TicketSeat) *TicketJob {
	lang := KnownLang(event.Language.String)
	return &TicketJob{
		Design:   d,
		Lang:     lang,
		Event:    event.Name,
		Date:     FormatDate(lang, event.Date),
		Org:      user.Organization.String,
		Currency: event.DefaultCurrency,
		Seats:    seats,
	}
}

// sampleTicketSeats - n przykładowych miejsc imprezy do podglądu; najpierw
// krzesła przy stołach z nazwą, potem przy stołach, potem pozostałe
func sampleTicketSeats(db *DB, event Event, n int) []TicketSeat {
	rooms, err := db.EventGetRooms(event.ID)
	if err != nil || len(rooms) == 0 {
		var out []TicketSeat
		for i := 0; i < n; i++ {
			out = append(out, TicketSeat{Number: 12 + i, Room: "Sala", TableNo: 3, Price: event.DefaultPrice, HasPrice: true})
		}
		return out
	}
	var named, table, rest []TicketSeat
	for _, r := range rooms {
		tables, nums := roomSeatTables(db, r, event)
		for _, num := range nums {
			s := TicketSeat{Number: int(num), Room: r.Name, Price: event.DefaultPrice, HasPrice: true}
			t, ok := tables[num]
			s.TableNo, s.Table = t.No, t.Name
			switch {
			case ok && t.Name != "":
				named = append(named, s)
			case ok:
				table = append(table, s)
			default:
				rest = append(rest, s)
			}
		}
	}
	all := append(append(named, table...), rest...)
	if len(all) == 0 {
		all = []TicketSeat{{Number: 12, Room: rooms[0].Name, Price: event.DefaultPrice, HasPrice: true}}
	}
	if len(all) > n {
		all = all[:n]
	}
	return all
}

// --- strona edytora -------------------------------------------------------------

type nTicketVars struct {
	NPage
	ID        int64
	Name      string
	Design    template.JS
	Default   template.JS
	Saved     bool
	Accents   []string
	OrgName   string
	BackURL   string
	MailPDF   bool
	HasMail   bool
	MailID    int64
	EventLang string
	EventDate string
	SVG       template.HTML
}

// TicketPage - /admin/events/{id}/ticket: projekt biletu PDF
func TicketPage(db *DB, cs *sessions.CookieStore) func(w http.ResponseWriter, r *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		user, event, ok := adminEventHTML(w, r, db, cs)
		if !ok {
			return
		}
		lang := PanelLang(r)
		info, attached := mailTicketInfo(db, user, event)
		d, saved := eventTicketDesign(db, event, info)
		def := DefaultTicketDesign(info, eventRoomCount(db, event) > 1)
		dj, _ := json.Marshal(d)
		defj, _ := json.Marshal(def)

		job := newTicketJob(user, event, d, sampleTicketSeats(db, event, 1))
		svg, _, err := TicketPreview(job)
		if err != nil {
			log.Printf("TicketPage: preview: %v", err)
		}

		v := nTicketVars{
			NPage: NPage{
				Title:   T(lang, "ticket.title") + " – " + event.Name,
				Crumb:   event.Name,
				OrgName: orgName(user),
				UpURL:   fmt.Sprintf("/admin/events/%d#bilety", event.ID),
				UpLabel: event.Name,
				NoOrg:   noOrg(r),
			},
			ID:        event.ID,
			Name:      event.Name,
			Design:    template.JS(dj),
			Default:   template.JS(defj),
			Saved:     saved,
			Accents:   TicketAccents,
			OrgName:   user.Organization.String,
			BackURL:   fmt.Sprintf("/admin/events/%d#bilety", event.ID),
			MailPDF:   attached,
			HasMail:   event.ThankYouNotificationsID.Int64 > 0,
			MailID:    event.ThankYouNotificationsID.Int64,
			EventLang: KnownLang(event.Language.String),
			EventDate: FormatDate(KnownLang(event.Language.String), event.Date),
			SVG:       template.HTML(svg),
		}
		nRender(w, r, lang, v, "tmpl/n_ticket.html")
	}
}

type ticketMsg struct {
	Design TicketDesign `json:"design"`
}

func readTicketMsg(w http.ResponseWriter, r *http.Request) (TicketDesign, bool) {
	var m ticketMsg
	body, err := io.ReadAll(io.LimitReader(r.Body, 64<<10))
	if err == nil {
		err = json.Unmarshal(body, &m)
	}
	if err != nil {
		jsonMsg(w, http.StatusBadRequest, map[string]string{"msg": err.Error()})
		return m.Design, false
	}
	m.Design.Normalize()
	return m.Design, true
}

// TicketPreviewAPI - POST /api/events/{id}/ticket/preview: podgląd
// projektu (jeszcze niezapisanego), ucięte elementy i nazwy plików
func TicketPreviewAPI(db *DB, cs *sessions.CookieStore) func(w http.ResponseWriter, r *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		user, event, ok := adminEvent(w, r, db, cs)
		if !ok {
			return
		}
		d, ok := readTicketMsg(w, r)
		if !ok {
			return
		}
		job := newTicketJob(user, event, d, sampleTicketSeats(db, event, 1))
		svg, cut, err := TicketPreview(job)
		if err != nil {
			log.Printf("TicketPreviewAPI: %v", err)
			jsonMsg(w, http.StatusInternalServerError, map[string]string{"msg": err.Error()})
			return
		}
		sheet, one, fileCut := job.TicketFiles()
		if cut == nil {
			cut = []string{}
		}
		jsonMsg(w, http.StatusOK, map[string]interface{}{
			"svg":      svg,
			"cut":      cut,
			"sheet":    sheet,
			"one":      one[0],
			"file_cut": fileCut,
			"per_page": d.PerPage(),
		})
	}
}

// TicketSaveAPI - POST /api/events/{id}/ticket: zapis projektu
func TicketSaveAPI(db *DB, cs *sessions.CookieStore) func(w http.ResponseWriter, r *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		user, event, ok := adminEvent(w, r, db, cs)
		if !ok {
			return
		}
		d, ok := readTicketMsg(w, r)
		if !ok {
			return
		}
		if err := db.EventSetTicket(event.ID, user.ID, d.String()); err != nil {
			log.Printf("TicketSaveAPI: %v", err)
			jsonMsg(w, http.StatusInternalServerError, map[string]string{"msg": err.Error()})
			return
		}
		jsonMsg(w, http.StatusOK, map[string]string{"msg": "saved"})
	}
}

// TicketSampleAPI - POST /api/events/{id}/ticket/sample.pdf: arkusz A4
// z przykładowymi biletami projektu
func TicketSampleAPI(db *DB, cs *sessions.CookieStore) func(w http.ResponseWriter, r *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		user, event, ok := adminEvent(w, r, db, cs)
		if !ok {
			return
		}
		d, ok := readTicketMsg(w, r)
		if !ok {
			return
		}
		job := newTicketJob(user, event, d, sampleTicketSeats(db, event, 3))
		dir, err := os.MkdirTemp("", TicketTmpPrefix+"*")
		if err != nil {
			jsonMsg(w, http.StatusInternalServerError, map[string]string{"msg": err.Error()})
			return
		}
		defer os.RemoveAll(dir)
		files, err := GenerateTickets(dir, job)
		if err != nil || len(files) == 0 {
			log.Printf("TicketSampleAPI: %v", err)
			jsonMsg(w, http.StatusInternalServerError, map[string]string{"msg": fmt.Sprint(err)})
			return
		}
		b, err := os.ReadFile(files[0])
		if err != nil {
			jsonMsg(w, http.StatusInternalServerError, map[string]string{"msg": err.Error()})
			return
		}
		sheet, _, _ := job.TicketFiles()
		w.Header().Set("Content-Type", "application/pdf")
		w.Header().Set("Content-Disposition", "inline; filename*=UTF-8''"+url.PathEscape(sheet))
		w.Write(b)
	}
}
