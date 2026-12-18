package main

// Bilety PDF: projekt biletu imprezy (events.ticket, JSON TicketDesign,
// tools/migration-ticket.sql), jego układ i zapis.
//
// Jeden układ (layoutTicket) rysuje i PDF (drawTicketPDF), i podgląd SVG
// w panelu (ticketSVG): szerokości napisów mierzy gopdf tą samą czcionką,
// więc podgląd pokazuje dokładnie to, co gość dostanie. Bilet ma część
// główną i - gdy coś do niej trafi - odcinek z prawej, oddzielony linią
// przerywaną. Elementy w obu częściach stoją jeden pod drugim w kolejności
// z projektu; co się nie mieści, zostaje ucięte, a edytor o tym ostrzega.
//
// Pliki powstają w katalogu tymczasowym jednej wysyłki (OrderFuncs.PDF)
// i znikają po wysłaniu maila (OrderFuncs.Cleanup); zapomniane sprząta
// RemoveGeneratedFiles.

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"html"
	"log"
	"math"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"unicode/utf8"

	"github.com/signintech/gopdf"
	qrcode "github.com/yeqown/go-qrcode/v2"
	"github.com/yeqown/go-qrcode/writer/standard"
)

const (
	FontsDir = "media/fonts"

	A4W = 210.0
	A4H = 297.0

	ticketW      = 190.0 // A4 minus marginesy po 10 mm
	ticketMargin = 10.0  // najmniejszy margines arkusza A4
	ticketPadX   = 6.0
	ticketPadY   = 5.0
	ticketStubW  = 52.0 // odcinek z prawej
	ticketBarW   = 3.0  // pasek w kolorze akcentu przy lewej krawędzi

	ptMM     = 25.4 / 72 // punkt typograficzny w mm
	fontAsc  = 1.069     // NotoSans: typoAscender / unitsPerEm
	lineH    = 1.25      // wysokość wiersza względem czcionki
	baseLine = 0.98      // linia bazowa od góry wiersza względem czcionki

	// TicketFileMax - najdłuższa nazwa pliku biletu (w znakach), bez końcówki
	TicketFileMax = 60

	TicketTmpPrefix = "rezerwo-bilety-"
)

// ticketKeys - wszystkie elementy biletu; kolejność = domyślna kolejność
var ticketKeys = []string{"img", "name", "date", "text", "org", "seat", "table", "room", "price", "addons", "qr"}

// ticketHeights - wysokość biletu: 6, 5 albo 4 bilety na stronie A4
var ticketHeights = map[string]float64{"s": 45, "m": 55, "l": 68}

// ticketScale - wielkość napisu względem ticketBase
var ticketScale = map[string]float64{"s": 0.8, "m": 1, "l": 1.25, "xl": 1.6}

// ticketBase - czcionka elementu (pt) przy wielkości "m"
var ticketBase = map[string]float64{"name": 15, "date": 11, "text": 9.5, "org": 8.5, "seat": 22, "table": 12, "room": 9.5, "price": 11, "addons": 9}

// ticketBold - elementy domyślnie pisane pogrubioną czcionką
var ticketBold = map[string]bool{"name": true, "seat": true, "table": true}

// ticketGaps - odstęp między elementami (mm); "" = "m"
var ticketGaps = map[string]float64{"s": 0.4, "m": 1.4, "l": 3, "xl": 5}

// ticketImgH - wysokość obrazka (mm); szeroki obrazek dochodzi najwyżej
// do szerokości swojej części biletu
var ticketImgH = map[string]float64{"s": 10, "m": 16, "l": 24, "xl": 34}

// ticketQRSize - bok kodu QR (mm)
var ticketQRSize = map[string]float64{"s": 14, "m": 19, "l": 25, "xl": 32}

// TicketAccents - kolory akcentu do wyboru ("" = czarny, bez paska)
var TicketAccents = []string{"", "#b3261e", "#c2410c", "#a16207", "#15803d", "#0e7490", "#1d4ed8", "#6d28d9", "#be185d"}

const ticketInk = "#1c1c1e"

// TicketItem - jeden element biletu
type TicketItem struct {
	Key  string `json:"k"`
	On   bool   `json:"on"`
	Size string `json:"size"`           // s, m, l, xl
	Stub bool   `json:"stub,omitempty"` // na odcinku z prawej
	// Text - name/org: własny napis zamiast nazwy imprezy/organizacji;
	// date: godzina; text: treść
	Text string `json:"text,omitempty"`
	// Mode - table: "" (nazwa stołu, bez niej numer) albo "number";
	// date: "" (2.2.2026) albo "long" (2 lutego 2026); addons: ""
	// ("Kolacja: ryba") albo "value" (same odpowiedzi)
	Mode string `json:"mode,omitempty"`
	// Bold - pogrubienie (nil w starych projektach = jak ticketBold),
	// Italic, Under - kursywa i podkreślenie
	Bold   *bool `json:"b,omitempty"`
	Italic bool  `json:"i,omitempty"`
	Under  bool  `json:"u,omitempty"`
	// Color - kolor napisu; "" = domyślny (akcent dla nazwy i miejsca)
	Color string `json:"color,omitempty"`
	// Label - seat/table: napis przed numerem ("Miejsce", "Stół"); nil =
	// domyślny w języku imprezy, "" = bez napisu
	Label *string `json:"label,omitempty"`
	// Fields - addons: nazwy pól dodatków na bilecie; puste = wszystkie
	Fields []string `json:"fields,omitempty"`
	// Img - img: obrazek z katalogu organizacji (banner, logo, ...)
	Img string `json:"img,omitempty"`
	// Align - wyrównanie: l, c, r; "" = jak część biletu (bilet do lewej,
	// odcinek do środka). Kod QR w części głównej stoi z boku: l albo r.
	Align string `json:"al,omitempty"`
}

// TicketBg - tło biletu
type TicketBg struct {
	Type string `json:"t,omitempty"`   // "" (białe), color, grad, img
	C1   string `json:"c1,omitempty"`  // kolor / początek gradientu
	C2   string `json:"c2,omitempty"`  // koniec gradientu
	Dir  string `json:"dir,omitempty"` // gradient: h (w prawo), v (w dół), d (po skosie)
	// Img - obrazek z katalogu organizacji (media/<org>/, banner.go),
	// przycięty do biletu; Fade - rozjaśnienie obrazka w % (0-90)
	Img  string `json:"img,omitempty"`
	Fade int    `json:"fade,omitempty"`
}

// TicketDesign - projekt biletu imprezy (events.ticket)
type TicketDesign struct {
	Height string `json:"h"`
	Accent string `json:"accent"`
	File   string `json:"file"` // początek nazwy plików; "" = nazwa imprezy
	// Gap - odstęp między elementami: s, l, xl; "" = zwykły (m)
	Gap string `json:"gap,omitempty"`
	// Ink - kolor napisów bez własnego koloru ("" = czarny), np. jasny na
	// ciemnym tle (style biletu, tickets_themes.go)
	Ink   string       `json:"ink,omitempty"`
	Bg    TicketBg     `json:"bg"`
	Items []TicketItem `json:"items"`
}

// Item - element o kluczu k (zawsze jest po Normalize)
func (d *TicketDesign) Item(k string) *TicketItem {
	for i := range d.Items {
		if d.Items[i].Key == k {
			return &d.Items[i]
		}
	}
	return nil
}

var hexColor = regexp.MustCompile(`^#[0-9a-f]{6}$`)

// Normalize poprawia projekt z przeglądarki albo bazy: każdy element
// dokładnie raz (brakujące wyłączone na końcu), znane wielkości i kolory.
func (d *TicketDesign) Normalize() {
	if _, ok := ticketHeights[d.Height]; !ok {
		d.Height = "m"
	}
	d.Accent = strings.ToLower(strings.TrimSpace(d.Accent))
	if !hexColor.MatchString(d.Accent) {
		d.Accent = ""
	}
	if _, ok := ticketGaps[d.Gap]; !ok || d.Gap == "m" {
		d.Gap = ""
	}
	d.Ink = strings.ToLower(strings.TrimSpace(d.Ink))
	if !hexColor.MatchString(d.Ink) {
		d.Ink = ""
	}
	d.File = strings.TrimSpace(d.File)
	if utf8.RuneCountInString(d.File) > 200 {
		d.File = string([]rune(d.File)[:200])
	}
	seen := map[string]bool{}
	items := make([]TicketItem, 0, len(ticketKeys))
	for _, it := range d.Items {
		if seen[it.Key] || !validTicketKey(it.Key) {
			continue
		}
		seen[it.Key] = true
		if _, ok := ticketScale[it.Size]; !ok {
			it.Size = "m"
		}
		switch {
		case it.Key == "table" && it.Mode == "number",
			it.Key == "date" && it.Mode == "long",
			it.Key == "addons" && it.Mode == "value":
		default:
			it.Mode = ""
		}
		if it.Bold == nil {
			b := ticketBold[it.Key]
			it.Bold = &b
		}
		it.Color = strings.ToLower(strings.TrimSpace(it.Color))
		if !hexColor.MatchString(it.Color) {
			it.Color = ""
		}
		if it.Key == "qr" || it.Key == "img" {
			f := false
			it.Bold, it.Italic, it.Under, it.Color = &f, false, false, ""
		}
		if it.Key == "img" {
			it.Img = cleanMediaFile(it.Img)
		} else {
			it.Img = ""
		}
		if it.Align != "l" && it.Align != "c" && it.Align != "r" {
			it.Align = ""
		}
		if it.Label != nil && (it.Key == "seat" || it.Key == "table") {
			l := strings.TrimSpace(strings.ReplaceAll(*it.Label, "\n", " "))
			if utf8.RuneCountInString(l) > 60 {
				l = string([]rune(l)[:60])
			}
			it.Label = &l
		} else {
			it.Label = nil
		}
		if it.Key == "addons" {
			var fs []string
			for _, f := range it.Fields {
				if f = strings.TrimSpace(f); f != "" && len(f) <= 200 && len(fs) < 100 {
					fs = append(fs, f)
				}
			}
			it.Fields = fs
		} else {
			it.Fields = nil
		}
		switch it.Key {
		case "name", "org", "date":
			it.Text = strings.TrimSpace(strings.ReplaceAll(it.Text, "\n", " "))
		case "text":
			it.Text = strings.TrimSpace(strings.ReplaceAll(it.Text, "\r", ""))
		default:
			it.Text = ""
		}
		if utf8.RuneCountInString(it.Text) > 1000 {
			it.Text = string([]rune(it.Text)[:1000])
		}
		items = append(items, it)
	}
	for _, k := range ticketKeys {
		if !seen[k] {
			b := ticketBold[k]
			items = append(items, TicketItem{Key: k, Size: "m", Bold: &b})
		}
	}
	d.Items = items
	d.Bg.Normalize()
}

// Normalize - znany rodzaj tła i poprawne kolory; obrazek tylko jako
// ścieżka wewnątrz katalogu organizacji
func (b *TicketBg) Normalize() {
	color := func(c, def string) string {
		c = strings.ToLower(strings.TrimSpace(c))
		if !hexColor.MatchString(c) {
			return def
		}
		return c
	}
	switch b.Type {
	case "color":
		*b = TicketBg{Type: "color", C1: color(b.C1, "#fdf6e3")}
	case "grad":
		dir := b.Dir
		if dir != "v" && dir != "d" {
			dir = "h"
		}
		*b = TicketBg{Type: "grad", C1: color(b.C1, "#ffffff"), C2: color(b.C2, "#dbeafe"), Dir: dir}
	case "img":
		f := cleanMediaFile(b.Img)
		fade := b.Fade
		if fade < 0 {
			fade = 0
		}
		if fade > 90 {
			fade = 90
		}
		if f == "" {
			*b = TicketBg{}
			return
		}
		*b = TicketBg{Type: "img", Img: f, Fade: fade}
	default:
		*b = TicketBg{}
	}
}

// cleanMediaFile - ścieżka obrazka wewnątrz katalogu organizacji ("" =
// niedozwolony plik)
func cleanMediaFile(f string) string {
	f = strings.TrimPrefix(path.Clean("/"+strings.ReplaceAll(f, "\\", "/")), "/")
	if f == "" || !bannerExts[strings.ToLower(path.Ext(f))] {
		return ""
	}
	return f
}

func validTicketKey(k string) bool {
	for _, key := range ticketKeys {
		if key == k {
			return true
		}
	}
	return false
}

func (d TicketDesign) String() string {
	b, _ := json.Marshal(d)
	return string(b)
}

// PerPage - ile biletów mieści się na stronie A4
func (d TicketDesign) PerPage() int {
	return int((A4H - 2*ticketMargin) / ticketHeights[d.Height])
}

// DefaultTicketDesign - bilet imprezy bez własnego projektu. info to dawny
// "Tekst na bilecie" z maila ({{.PDF "..."}}): zwykle miejsce, data
// i godzina, więc gdy jest, data imprezy się nie dubluje.
func DefaultTicketDesign(info string, multiRoom bool) TicketDesign {
	info = strings.TrimSpace(info)
	d := TicketDesign{Height: "m", Items: []TicketItem{
		{Key: "img", On: false, Size: "m"},
		{Key: "name", On: true, Size: "m"},
		{Key: "date", On: info == "", Size: "m"},
		{Key: "text", On: info != "", Size: "m", Text: info},
		{Key: "org", On: true, Size: "m"},
		{Key: "seat", On: true, Size: "m", Stub: true},
		{Key: "table", On: true, Size: "m", Stub: true},
		{Key: "room", On: multiRoom, Size: "m", Stub: true},
		{Key: "price", On: false, Size: "m", Stub: true},
		{Key: "addons", On: false, Size: "m"},
		{Key: "qr", On: true, Size: "m", Stub: true},
	}}
	d.Normalize()
	return d
}

// ParseTicketDesign - zapisany projekt; pusty albo zepsuty = domyślny
func ParseTicketDesign(s, info string, multiRoom bool) (TicketDesign, bool) {
	if strings.TrimSpace(s) == "" {
		return DefaultTicketDesign(info, multiRoom), false
	}
	var d TicketDesign
	if err := json.Unmarshal([]byte(s), &d); err != nil {
		return DefaultTicketDesign(info, multiRoom), false
	}
	d.Normalize()
	return d, true
}

// --- dane biletów -------------------------------------------------------------

// TicketSeat - jedno miejsce
type TicketSeat struct {
	Number   int
	Room     string
	TableNo  int64  // 0 = krzesło bez stołu
	Table    string // nazwa stołu (furnitures.label), "" = bez nazwy
	Price    int64
	HasPrice bool
	// Token - podpisany kod QR miejsca (ticket_scan.go); pusto = podgląd
	// albo miejsce bez rezerwacji, wtedy stary kod "impreza|miejsce"
	Token string
	// Addons - odpowiedzi z dodatków zamówienia, które dotyczą tego
	// miejsca: pola "dla każdego miejsca" tylko jego powtórzenie
	Addons []TicketAddon
}

// TicketAddon - odpowiedź na pole dodatków (Name - nazwa pola w definicji)
type TicketAddon struct {
	Name, Label, Value string
}

// TicketJob - bilety jednego zamówienia
type TicketJob struct {
	Design   TicketDesign
	Lang     string // język imprezy
	Event    string // nazwa imprezy
	Date     string // sformatowana data imprezy (2.2.2026)
	DateLong string // data słownie (2 lutego 2026)
	Org      string
	Currency string
	// MediaDir - katalog organizacji z obrazkami (tło biletu)
	MediaDir string
	Seats    []TicketSeat
}

// label - napis przed numerem miejsca/stołu: własny albo domyślny
func (j *TicketJob) label(it TicketItem, def string) string {
	if it.Label != nil {
		return *it.Label
	}
	return T(j.Lang, def)
}

func withLabel(label, v string) string {
	if label == "" {
		return v
	}
	return label + " " + v
}

// itemText - napis elementu na bilecie miejsca s ("" = element pomijany)
func (j *TicketJob) itemText(it TicketItem, s TicketSeat) string {
	switch it.Key {
	case "name":
		if it.Text != "" {
			return it.Text
		}
		return j.Event
	case "date":
		date := j.Date
		if it.Mode == "long" && j.DateLong != "" {
			date = j.DateLong
		}
		if date != "" && it.Text != "" {
			return date + ", " + it.Text
		}
		return date + it.Text
	case "text":
		return it.Text
	case "org":
		if it.Text != "" {
			return it.Text
		}
		return j.Org
	case "seat":
		return withLabel(j.label(it, "pdf.seat_label"), strconv.Itoa(s.Number))
	case "table":
		if s.TableNo == 0 {
			return ""
		}
		if it.Mode == "number" || s.Table == "" {
			return withLabel(j.label(it, "pdf.table_label"), strconv.FormatInt(s.TableNo, 10))
		}
		return withLabel(j.label(it, "pdf.table_label"), s.Table)
	case "addons":
		var lines []string
		for _, a := range s.Addons {
			if len(it.Fields) > 0 && !slices.Contains(it.Fields, a.Name) {
				continue
			}
			if it.Mode == "value" || a.Label == "" {
				lines = append(lines, a.Value)
			} else {
				lines = append(lines, a.Label+": "+a.Value)
			}
		}
		return strings.Join(lines, "\n")
	case "room":
		return s.Room
	case "price":
		if !s.HasPrice {
			return ""
		}
		return FormatMoney(s.Price, j.Currency)
	case "qr":
		if s.Token != "" {
			return s.Token
		}
		return fmt.Sprintf("%s|%d", j.Event, s.Number)
	}
	return ""
}

// --- nazwy plików ---------------------------------------------------------------

var fileBad = regexp.MustCompile(`[<>:"/\\|?*\x00-\x1f\x7f]+`)
var fileSpace = regexp.MustCompile(`[\s_]+`)
var fileDash = regexp.MustCompile(`_*[-–—]+_*`)

// ticketFileName - bezpieczna nazwa pliku z napisu (bez końcówki),
// najwyżej max znaków; cut = trzeba było skrócić
func ticketFileName(s string, max int) (name string, cut bool) {
	s = fileBad.ReplaceAllString(s, "_")
	s = fileSpace.ReplaceAllString(strings.TrimSpace(s), "_")
	s = fileDash.ReplaceAllString(s, "-") // "Sala - parter" -> Sala-parter
	s = strings.Trim(s, "._-")
	if utf8.RuneCountInString(s) > max {
		s = string([]rune(s)[:max])
		// na granicy słowa, jeśli nie traci się przy tym za dużo
		if i := strings.LastIndex(s, "_"); i > len(s)/2 {
			s = s[:i]
		}
		s = strings.TrimRight(s, "._-")
		cut = true
	}
	return s, cut
}

// TicketFiles - nazwy plików: arkusz A4 i bilet każdego miejsca. Sala
// trafia do nazwy, gdy jest na bilecie. cut - początek nazwy skrócony.
func (j *TicketJob) TicketFiles() (sheet string, one []string, cut bool) {
	src := j.Design.File
	if n := j.Design.Item("name"); src == "" && n != nil && n.On && n.Text != "" {
		src = n.Text // własna nazwa imprezy na bilecie
	}
	if src == "" {
		src = j.Event
	}
	base, cut := ticketFileName(src, TicketFileMax)
	if base == "" {
		base = "bilet"
	}
	withRoom := j.Design.Item("room").On
	seen := map[string]int{}
	for _, s := range j.Seats {
		name := base
		if withRoom && s.Room != "" {
			if r, _ := ticketFileName(s.Room, 30); r != "" {
				name += "_" + r
			}
		}
		name += "_" + strconv.Itoa(s.Number)
		// to samo miejsce w dwóch salach bez nazwy sali w pliku
		if n := seen[name]; n > 0 {
			seen[name]++
			name += "_" + strconv.Itoa(n+1)
		} else {
			seen[name] = 1
		}
		one = append(one, name+".pdf")
	}
	return base + "_A4.pdf", one, cut
}

// --- czcionki i pomiar ------------------------------------------------------------

// ticketFonts - Regular i Bold są konieczne; Italic i BoldItalic, gdy ich
// nie ma w media/fonts, zastępuje krój prosty (kursywa wtedy nie działa)
var ticketFonts struct {
	once                         sync.Once
	regular, bold, ital, boldIta []byte
	err                          error
}

func loadTicketFonts() error {
	ticketFonts.once.Do(func() {
		read := func(name string) []byte {
			b, err := os.ReadFile(filepath.Join(FontsDir, name))
			if err != nil && ticketFonts.err == nil {
				ticketFonts.err = err
			}
			return b
		}
		ticketFonts.regular = read("NotoSans-Regular.ttf")
		ticketFonts.bold = read("NotoSans-Bold.ttf")
		if b, err := os.ReadFile(filepath.Join(FontsDir, "NotoSans-Italic.ttf")); err == nil {
			ticketFonts.ital = b
		} else {
			ticketFonts.ital = ticketFonts.regular
		}
		if b, err := os.ReadFile(filepath.Join(FontsDir, "NotoSans-BoldItalic.ttf")); err == nil {
			ticketFonts.boldIta = b
		} else {
			ticketFonts.boldIta = ticketFonts.bold
		}
	})
	return ticketFonts.err
}

// newTicketPDF - dokument PDF z czcionkami biletu
func newTicketPDF(page gopdf.Rect) (*gopdf.GoPdf, error) {
	if err := loadTicketFonts(); err != nil {
		return nil, fmt.Errorf("ticket fonts: %v", err)
	}
	pdf := &gopdf.GoPdf{}
	pdf.Start(gopdf.Config{PageSize: page, Unit: gopdf.UnitMM})
	for name, b := range map[string][]byte{
		"Noto": ticketFonts.regular, "Noto-Bold": ticketFonts.bold,
		"Noto-Italic": ticketFonts.ital, "Noto-BoldItalic": ticketFonts.boldIta,
	} {
		if err := pdf.AddTTFFontData(name, b); err != nil {
			return nil, err
		}
	}
	return pdf, nil
}

// tkStyle - krój napisu
type tkStyle struct{ Bold, Italic bool }

func ticketFont(st tkStyle) string {
	switch {
	case st.Bold && st.Italic:
		return "Noto-BoldItalic"
	case st.Bold:
		return "Noto-Bold"
	case st.Italic:
		return "Noto-Italic"
	}
	return "Noto"
}

// textWidth - szerokość napisu w mm
func textWidth(pdf *gopdf.GoPdf, s string, bold tkStyle, size float64) float64 {
	if err := pdf.SetFont(ticketFont(bold), "", size); err != nil {
		return 0
	}
	w, err := pdf.MeasureTextWidth(s)
	if err != nil {
		return 0
	}
	return w
}

// wrapText łamie napis na wiersze najwyżej maxW mm (po słowach, za długie
// słowo po znakach; "\n" zaczyna nowy wiersz)
func wrapText(pdf *gopdf.GoPdf, s string, bold tkStyle, size, maxW float64) []string {
	var out []string
	for _, para := range strings.Split(s, "\n") {
		line := ""
		for _, word := range strings.Fields(para) {
			try := word
			if line != "" {
				try = line + " " + word
			}
			if textWidth(pdf, try, bold, size) <= maxW {
				line = try
				continue
			}
			if line != "" {
				out = append(out, line)
				line = ""
			}
			// słowo dłuższe niż wiersz: po znakach
			for textWidth(pdf, word, bold, size) > maxW {
				rs := []rune(word)
				n := len(rs) - 1
				for n > 1 && textWidth(pdf, string(rs[:n]), bold, size) > maxW {
					n--
				}
				out = append(out, string(rs[:n]))
				word = string(rs[n:])
			}
			line = word
		}
		if line != "" || strings.TrimSpace(para) == "" && len(out) > 0 {
			out = append(out, line)
		}
	}
	// puste wiersze na końcu nic nie dają
	for len(out) > 0 && strings.TrimSpace(out[len(out)-1]) == "" {
		out = out[:len(out)-1]
	}
	return out
}

// --- układ ---------------------------------------------------------------------------

type tkLine struct {
	X, Base, W float64 // X - lewy brzeg, Base - linia bazowa (mm)
	Text       string
	Style      tkStyle
	Under      bool
	Size       float64 // pt
	Color      string
}

type tkBlock struct {
	Key        string
	X, Y, W, H float64 // obszar elementu (podświetlenie w edytorze)
	Lines      []tkLine
	QR         string // treść kodu QR (element qr)
	Align      string // wyrównanie elementu (TicketItem.Align)
	// Pic - obrazek (element img), Aspect - jego szerokość / wysokość
	Pic     []byte
	PicMime string
	Aspect  float64
}

// picture - obrazek bloku albo kod QR
func (b tkBlock) picture() bool { return b.QR != "" || b.Pic != nil }

type tkLayout struct {
	W, H   float64
	StubX  float64 // 0 = bez odcinka
	Accent string
	// BgColor - jednolite tło; BgImg - tło jako obrazek (gradient albo
	// zdjęcie, PNG/JPEG na całym bilecie)
	BgColor string
	BgImg   []byte
	BgMime  string
	Blocks  []tkBlock
	// Cut - elementy, które się nie zmieściły w całości
	Cut []string
}

// layoutTicket rozmieszcza elementy biletu miejsca s
func layoutTicket(pdf *gopdf.GoPdf, j *TicketJob, s TicketSeat) tkLayout {
	d := j.Design
	L := tkLayout{W: ticketW, H: ticketHeights[d.Height], Accent: d.Accent}
	switch d.Bg.Type {
	case "color":
		L.BgColor = d.Bg.C1
	case "grad", "img":
		var err error
		if L.BgImg, L.BgMime, err = ticketBgImage(d.Bg, j.MediaDir, L.W, L.H); err != nil {
			log.Printf("ticket background: %v", err)
		}
	}
	ink := d.Ink
	if ink == "" {
		ink = ticketInk
	}
	color := d.Accent
	if color == "" {
		color = ink
	}

	hasStub := false
	for _, it := range d.Items {
		if it.On && it.Stub && (it.Key == "qr" || it.Key == "img" && it.Img != "" || j.itemText(it, s) != "") {
			hasStub = true
		}
	}
	mainX0, mainX1 := ticketPadX, L.W-ticketPadX
	if d.Accent != "" {
		mainX0 += ticketBarW
	}
	if hasStub {
		L.StubX = L.W - ticketStubW
		mainX1 = L.StubX - ticketPadX
	}

	// kod QR w części głównej stoi z prawej przez całą wysokość
	qr := d.Item("qr")
	if qr.On && !qr.Stub {
		size := math.Min(ticketQRSize[qr.Size], L.H-2*ticketPadY)
		b := tkBlock{Key: "qr", X: mainX1 - size, Y: (L.H - size) / 2, W: size, H: size, QR: j.itemText(*qr, s)}
		if qr.Align == "l" { // z lewej, napisy za nim
			b.X = mainX0
			mainX0 += size + 4
		} else {
			mainX1 -= size + 4
		}
		L.Blocks = append(L.Blocks, b)
	}

	ticketGap := ticketGaps["m"]
	if g, ok := ticketGaps[d.Gap]; ok {
		ticketGap = g
	}
	cut := map[string]bool{}
	area := func(stub bool, x0, x1 float64) {
		maxW := x1 - x0
		// alignX - lewy brzeg rzeczy szerokiej na w przy wyrównaniu al
		alignX := func(al string, w float64) float64 {
			if al == "" && stub {
				al = "c"
			}
			switch al {
			case "c":
				return x0 + (maxW-w)/2
			case "r":
				return x1 - w
			}
			return x0
		}
		avail := L.H - 2*ticketPadY
		var blocks []tkBlock
		for _, it := range d.Items {
			if !it.On || it.Stub != stub || (it.Key == "qr" && !stub) {
				continue
			}
			if it.Key == "qr" {
				size := math.Min(ticketQRSize[it.Size], math.Min(maxW, avail))
				blocks = append(blocks, tkBlock{Key: "qr", W: size, H: size, QR: j.itemText(it, s), Align: it.Align})
				continue
			}
			if it.Key == "img" {
				if it.Img == "" || j.MediaDir == "" {
					continue
				}
				pic, mime, aspect, err := ticketPicture(filepath.Join(j.MediaDir, filepath.FromSlash(it.Img)))
				if err != nil {
					log.Printf("ticket image %s: %v", it.Img, err)
					continue
				}
				h := math.Min(ticketImgH[it.Size], avail)
				w := h * aspect
				if w > maxW {
					w, h = maxW, maxW/aspect
				}
				blocks = append(blocks, tkBlock{Key: "img", W: w, H: h, Pic: pic, PicMime: mime, Aspect: aspect, Align: it.Align})
				continue
			}
			text := j.itemText(it, s)
			if strings.TrimSpace(text) == "" {
				continue
			}
			size := ticketBase[it.Key] * ticketScale[it.Size]
			bold := tkStyle{Bold: it.Bold != nil && *it.Bold, Italic: it.Italic}
			// numer miejsca i stół w jednym wierszu: za szerokie się zmniejszają
			if it.Key == "seat" || it.Key == "table" {
				if w := textWidth(pdf, text, bold, size); w > maxW {
					size = math.Max(size*0.6, size*maxW/w*0.98)
				}
			}
			c := ink
			if it.Key == "name" || it.Key == "seat" {
				c = color
			}
			if it.Color != "" {
				c = it.Color
			}
			b := tkBlock{Key: it.Key, Align: it.Align}
			for _, ln := range wrapText(pdf, text, bold, size, maxW) {
				b.Lines = append(b.Lines, tkLine{Text: ln, Style: bold, Under: it.Under, Size: size, Color: c, W: textWidth(pdf, ln, bold, size)})
			}
			b.H = float64(len(b.Lines)) * size * ptMM * lineH
			blocks = append(blocks, b)
		}
		if len(blocks) == 0 {
			return
		}

		total := ticketGap * float64(len(blocks)-1)
		for _, b := range blocks {
			total += b.H
		}
		// kod QR (do 12 mm) i obrazek (do 6 mm) zmniejszają się, zanim
		// cokolwiek zostanie ucięte
		for i := range blocks {
			over := total - avail
			if over <= 0 || !blocks[i].picture() {
				continue
			}
			min := 12.0
			if blocks[i].Pic != nil {
				min = 6
			}
			size := math.Max(min, blocks[i].H-over)
			if size < blocks[i].H {
				total -= blocks[i].H - size
				blocks[i].H = size
				blocks[i].W = size
				if blocks[i].Pic != nil {
					blocks[i].W = size * blocks[i].Aspect
				}
			}
		}
		y := ticketPadY
		if total < avail {
			y += (avail - total) / 2
		}
		bottom := L.H - ticketPadY + 0.01
		for _, b := range blocks {
			if b.picture() {
				if y+b.H > bottom {
					cut[b.Key] = true
					continue
				}
				b.X, b.Y = alignX(b.Align, b.W), y
				L.Blocks = append(L.Blocks, b)
				y += b.H + ticketGap
				continue
			}
			lh := b.Lines[0].Size * ptMM * lineH
			b.Y, b.X, b.W = y, x0, maxW
			var kept []tkLine
			for _, ln := range b.Lines {
				if y+lh > bottom {
					cut[b.Key] = true
					break
				}
				ln.Base = y + ln.Size*ptMM*baseLine
				kept = append(kept, ln)
				y += lh
			}
			if cut[b.Key] && len(kept) > 0 {
				// ostatni zmieszczony wiersz kończy się wielokropkiem
				last := &kept[len(kept)-1]
				rs := []rune(strings.TrimRight(last.Text, " "))
				for len(rs) > 0 && textWidth(pdf, string(rs)+"…", last.Style, last.Size) > maxW {
					rs = rs[:len(rs)-1]
				}
				last.Text = string(rs) + "…"
				last.W = textWidth(pdf, last.Text, last.Style, last.Size)
			}
			if len(kept) == 0 {
				continue
			}
			for i := range kept {
				kept[i].X = alignX(b.Align, kept[i].W)
			}
			b.Lines = kept
			b.H = y - b.Y
			L.Blocks = append(L.Blocks, b)
			y += ticketGap
		}
	}
	area(false, mainX0, mainX1)
	if hasStub {
		area(true, L.StubX+4, L.W-4)
	}
	for _, k := range ticketKeys {
		if cut[k] {
			L.Cut = append(L.Cut, k)
		}
	}
	return L
}

// --- PDF --------------------------------------------------------------------------------

// underline - górna krawędź i grubość podkreślenia wiersza (mm)
func underline(ln tkLine) (y, h float64) {
	mm := ln.Size * ptMM
	return ln.Base + mm*0.1, math.Max(0.15, mm*0.055)
}

func rgbOf(hex string) (uint8, uint8, uint8) {
	if !hexColor.MatchString(hex) {
		hex = ticketInk
	}
	v, _ := strconv.ParseUint(hex[1:], 16, 32)
	return uint8(v >> 16), uint8(v >> 8), uint8(v)
}

// qrAlnum - tekst do trybu alfanumerycznego kodu QR (podpisany kod biletu)
var qrAlnum = regexp.MustCompile(`^[0-9A-Z $%*+\-./:]+$`)

func qrPNG(text string) ([]byte, error) {
	// kod biletu: mały tryb alfanumeryczny i średnia korekcja błędów (zgięty
	// wydruk, porysowany ekran); inny tekst jak dawniej
	opts := []qrcode.EncodeOption{qrcode.WithEncodingMode(qrcode.EncModeByte), qrcode.WithErrorCorrectionLevel(qrcode.ErrorCorrectionLow)}
	if qrAlnum.MatchString(text) {
		opts = []qrcode.EncodeOption{qrcode.WithEncodingMode(qrcode.EncModeAlphanumeric), qrcode.WithErrorCorrectionLevel(qrcode.ErrorCorrectionMedium)}
	}
	qr, err := qrcode.NewWith(text, opts...)
	if err != nil {
		return nil, err
	}
	var png bytes.Buffer
	if err := qr.Save(standard.NewWithWriter(bufCloser{&png}, standard.WithBorderWidth(1))); err != nil {
		return nil, err
	}
	return png.Bytes(), nil
}

// bufCloser - bytes.Buffer jako io.WriteCloser dla zapisu kodu QR
type bufCloser struct{ *bytes.Buffer }

func (bufCloser) Close() error { return nil }

// drawTicketPDF rysuje bilet L w punkcie ox, oy strony
func drawTicketPDF(pdf *gopdf.GoPdf, L tkLayout, ox, oy float64) error {
	if L.BgColor != "" {
		pdf.SetFillColor(rgbOf(L.BgColor))
		pdf.RectFromUpperLeftWithStyle(ox, oy, L.W, L.H, "F")
	}
	if len(L.BgImg) > 0 {
		img, err := gopdf.ImageHolderByBytes(L.BgImg)
		if err != nil {
			return err
		}
		if err := pdf.ImageByHolder(img, ox, oy, &gopdf.Rect{W: L.W, H: L.H}); err != nil {
			return err
		}
	}
	if L.Accent != "" {
		pdf.SetFillColor(rgbOf(L.Accent))
		pdf.RectFromUpperLeftWithStyle(ox, oy, ticketBarW, L.H, "F")
	}
	// ramka do wycięcia i linia odcinka
	pdf.SetLineWidth(0.2)
	pdf.SetStrokeColor(150, 150, 150)
	pdf.SetLineType("solid")
	pdf.RectFromUpperLeft(ox, oy, L.W, L.H)
	if L.StubX > 0 {
		pdf.SetCustomLineType([]float64{1.2, 1.2}, 0)
		pdf.Line(ox+L.StubX, oy+3, ox+L.StubX, oy+L.H-3)
		pdf.SetLineType("solid")
	}

	for _, b := range L.Blocks {
		if b.Pic != nil {
			img, err := gopdf.ImageHolderByBytes(b.Pic)
			if err != nil {
				return err
			}
			if err := pdf.ImageByHolder(img, ox+b.X, oy+b.Y, &gopdf.Rect{W: b.W, H: b.H}); err != nil {
				return err
			}
			continue
		}
		if b.QR != "" {
			png, err := qrPNG(b.QR)
			if err != nil {
				return err
			}
			img, err := gopdf.ImageHolderByBytes(png)
			if err != nil {
				return err
			}
			if err := pdf.ImageByHolder(img, ox+b.X, oy+b.Y, &gopdf.Rect{W: b.W, H: b.H}); err != nil {
				return err
			}
			continue
		}
		for _, ln := range b.Lines {
			if err := pdf.SetFont(ticketFont(ln.Style), "", ln.Size); err != nil {
				return err
			}
			pdf.SetTextColor(rgbOf(ln.Color))
			pdf.SetXY(ox+ln.X, oy+ln.Base-ln.Size*ptMM*fontAsc)
			if err := pdf.Cell(nil, ln.Text); err != nil {
				return err
			}
			if ln.Under {
				y, h := underline(ln)
				pdf.SetFillColor(rgbOf(ln.Color))
				pdf.RectFromUpperLeftWithStyle(ox+ln.X, oy+y, ln.W, h, "F")
			}
		}
	}
	pdf.SetTextColor(0, 0, 0)
	return nil
}

// writeTicketSheet - wszystkie bilety na arkuszach A4, wyśrodkowane
func writeTicketSheet(file string, j *TicketJob) error {
	pdf, err := newTicketPDF(gopdf.Rect{W: A4W, H: A4H})
	if err != nil {
		return err
	}
	h := ticketHeights[j.Design.Height]
	per := j.Design.PerPage()
	top := (A4H - float64(per)*h) / 2
	for i, s := range j.Seats {
		if i%per == 0 {
			pdf.AddPage()
		}
		L := layoutTicket(pdf, j, s)
		if err := drawTicketPDF(pdf, L, (A4W-ticketW)/2, top+float64(i%per)*h); err != nil {
			return fmt.Errorf("seat %d: %v", s.Number, err)
		}
	}
	return pdf.WritePdf(file)
}

// writeTicketOne - jeden bilet na stronie jego wielkości
func writeTicketOne(file string, j *TicketJob, s TicketSeat) error {
	pdf, err := newTicketPDF(gopdf.Rect{W: ticketW, H: ticketHeights[j.Design.Height]})
	if err != nil {
		return err
	}
	pdf.AddPage()
	if err := drawTicketPDF(pdf, layoutTicket(pdf, j, s), 0, 0); err != nil {
		return err
	}
	return pdf.WritePdf(file)
}

// GenerateTickets zapisuje bilety w katalogu dir: arkusz A4 ze wszystkimi
// i osobny plik każdego miejsca; zwraca ścieżki plików.
func GenerateTickets(dir string, j *TicketJob) ([]string, error) {
	if len(j.Seats) == 0 {
		return nil, fmt.Errorf("no seats")
	}
	j.Design.Normalize()
	sheet, one, _ := j.TicketFiles()
	files := []string{filepath.Join(dir, sheet)}
	if err := writeTicketSheet(files[0], j); err != nil {
		return nil, err
	}
	for i, s := range j.Seats {
		f := filepath.Join(dir, one[i])
		if err := writeTicketOne(f, j, s); err != nil {
			return files, fmt.Errorf("seat %d: %v", s.Number, err)
		}
		files = append(files, f)
	}
	return files, nil
}

// --- podgląd SVG ----------------------------------------------------------------------------

func svgNum(f float64) string {
	return strconv.FormatFloat(math.Round(f*100)/100, 'f', -1, 64)
}

// ticketSVG - podgląd biletu (jednostki: mm). Napisy mają textLength
// z pomiaru gopdf, więc zajmują w przeglądarce tyle co w PDF; czcionka
// "TicketNoto" (scss) to te same pliki z media/fonts.
func ticketSVG(L tkLayout) (string, error) {
	var b strings.Builder
	fmt.Fprintf(&b, `<svg class="tk-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %s %s" role="img">`, svgNum(L.W), svgNum(L.H))
	fmt.Fprintf(&b, `<rect class="tk-paper" x="0" y="0" width="%s" height="%s" fill="#fff" stroke="#969696" stroke-width="0.2"/>`, svgNum(L.W), svgNum(L.H))
	if L.BgColor != "" {
		fmt.Fprintf(&b, `<rect x="0" y="0" width="%s" height="%s" fill="%s"/>`, svgNum(L.W), svgNum(L.H), L.BgColor)
	}
	if len(L.BgImg) > 0 {
		fmt.Fprintf(&b, `<image x="0" y="0" width="%s" height="%s" preserveAspectRatio="none" href="data:%s;base64,%s"/>`,
			svgNum(L.W), svgNum(L.H), L.BgMime, base64.StdEncoding.EncodeToString(L.BgImg))
	}
	if L.Accent != "" {
		fmt.Fprintf(&b, `<rect x="0" y="0" width="%s" height="%s" fill="%s"/>`, svgNum(ticketBarW), svgNum(L.H), L.Accent)
	}
	if L.StubX > 0 {
		fmt.Fprintf(&b, `<line x1="%s" y1="3" x2="%s" y2="%s" stroke="#969696" stroke-width="0.2" stroke-dasharray="1.2 1.2"/>`, svgNum(L.StubX), svgNum(L.StubX), svgNum(L.H-3))
	}
	for _, bl := range L.Blocks {
		fmt.Fprintf(&b, `<g data-k="%s"><rect class="tk-hit" x="%s" y="%s" width="%s" height="%s" rx="0.8"/>`,
			bl.Key, svgNum(bl.X-1), svgNum(bl.Y-0.6), svgNum(bl.W+2), svgNum(bl.H+1.2))
		if bl.Pic != nil {
			fmt.Fprintf(&b, `<image x="%s" y="%s" width="%s" height="%s" preserveAspectRatio="none" href="data:%s;base64,%s"/>`,
				svgNum(bl.X), svgNum(bl.Y), svgNum(bl.W), svgNum(bl.H), bl.PicMime, base64.StdEncoding.EncodeToString(bl.Pic))
		}
		if bl.QR != "" {
			png, err := qrPNG(bl.QR)
			if err != nil {
				return "", err
			}
			fmt.Fprintf(&b, `<image x="%s" y="%s" width="%s" height="%s" href="data:image/png;base64,%s" style="image-rendering:pixelated"/>`,
				svgNum(bl.X), svgNum(bl.Y), svgNum(bl.W), svgNum(bl.H), base64.StdEncoding.EncodeToString(png))
		}
		for _, ln := range bl.Lines {
			weight, style := "400", "normal"
			if ln.Style.Bold {
				weight = "700"
			}
			if ln.Style.Italic {
				style = "italic"
			}
			fmt.Fprintf(&b, `<text x="%s" y="%s" font-family="TicketNoto, 'Noto Sans', sans-serif" font-weight="%s" font-style="%s" font-size="%s" fill="%s" textLength="%s" lengthAdjust="spacingAndGlyphs" xml:space="preserve">%s</text>`,
				svgNum(ln.X), svgNum(ln.Base), weight, style, svgNum(ln.Size*ptMM), ln.Color, svgNum(ln.W), html.EscapeString(ln.Text))
			if ln.Under {
				y, h := underline(ln)
				fmt.Fprintf(&b, `<rect x="%s" y="%s" width="%s" height="%s" fill="%s"/>`, svgNum(ln.X), svgNum(y), svgNum(ln.W), svgNum(h), ln.Color)
			}
		}
		b.WriteString(`</g>`)
	}
	b.WriteString(`</svg>`)
	return b.String(), nil
}

// TicketPreview - podgląd pierwszego miejsca zadania: SVG i elementy,
// które się nie zmieściły
func TicketPreview(j *TicketJob) (svg string, cut []string, err error) {
	j.Design.Normalize()
	pdf, err := newTicketPDF(gopdf.Rect{W: A4W, H: A4H})
	if err != nil {
		return "", nil, err
	}
	s := TicketSeat{Number: 1}
	if len(j.Seats) > 0 {
		s = j.Seats[0]
	}
	L := layoutTicket(pdf, j, s)
	svg, err = ticketSVG(L)
	return svg, L.Cut, err
}
