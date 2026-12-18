package main

import (
	"bytes"
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/signintech/gopdf"
)

// Projekt biletu z przeglądarki albo bazy zawsze ma każdy element raz,
// znane wielkości i kolor.
func TestTicketDesignNormalize(t *testing.T) {
	d := TicketDesign{Height: "xxl", Accent: "red", Items: []TicketItem{
		{Key: "seat", On: true, Size: "huge", Stub: true},
		{Key: "seat", On: false},
		{Key: "evil", On: true},
		{Key: "table", On: true, Mode: "weird"},
		{Key: "room", On: true, Text: "nie dla sali"},
		{Key: "name", On: true, Text: " Bal\n2027 "},
	}}
	d.Normalize()
	if d.Height != "m" || d.Accent != "" {
		t.Errorf("height/accent: %q %q", d.Height, d.Accent)
	}
	if len(d.Items) != len(ticketKeys) {
		t.Fatalf("items: %+v", d.Items)
	}
	if s := d.Item("seat"); !s.On || s.Size != "m" || !s.Stub {
		t.Errorf("seat: %+v", s)
	}
	if d.Item("table").Mode != "" || d.Item("room").Text != "" || d.Item("name").Text != "Bal 2027" {
		t.Errorf("table/room/name: %+v %+v %+v", d.Item("table"), d.Item("room"), d.Item("name"))
	}
	if d.Items[0].Key != "seat" || d.Item("qr").On {
		t.Errorf("order or missing items: %+v", d.Items)
	}
	if d.PerPage() != 5 {
		t.Errorf("per page: %d", d.PerPage())
	}
}

// Bez własnego projektu bilet bierze "Tekst na bilecie" z maila i wtedy
// nie dubluje daty.
func TestDefaultTicketDesign(t *testing.T) {
	d := DefaultTicketDesign("Dom Polski, 7.3.2026, 19:00", false)
	if !d.Item("text").On || d.Item("text").Text != "Dom Polski, 7.3.2026, 19:00" || d.Item("date").On || d.Item("room").On {
		t.Errorf("with info: %+v", d.Items)
	}
	d = DefaultTicketDesign("", true)
	if d.Item("text").On || !d.Item("date").On || !d.Item("room").On || !d.Item("table").On {
		t.Errorf("without info: %+v", d.Items)
	}
	if got, saved := ParseTicketDesign("{zepsuty", "x", false); saved || got.Item("text").Text != "x" {
		t.Errorf("broken JSON: %v %+v", saved, got)
	}
}

func TestTicketFiles(t *testing.T) {
	j := &TicketJob{Event: `Bal: "Polski" 2027/28`, Design: DefaultTicketDesign("", true),
		Seats: []TicketSeat{{Number: 5, Room: "Sala duża"}, {Number: 5, Room: "Balkon"}, {Number: 7, Room: "Sala duża"}}}
	sheet, one, cut := j.TicketFiles()
	if sheet != "Bal_Polski_2027_28_A4.pdf" || cut {
		t.Errorf("sheet %q cut %v", sheet, cut)
	}
	if n, _ := ticketFileName("Sala główna - parter – lewa", 60); n != "Sala_główna-parter-lewa" {
		t.Errorf("dashes: %q", n)
	}
	want := []string{"Bal_Polski_2027_28_Sala_duża_5.pdf", "Bal_Polski_2027_28_Balkon_5.pdf", "Bal_Polski_2027_28_Sala_duża_7.pdf"}
	if strings.Join(one, "|") != strings.Join(want, "|") {
		t.Errorf("one: %v", one)
	}

	// bez sali w nazwie to samo miejsce dwóch sal nie nadpisuje pliku
	j.Design.Item("room").On = false
	if _, one, _ = j.TicketFiles(); one[0] == one[1] {
		t.Errorf("same file for two seats: %v", one)
	}

	j.Design.File = strings.Repeat("Wielki bal ", 20)
	sheet, _, cut = j.TicketFiles()
	if !cut || len([]rune(strings.TrimSuffix(sheet, "_A4.pdf"))) > TicketFileMax {
		t.Errorf("long name: %q cut %v", sheet, cut)
	}

	j.Design.File = "../../"
	if sheet, _, _ = j.TicketFiles(); sheet != "bilet_A4.pdf" {
		t.Errorf("path only: %q", sheet)
	}
}

// ticketFontsOrSkip - czcionki leżą w media/fonts (poza repozytorium)
func ticketFontsOrSkip(t *testing.T) {
	t.Helper()
	if _, err := os.Stat(filepath.Join(FontsDir, "NotoSans-Bold.ttf")); err != nil {
		t.Skip("no fonts in media/fonts")
	}
	if err := LoadLocales(); err != nil {
		t.Fatal(err)
	}
}

func TestGenerateTickets(t *testing.T) {
	ticketFontsOrSkip(t)
	d := DefaultTicketDesign("", true)
	d.Height = "s" // 6 na A4
	j := &TicketJob{Design: d, Lang: "cs", Event: "Bal 2027", Date: "14. 2. 2027", Org: "Macierz Szkolna", Currency: "Kč"}
	for i := 1; i <= 7; i++ {
		j.Seats = append(j.Seats, TicketSeat{Number: i, Room: "Sala", TableNo: 2, Table: "Rzym", Price: 300, HasPrice: true})
	}
	dir := t.TempDir()
	files, err := GenerateTickets(dir, j)
	if err != nil {
		t.Fatal(err)
	}
	if len(files) != 8 {
		t.Fatalf("files: %v", files)
	}
	sheet, err := os.ReadFile(files[0])
	if err != nil {
		t.Fatal(err)
	}
	if n := bytes.Count(sheet, []byte("/Type /Page\n")); n != 2 {
		t.Errorf("A4 sheet has %d pages, want 2", n)
	}
	one, err := os.ReadFile(files[1])
	if err != nil || bytes.Count(one, []byte("/Type /Page\n")) != 1 {
		t.Errorf("single ticket: %v", err)
	}
}

// Układ: stół z nazwą na odcinku, za długi tekst ucięty i zgłoszony,
// napisy w obrębie biletu i poza kodem QR.
func TestTicketLayout(t *testing.T) {
	ticketFontsOrSkip(t)
	d := DefaultTicketDesign("", false)
	j := &TicketJob{Design: d, Lang: "pl", Event: "Bal Polski 2027 – wielki bal karnawałowy w Domu Polskim w Karwinie",
		Date: "14.2.2027", Org: "Polski Związek Kulturalno-Oświatowy",
		Seats: []TicketSeat{{Number: 5, Room: "Sala", TableNo: 3, Table: "Rzym"}}}

	svg, cut, err := TicketPreview(j)
	if err != nil {
		t.Fatal(err)
	}
	if len(cut) != 0 {
		t.Errorf("default design cut: %v", cut)
	}
	for _, s := range []string{"MIEJSCE 5", "Stół Rzym", `data-k="qr"`, "14.2.2027"} {
		if !strings.Contains(svg, s) {
			t.Errorf("preview without %q", s)
		}
	}

	pdf, err := newTicketPDF(gopdf.Rect{W: A4W, H: A4H})
	if err != nil {
		t.Fatal(err)
	}
	L := layoutTicket(pdf, j, j.Seats[0])
	var qr tkBlock
	for _, b := range L.Blocks {
		if b.Key == "qr" {
			qr = b
		}
	}
	for _, b := range L.Blocks {
		for _, ln := range b.Lines {
			if ln.X < 0 || ln.X+ln.W > L.W+0.01 || ln.Base > L.H {
				t.Errorf("%s line %q outside the ticket: x %.1f w %.1f base %.1f", b.Key, ln.Text, ln.X, ln.W, ln.Base)
			}
			if b.Key == "name" && ln.X+ln.W > L.StubX {
				t.Errorf("name runs into the stub: %q", ln.Text)
			}
		}
	}
	if qr.Key == "" || qr.X < L.StubX {
		t.Errorf("qr not on the stub: %+v", qr)
	}

	// za długi tekst: ucięty z wielokropkiem
	j.Design.Item("text").On = true
	j.Design.Item("text").Text = strings.Repeat("Bardzo długi opis imprezy, który się nie zmieści. ", 20)
	_, cut, _ = TicketPreview(j)
	if len(cut) == 0 {
		t.Errorf("long text not reported")
	}
	L = layoutTicket(pdf, j, j.Seats[0])
	for _, b := range L.Blocks {
		if b.Key == "text" && !strings.HasSuffix(b.Lines[len(b.Lines)-1].Text, "…") {
			t.Errorf("cut text without ellipsis: %q", b.Lines[len(b.Lines)-1].Text)
		}
	}

	// numer stołu zamiast nazwy
	j.Design.Item("table").Mode = "number"
	if svg, _, _ = TicketPreview(j); !strings.Contains(svg, "Stół 3") {
		t.Errorf("table number mode")
	}
}

// Bilety zamówienia: projekt imprezy, stół krzesła z planu sali, pliki
// tymczasowe usunięte po wysyłce.
func TestOrderTicketsPDF(t *testing.T) {
	ticketFontsOrSkip(t)
	db := newTestDB(t)
	userID := addUser(t, db, "org@example.com", "org")
	user, err := db.UserGetByID(userID)
	if err != nil {
		t.Fatal(err)
	}
	eventID := addEvent(t, db, userID, "Bal")
	roomID := must(t)(db.RoomAdd(&Room{Name: "Sala", Width: 800, Height: 600}))
	must(t)(db.FurnitureAdd(&Furniture{Number: 4, Type: "table", X: 100, Y: 100, Width: sql.NullInt64{Int64: 100, Valid: true}, Height: sql.NullInt64{Int64: 40, Valid: true}, Label: ToNS("Rzym"), RoomID: roomID}))
	must(t)(db.FurnitureAdd(&Furniture{Number: 9, Type: "chair", X: 110, Y: 145, RoomID: roomID}))
	if err := db.EventAddRoom(eventID, roomID); err != nil {
		t.Fatal(err)
	}
	event, err := db.EventGetByID(eventID)
	if err != nil {
		t.Fatal(err)
	}

	seats := ticketSeats(db, event, []int{9}, []int64{roomID}, nil, []int{250}, nil)
	if len(seats) != 1 || seats[0].TableNo != 4 || seats[0].Table != "Rzym" || seats[0].Room != "Sala" || seats[0].Price != 250 {
		t.Fatalf("seats: %+v", seats)
	}

	d := DefaultTicketDesign("", false)
	d.File = "Bilet balowy"
	if err := db.EventSetTicket(eventID, userID, d.String()); err != nil {
		t.Fatal(err)
	}
	of := orderFuncsFromOrder(Order{EventID: eventID, Sits: "9", Rooms: "Sala", Prices: "250", Name: "Jan", Surname: "Nowak"}, db, user)
	renderOrderTmpl(`<p>Dziękujemy</p>{{.PDF "stary tekst"}}`, of)
	if len(of.AttachedFiles) != 2 || filepath.Base(of.AttachedFiles[0]) != "Bilet_balowy_A4.pdf" || filepath.Base(of.AttachedFiles[1]) != "Bilet_balowy_9.pdf" {
		t.Fatalf("attached: %v", of.AttachedFiles)
	}
	if strings.HasPrefix(of.AttachedFiles[0], MEDIAROOT) {
		t.Errorf("tickets in public media: %v", of.AttachedFiles[0])
	}
	for _, f := range of.AttachedFiles {
		if _, err := os.Stat(f); err != nil {
			t.Errorf("missing %s: %v", f, err)
		}
	}
	of.cleanup()
	if _, err := os.Stat(filepath.Dir(of.AttachedFiles[0])); !os.IsNotExist(err) {
		t.Errorf("ticket dir left after cleanup: %v", err)
	}
}

func TestRemoveTicketTmp(t *testing.T) {
	tmp := t.TempDir()
	old := filepath.Join(tmp, TicketTmpPrefix+"old")
	fresh := filepath.Join(tmp, TicketTmpPrefix+"fresh")
	other := filepath.Join(tmp, "something-else")
	for _, d := range []string{old, fresh, other} {
		if err := os.MkdirAll(d, 0755); err != nil {
			t.Fatal(err)
		}
	}
	past := time.Now().Add(-3 * time.Hour)
	os.Chtimes(old, past, past)
	os.Chtimes(other, past, past)
	if n := removeTicketTmp(tmp, time.Now().Add(-time.Hour)); n != 1 {
		t.Errorf("removed %d", n)
	}
	for d, want := range map[string]bool{old: false, fresh: true, other: true} {
		if _, err := os.Stat(d); (err == nil) != want {
			t.Errorf("%s exists=%v", d, err == nil)
		}
	}
}
