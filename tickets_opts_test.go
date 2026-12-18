package main

// Opcje projektu biletu: styl i kolor napisów, napisy przed numerem miejsca
// i stołu, data słownie, tło, dodatki z zamówienia.

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/signintech/gopdf"
)

// Stary projekt (bez "b") pogrubia jak dotąd; złe kolory, etykiety
// i pola wypadają.
func TestTicketDesignNormalizeOpts(t *testing.T) {
	var d TicketDesign
	if err := json.Unmarshal([]byte(`{"h":"m","items":[
		{"k":"name","on":true,"size":"m"},
		{"k":"org","on":true,"size":"m","b":true,"i":true,"u":true,"color":"#ABCDEF","label":"x","fields":["a"]},
		{"k":"seat","on":true,"size":"m","label":"  Miejsce\n "},
		{"k":"date","on":true,"size":"m","mode":"long","color":"red"},
		{"k":"addons","on":true,"size":"m","mode":"value","fields":["kolacja"," ",""]},
		{"k":"qr","on":true,"size":"m","b":true,"color":"#000000"}],
		"bg":{"t":"img","img":"../../etc/passwd.png","fade":300}}`), &d); err != nil {
		t.Fatal(err)
	}
	d.Normalize()
	if n := d.Item("name"); n.Bold == nil || !*n.Bold {
		t.Errorf("name bold by default: %+v", n)
	}
	if o := d.Item("org"); !*o.Bold || !o.Italic || !o.Under || o.Color != "#abcdef" || o.Label != nil || o.Fields != nil {
		t.Errorf("org: %+v", o)
	}
	if s := d.Item("seat"); s.Label == nil || *s.Label != "Miejsce" {
		t.Errorf("seat label: %+v", s)
	}
	if dt := d.Item("date"); dt.Mode != "long" || dt.Color != "" {
		t.Errorf("date: %+v", dt)
	}
	if a := d.Item("addons"); a.Mode != "value" || len(a.Fields) != 1 || a.Fields[0] != "kolacja" {
		t.Errorf("addons: %+v", a)
	}
	if q := d.Item("qr"); *q.Bold || q.Color != "" {
		t.Errorf("qr: %+v", q)
	}
	if d.Bg.Type != "img" || d.Bg.Img != "etc/passwd.png" || d.Bg.Fade != 90 {
		t.Errorf("bg: %+v", d.Bg)
	}
	for _, bg := range []TicketBg{{Type: "img", Img: "x.exe"}, {Type: "img"}, {Type: "nope", C1: "#ffffff"}} {
		bg.Normalize()
		if bg != (TicketBg{}) {
			t.Errorf("bg should be empty: %+v", bg)
		}
	}
	g := TicketBg{Type: "grad", C1: "#FF0000", C2: "zły", Dir: "x"}
	g.Normalize()
	if g.C1 != "#ff0000" || g.C2 != "#dbeafe" || g.Dir != "h" {
		t.Errorf("grad: %+v", g)
	}
}

func TestFormatDateLong(t *testing.T) {
	d := time.Date(2026, 2, 2, 19, 0, 0, 0, time.Local).Unix()
	for lang, want := range map[string]string{"pl": "2 lutego 2026", "cs": "2. února 2026", "en": "2 February 2026"} {
		if got := FormatDateLong(lang, d); got != want {
			t.Errorf("%s: %q, want %q", lang, got, want)
		}
	}
	if FormatDate("pl", d) != "2.2.2026" || FormatDateLong("pl", 0) != "" {
		t.Errorf("short / empty date")
	}
}

func TestTicketItemTextOpts(t *testing.T) {
	if err := LoadLocales(); err != nil {
		t.Fatal(err)
	}
	d := DefaultTicketDesign("", false)
	d.Normalize()
	j := &TicketJob{Design: d, Lang: "pl", Event: "Bal", Date: "2.2.2026", DateLong: "2 lutego 2026"}
	s := TicketSeat{Number: 12, TableNo: 3, Table: "Rzym", Addons: []TicketAddon{
		{Name: "obiad", Label: "Obiad", Value: "wege"},
		{Name: "kolacja", Label: "Kolacja", Value: "ryba"},
	}}
	str := func(v string) *string { return &v }
	cases := []struct {
		it   TicketItem
		want string
	}{
		{TicketItem{Key: "seat"}, "MIEJSCE 12"},
		{TicketItem{Key: "seat", Label: str("Sitz")}, "Sitz 12"},
		{TicketItem{Key: "seat", Label: str("")}, "12"},
		{TicketItem{Key: "table"}, "Stół Rzym"},
		{TicketItem{Key: "table", Label: str("")}, "Rzym"},
		{TicketItem{Key: "table", Mode: "number", Label: str("Tisch")}, "Tisch 3"},
		{TicketItem{Key: "date"}, "2.2.2026"},
		{TicketItem{Key: "date", Mode: "long", Text: "19:00"}, "2 lutego 2026, 19:00"},
		{TicketItem{Key: "addons"}, "Obiad: wege\nKolacja: ryba"},
		{TicketItem{Key: "addons", Mode: "value", Fields: []string{"kolacja"}}, "ryba"},
		{TicketItem{Key: "addons", Fields: []string{"-"}}, ""},
	}
	for _, c := range cases {
		if got := j.itemText(c.it, s); got != c.want {
			t.Errorf("%+v: %q, want %q", c.it, got, c.want)
		}
	}

	// własna nazwa imprezy daje nazwę plików
	j.Design.Item("name").Text = "Bal Maturalny"
	j.Seats = []TicketSeat{s}
	if sheet, _, _ := j.TicketFiles(); sheet != "Bal_Maturalny_A4.pdf" {
		t.Errorf("sheet: %q", sheet)
	}
}

// Styl, kolor i tło trafiają do podglądu SVG (i tym samym układem do PDF).
func TestTicketPreviewStyleAndBg(t *testing.T) {
	ticketFontsOrSkip(t)
	d := DefaultTicketDesign("", false)
	n := d.Item("name")
	f := false
	n.Bold, n.Italic, n.Under, n.Color = &f, true, true, "#123456"
	d.Bg = TicketBg{Type: "grad", C1: "#ffffff", C2: "#000000", Dir: "d"}
	j := &TicketJob{Design: d, Lang: "pl", Event: "Bal", Seats: []TicketSeat{{Number: 1}}}
	svg, _, err := TicketPreview(j)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`font-style="italic"`, `fill="#123456"`, `data:image/png;base64,`} {
		if !strings.Contains(svg, want) {
			t.Errorf("svg without %s", want)
		}
	}

	// obrazek tła z katalogu organizacji, rozjaśniony; PDF się zapisuje
	dir := t.TempDir()
	b, _, err := ticketBgImage(TicketBg{Type: "grad", C1: "#ff0000", C2: "#0000ff", Dir: "h"}, "", 40, 10)
	if err != nil {
		t.Fatal(err)
	}
	if img, err := png.Decode(bytes.NewReader(b)); err != nil || img.Bounds().Dx() != 120 {
		t.Fatalf("gradient png: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "tlo.png"), b, 0o644); err != nil {
		t.Fatal(err)
	}
	j.MediaDir = dir
	j.Design.Bg = TicketBg{Type: "img", Img: "tlo.png", Fade: 50}
	svg, _, err = TicketPreview(j)
	if err != nil || !strings.Contains(svg, `data:image/jpeg;base64,`) {
		t.Errorf("image background missing: %v", err)
	}
	if _, err := GenerateTickets(dir, j); err != nil {
		t.Errorf("pdf with background: %v", err)
	}
	j.Design.Bg.Img = "brak.png" // brakujący plik: bilet bez tła
	if svg, _, err = TicketPreview(j); err != nil || strings.Contains(svg, "data:image/jpeg") {
		t.Errorf("missing image: %v", err)
	}
}

// Dodatki zamówienia na biletach: pole "dla każdego miejsca" daje każdemu
// miejscu jego odpowiedź, pozostałe są na każdym bilecie, pól z ceną nie ma.
func TestTicketSeatAddons(t *testing.T) {
	db := newTestDB(t)
	userID := addUser(t, db, "org@example.com", "org")
	user, _ := db.UserGetByID(userID)
	eventID := addEvent(t, db, userID, "Bal")
	templID := must(t)(db.FormTemplateAdd(&FormTemplate{Name: "dodatki", URL: "dodatki", Content: ToNS(addonsContent),
		CreatedDate: nowUnix(), UserID: userID, EventID: ToNI(eventID)}))
	if err := db.EventSetAddonsTemplate(eventID, userID, ToNI(templID)); err != nil {
		t.Fatal(err)
	}
	for _, f := range []FormField{
		{Name: "obiad", Display: "Obiad", Type: "select", FormTemplateID: templID},
		{Name: "porcja", Display: "Dodatkowa porcja", Type: "multiplierField", FormTemplateID: templID},
		{Name: "godzina", Display: "Godzina przyjazdu", Type: "text", FormTemplateID: templID},
		{Name: "kolacja-perseat", Display: "Kolacja", Type: "select", FormTemplateID: templID},
	} {
		must(t)(db.FormFieldAdd(&f))
	}
	event, err := db.EventGetByID(eventID)
	if err != nil {
		t.Fatal(err)
	}
	custID := must(t)(db.CustomerAdd(&Customer{Email: "g@example.com"}))
	var resIDs []int64
	for i := 0; i < 2; i++ {
		resIDs = append(resIDs, must(t)(db.ReservationAdd(&Reservation{OrderedDate: ToNI(nowUnix()), Price: ToNI(100),
			Currency: ToNS("Kč"), Status: "ordered", FurnitureID: int64(900 + i), EventID: eventID, CustomerID: custID})))
	}
	orderID, _ := SaveOrderWithAddons(db, event, user, custID, resIDs, "", map[string][]string{
		"addon-obiad": {"wege"}, "addon-porcja-amount": {"2"}, "addon-godzina": {"18:00"},
		"addon-kolacja-perseat-1": {"miesna"}, "addon-kolacja-perseat-2": {"wege"},
	})
	if orderID == 0 {
		t.Fatal("no order")
	}

	seats := []TicketSeat{{Number: 5}, {Number: 6}, {Number: 7}}
	addTicketAddons(db, event, seats, []int64{orderID, orderID, 0})
	get := func(s TicketSeat, name string) string {
		for _, a := range s.Addons {
			if a.Name == name {
				return a.Value
			}
		}
		return ""
	}
	if get(seats[0], "godzina") != "18:00" || get(seats[1], "godzina") != "18:00" || get(seats[0], "porcja") != "" {
		t.Errorf("shared fields: %+v / %+v", seats[0].Addons, seats[1].Addons)
	}
	k1, k2 := get(seats[0], "kolacja-perseat"), get(seats[1], "kolacja-perseat")
	if k1 == "" || k2 == "" || k1 == k2 || strings.Contains(k1, ",") {
		t.Errorf("per seat: %q %q", k1, k2)
	}
	if len(seats[2].Addons) != 0 {
		t.Errorf("seat without order: %+v", seats[2].Addons)
	}
	// przykładowe odpowiedzi do podglądu: bez pól z ceną
	for _, a := range sampleAddons(db, event) {
		if a.Name == "porcja" {
			t.Errorf("priced field in sample")
		}
	}
}

func TestTicketMailDraft(t *testing.T) {
	for _, lang := range []string{"pl", "cs", "en"} {
		subj, text := ticketMailDraft(lang)
		if subj == "" || !pdfAction.MatchString(text) {
			t.Errorf("%s: %q %q", lang, subj, text)
		}
	}
}

// Style biletu: domyślny czarno-biały i jasne tematy stron gościa,
// z poprawnymi kolorami (zapisany projekt po Normalize ma te same wartości,
// więc edytor rozpoznaje styl).
func TestTicketThemes(t *testing.T) {
	if th := ticketThemes[0]; th.Key != ticketThemeDefault || th.Accent != "" || th.Ink != "" || th.Bg != (TicketBg{}) {
		t.Errorf("default style: %+v", th)
	}
	for _, th := range ticketThemes[1:] {
		if ThemeKey(th.Key) != th.Key {
			t.Errorf("%s is not a guest theme", th.Key)
		}
		for _, g := range guestThemes {
			if g.Key == th.Key && g.Dark {
				t.Errorf("dark style %s", th.Key)
			}
		}
		d := TicketDesign{Accent: th.Accent, Ink: th.Ink, Bg: th.Bg}
		d.Normalize()
		if d.Accent != th.Accent || d.Ink != th.Ink || d.Bg != th.Bg {
			t.Errorf("%s changes on Normalize: %+v", th.Key, d)
		}
	}
}

// Obrazek na bilecie (domyślnie wyłączony): przezroczysty PNG z katalogu
// organizacji trafia do podglądu i PDF, szeroki nie wychodzi poza swoją część.
func TestTicketImageItem(t *testing.T) {
	ticketFontsOrSkip(t)
	d := DefaultTicketDesign("", false)
	if d.Item("img").On || d.Items[0].Key != "img" {
		t.Fatalf("img item: %+v", d.Items[0])
	}
	bad := TicketItem{Key: "img", Img: "../../tajne.txt"}
	d2 := TicketDesign{Items: []TicketItem{bad}}
	d2.Normalize()
	if d2.Item("img").Img != "" {
		t.Errorf("bad image kept: %q", d2.Item("img").Img)
	}

	dir := t.TempDir()
	img := image.NewNRGBA(image.Rect(0, 0, 400, 50)) // przezroczysty, 8:1
	img.Set(10, 10, color.NRGBA{255, 0, 0, 255})
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "logo.png"), b.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	it := d.Item("img")
	it.On, it.Img, it.Size = true, "logo.png", "xl"
	j := &TicketJob{Design: d, Lang: "pl", Event: "Bal", MediaDir: dir, Seats: []TicketSeat{{Number: 1}}}
	pdf, err := newTicketPDF(gopdf.Rect{W: A4W, H: A4H})
	if err != nil {
		t.Fatal(err)
	}
	L := layoutTicket(pdf, j, j.Seats[0])
	var blk *tkBlock
	for i := range L.Blocks {
		if L.Blocks[i].Key == "img" {
			blk = &L.Blocks[i]
		}
	}
	if blk == nil || blk.X+blk.W > L.StubX || blk.W/blk.H < 7.9 || blk.W/blk.H > 8.1 {
		t.Fatalf("image block: %+v (stub %v)", blk, L.StubX)
	}
	if svg, _, err := TicketPreview(j); err != nil || !strings.Contains(svg, `<g data-k="img">`) {
		t.Errorf("preview: %v", err)
	}
	if _, err := GenerateTickets(dir, j); err != nil {
		t.Errorf("pdf: %v", err)
	}
	j.Design.Item("img").Img = "brak.png" // brakujący plik: bilet bez obrazka
	if svg, _, err := TicketPreview(j); err != nil || strings.Contains(svg, `data-k="img"`) {
		t.Errorf("missing image: %v", err)
	}
}

// Wyrównanie: napis do prawej kończy się przy prawym brzegu części,
// do środka stoi pośrodku; kod QR w części głównej może stanąć z lewej.
func TestTicketAlign(t *testing.T) {
	ticketFontsOrSkip(t)
	d := DefaultTicketDesign("", false)
	d.Item("name").Align = "r"
	d.Item("date").Align = "c"
	d.Item("seat").Align = "l"
	d.Item("org").Align = "x"
	d.Normalize()
	if d.Item("org").Align != "" {
		t.Errorf("bad align kept")
	}
	j := &TicketJob{Design: d, Lang: "pl", Event: "Bal", Date: "2.2.2026", Seats: []TicketSeat{{Number: 1}}}
	pdf, err := newTicketPDF(gopdf.Rect{W: A4W, H: A4H})
	if err != nil {
		t.Fatal(err)
	}
	L := layoutTicket(pdf, j, j.Seats[0])
	line := func(k string) tkLine {
		for _, b := range L.Blocks {
			if b.Key == k && len(b.Lines) > 0 {
				return b.Lines[0]
			}
		}
		t.Fatalf("no %s", k)
		return tkLine{}
	}
	mainX0, mainX1 := ticketPadX, L.StubX-ticketPadX
	if n := line("name"); math.Abs(n.X+n.W-mainX1) > 0.01 {
		t.Errorf("name right: %v+%v vs %v", n.X, n.W, mainX1)
	}
	if dt := line("date"); math.Abs(dt.X+dt.W/2-(mainX0+mainX1)/2) > 0.01 {
		t.Errorf("date centre: %v", dt.X)
	}
	if s := line("seat"); math.Abs(s.X-(L.StubX+4)) > 0.01 {
		t.Errorf("seat left: %v", s.X)
	}

	qr := j.Design.Item("qr")
	qr.Stub, qr.Align = false, "l"
	L = layoutTicket(pdf, j, j.Seats[0])
	for _, b := range L.Blocks {
		if b.Key == "qr" && math.Abs(b.X-ticketPadX) > 0.01 {
			t.Errorf("main qr left: %v", b.X)
		}
	}
	if n := line("name"); n.X < ticketPadX+10 {
		t.Errorf("text not after left qr: %v", n.X)
	}
}

// Odstęp między elementami: luźniej = elementy dalej od siebie; "m" i złe
// wartości zapisują się jako zwykły.
func TestTicketGap(t *testing.T) {
	ticketFontsOrSkip(t)
	for v, want := range map[string]string{"m": "", "zly": "", "xl": "xl", "s": "s"} {
		d := TicketDesign{Gap: v}
		d.Normalize()
		if d.Gap != want {
			t.Errorf("gap %q: %q", v, d.Gap)
		}
	}
	pdf, err := newTicketPDF(gopdf.Rect{W: A4W, H: A4H})
	if err != nil {
		t.Fatal(err)
	}
	dist := func(gap string) float64 {
		d := DefaultTicketDesign("", false)
		d.Gap = gap
		j := &TicketJob{Design: d, Lang: "pl", Event: "Bal", Date: "2.2.2026", Org: "Org", Seats: []TicketSeat{{Number: 1}}}
		L := layoutTicket(pdf, j, j.Seats[0])
		var name, date tkBlock
		for _, b := range L.Blocks {
			switch b.Key {
			case "name":
				name = b
			case "date":
				date = b
			}
		}
		return date.Y - (name.Y + name.H)
	}
	if s, m, xl := dist("s"), dist(""), dist("xl"); !(s < m && m < xl) || math.Abs(xl-5) > 0.01 {
		t.Errorf("gaps: %v %v %v", s, m, xl)
	}
}
