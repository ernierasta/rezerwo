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
	"math"
	"os"
	"path/filepath"
	"regexp"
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
	ticketGap    = 1.4  // odstęp między elementami

	ptMM     = 25.4 / 72 // punkt typograficzny w mm
	fontAsc  = 1.069     // NotoSans: typoAscender / unitsPerEm
	lineH    = 1.25      // wysokość wiersza względem czcionki
	baseLine = 0.98      // linia bazowa od góry wiersza względem czcionki

	// TicketFileMax - najdłuższa nazwa pliku biletu (w znakach), bez końcówki
	TicketFileMax = 60

	TicketTmpPrefix = "rezerwo-bilety-"
)

// ticketKeys - wszystkie elementy biletu; kolejność = domyślna kolejność
var ticketKeys = []string{"name", "date", "text", "org", "seat", "table", "room", "price", "qr"}

// ticketHeights - wysokość biletu: 6, 5 albo 4 bilety na stronie A4
var ticketHeights = map[string]float64{"s": 45, "m": 55, "l": 68}

// ticketScale - wielkość napisu względem ticketBase
var ticketScale = map[string]float64{"s": 0.8, "m": 1, "l": 1.25, "xl": 1.6}

// ticketBase - czcionka elementu (pt) przy wielkości "m"
var ticketBase = map[string]float64{"name": 15, "date": 11, "text": 9.5, "org": 8.5, "seat": 22, "table": 12, "room": 9.5, "price": 11}

// ticketBold - elementy pisane pogrubioną czcionką
var ticketBold = map[string]bool{"name": true, "seat": true, "table": true}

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
	// Mode - table: "name" (nazwa stołu, bez niej numer) albo "number"
	Mode string `json:"mode,omitempty"`
}

// TicketDesign - projekt biletu imprezy (events.ticket)
type TicketDesign struct {
	Height string       `json:"h"`
	Accent string       `json:"accent"`
	File   string       `json:"file"` // początek nazwy plików; "" = nazwa imprezy
	Items  []TicketItem `json:"items"`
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
		if it.Key != "table" || it.Mode != "number" {
			it.Mode = ""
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
			items = append(items, TicketItem{Key: k, Size: "m"})
		}
	}
	d.Items = items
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
		{Key: "name", On: true, Size: "m"},
		{Key: "date", On: info == "", Size: "m"},
		{Key: "text", On: info != "", Size: "m", Text: info},
		{Key: "org", On: true, Size: "m"},
		{Key: "seat", On: true, Size: "m", Stub: true},
		{Key: "table", On: true, Size: "m", Stub: true},
		{Key: "room", On: multiRoom, Size: "m", Stub: true},
		{Key: "price", On: false, Size: "m", Stub: true},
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
}

// TicketJob - bilety jednego zamówienia
type TicketJob struct {
	Design   TicketDesign
	Lang     string // język imprezy
	Event    string // nazwa imprezy
	Date     string // sformatowana data imprezy
	Org      string
	Currency string
	Seats    []TicketSeat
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
		if j.Date != "" && it.Text != "" {
			return j.Date + ", " + it.Text
		}
		return j.Date + it.Text
	case "text":
		return it.Text
	case "org":
		if it.Text != "" {
			return it.Text
		}
		return j.Org
	case "seat":
		return T(j.Lang, "pdf.seat", s.Number)
	case "table":
		if s.TableNo == 0 {
			return ""
		}
		if it.Mode == "number" || s.Table == "" {
			return T(j.Lang, "pdf.table", strconv.FormatInt(s.TableNo, 10))
		}
		return T(j.Lang, "pdf.table", s.Table)
	case "room":
		return s.Room
	case "price":
		if !s.HasPrice {
			return ""
		}
		return FormatMoney(s.Price, j.Currency)
	case "qr":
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

var ticketFonts struct {
	once          sync.Once
	regular, bold []byte
	err           error
}

func loadTicketFonts() ([]byte, []byte, error) {
	ticketFonts.once.Do(func() {
		ticketFonts.regular, ticketFonts.err = os.ReadFile(filepath.Join(FontsDir, "NotoSans-Regular.ttf"))
		if ticketFonts.err == nil {
			ticketFonts.bold, ticketFonts.err = os.ReadFile(filepath.Join(FontsDir, "NotoSans-Bold.ttf"))
		}
	})
	return ticketFonts.regular, ticketFonts.bold, ticketFonts.err
}

// newTicketPDF - dokument PDF z czcionkami biletu
func newTicketPDF(page gopdf.Rect) (*gopdf.GoPdf, error) {
	reg, bold, err := loadTicketFonts()
	if err != nil {
		return nil, fmt.Errorf("ticket fonts: %v", err)
	}
	pdf := &gopdf.GoPdf{}
	pdf.Start(gopdf.Config{PageSize: page, Unit: gopdf.UnitMM})
	if err := pdf.AddTTFFontData("Noto", reg); err != nil {
		return nil, err
	}
	if err := pdf.AddTTFFontData("Noto-Bold", bold); err != nil {
		return nil, err
	}
	return pdf, nil
}

func ticketFont(bold bool) string {
	if bold {
		return "Noto-Bold"
	}
	return "Noto"
}

// textWidth - szerokość napisu w mm
func textWidth(pdf *gopdf.GoPdf, s string, bold bool, size float64) float64 {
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
func wrapText(pdf *gopdf.GoPdf, s string, bold bool, size, maxW float64) []string {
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
	Bold       bool
	Size       float64 // pt
	Color      string
}

type tkBlock struct {
	Key        string
	X, Y, W, H float64 // obszar elementu (podświetlenie w edytorze)
	Lines      []tkLine
	QR         string // treść kodu QR (element qr)
}

type tkLayout struct {
	W, H   float64
	StubX  float64 // 0 = bez odcinka
	Accent string
	Blocks []tkBlock
	// Cut - elementy, które się nie zmieściły w całości
	Cut []string
}

// layoutTicket rozmieszcza elementy biletu miejsca s
func layoutTicket(pdf *gopdf.GoPdf, j *TicketJob, s TicketSeat) tkLayout {
	d := j.Design
	L := tkLayout{W: ticketW, H: ticketHeights[d.Height], Accent: d.Accent}
	color := d.Accent
	if color == "" {
		color = ticketInk
	}

	hasStub := false
	for _, it := range d.Items {
		if it.On && it.Stub && (it.Key == "qr" || j.itemText(it, s) != "") {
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
		L.Blocks = append(L.Blocks, tkBlock{Key: "qr", X: mainX1 - size, Y: (L.H - size) / 2, W: size, H: size, QR: j.itemText(*qr, s)})
		mainX1 -= size + 4
	}

	cut := map[string]bool{}
	area := func(stub bool, x0, x1 float64) {
		center := stub
		maxW := x1 - x0
		avail := L.H - 2*ticketPadY
		var blocks []tkBlock
		for _, it := range d.Items {
			if !it.On || it.Stub != stub || (it.Key == "qr" && !stub) {
				continue
			}
			if it.Key == "qr" {
				size := math.Min(ticketQRSize[it.Size], math.Min(maxW, avail))
				blocks = append(blocks, tkBlock{Key: "qr", W: size, H: size, QR: j.itemText(it, s)})
				continue
			}
			text := j.itemText(it, s)
			if strings.TrimSpace(text) == "" {
				continue
			}
			size := ticketBase[it.Key] * ticketScale[it.Size]
			bold := ticketBold[it.Key]
			// numer miejsca i stół w jednym wierszu: za szerokie się zmniejszają
			if it.Key == "seat" || it.Key == "table" {
				if w := textWidth(pdf, text, bold, size); w > maxW {
					size = math.Max(size*0.6, size*maxW/w*0.98)
				}
			}
			c := ticketInk
			if it.Key == "name" || it.Key == "seat" {
				c = color
			}
			b := tkBlock{Key: it.Key}
			for _, ln := range wrapText(pdf, text, bold, size, maxW) {
				b.Lines = append(b.Lines, tkLine{Text: ln, Bold: bold, Size: size, Color: c, W: textWidth(pdf, ln, bold, size)})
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
		// kod QR zmniejsza się (do 12 mm), zanim cokolwiek zostanie ucięte
		for i := range blocks {
			if over := total - avail; over > 0 && blocks[i].QR != "" {
				size := math.Max(12, blocks[i].H-over)
				if size < blocks[i].H {
					total -= blocks[i].H - size
					blocks[i].W, blocks[i].H = size, size
				}
			}
		}
		y := ticketPadY
		if total < avail {
			y += (avail - total) / 2
		}
		bottom := L.H - ticketPadY + 0.01
		for _, b := range blocks {
			if b.QR != "" {
				if y+b.H > bottom {
					cut[b.Key] = true
					continue
				}
				b.X, b.Y = x0, y
				if center {
					b.X = x0 + (maxW-b.W)/2
				}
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
				for len(rs) > 0 && textWidth(pdf, string(rs)+"…", last.Bold, last.Size) > maxW {
					rs = rs[:len(rs)-1]
				}
				last.Text = string(rs) + "…"
				last.W = textWidth(pdf, last.Text, last.Bold, last.Size)
			}
			if len(kept) == 0 {
				continue
			}
			for i := range kept {
				kept[i].X = x0
				if center {
					kept[i].X = x0 + (maxW-kept[i].W)/2
				}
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

func rgbOf(hex string) (uint8, uint8, uint8) {
	if !hexColor.MatchString(hex) {
		hex = ticketInk
	}
	v, _ := strconv.ParseUint(hex[1:], 16, 32)
	return uint8(v >> 16), uint8(v >> 8), uint8(v)
}

func qrPNG(text string) ([]byte, error) {
	qr, err := qrcode.NewWith(text,
		qrcode.WithEncodingMode(qrcode.EncModeByte), qrcode.WithErrorCorrectionLevel(qrcode.ErrorCorrectionLow))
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
			if err := pdf.SetFont(ticketFont(ln.Bold), "", ln.Size); err != nil {
				return err
			}
			pdf.SetTextColor(rgbOf(ln.Color))
			pdf.SetXY(ox+ln.X, oy+ln.Base-ln.Size*ptMM*fontAsc)
			if err := pdf.Cell(nil, ln.Text); err != nil {
				return err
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
	if L.Accent != "" {
		fmt.Fprintf(&b, `<rect x="0" y="0" width="%s" height="%s" fill="%s"/>`, svgNum(ticketBarW), svgNum(L.H), L.Accent)
	}
	if L.StubX > 0 {
		fmt.Fprintf(&b, `<line x1="%s" y1="3" x2="%s" y2="%s" stroke="#969696" stroke-width="0.2" stroke-dasharray="1.2 1.2"/>`, svgNum(L.StubX), svgNum(L.StubX), svgNum(L.H-3))
	}
	for _, bl := range L.Blocks {
		fmt.Fprintf(&b, `<g data-k="%s"><rect class="tk-hit" x="%s" y="%s" width="%s" height="%s" rx="0.8"/>`,
			bl.Key, svgNum(bl.X-1), svgNum(bl.Y-0.6), svgNum(bl.W+2), svgNum(bl.H+1.2))
		if bl.QR != "" {
			png, err := qrPNG(bl.QR)
			if err != nil {
				return "", err
			}
			fmt.Fprintf(&b, `<image x="%s" y="%s" width="%s" height="%s" href="data:image/png;base64,%s" style="image-rendering:pixelated"/>`,
				svgNum(bl.X), svgNum(bl.Y), svgNum(bl.W), svgNum(bl.H), base64.StdEncoding.EncodeToString(png))
		}
		for _, ln := range bl.Lines {
			weight := "400"
			if ln.Bold {
				weight = "700"
			}
			fmt.Fprintf(&b, `<text x="%s" y="%s" font-family="TicketNoto, 'Noto Sans', sans-serif" font-weight="%s" font-size="%s" fill="%s" textLength="%s" lengthAdjust="spacingAndGlyphs" xml:space="preserve">%s</text>`,
				svgNum(ln.X), svgNum(ln.Base), weight, svgNum(ln.Size*ptMM), ln.Color, svgNum(ln.W), html.EscapeString(ln.Text))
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
