package main

// linkqr.go: kody QR z adresami stron dla gości (do druku na plakaty) i stały
// link do rezerwacji. Kod mają: strona z linkami (linkpages.go), impreza
// i formularz; sekcję w panelu rysuje szablon "linkqr" (tmpl/n_base.html).

import (
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"

	"github.com/gorilla/mux"
	"github.com/gorilla/sessions"
	"github.com/yeqown/go-qrcode/v2"
	"github.com/yeqown/go-qrcode/writer/standard"
)

// QR: wielkość modułu w pikselach - przy ~30 modułach daje obrazek ~800 px,
// wystarczający do druku na plakacie A3.
const LINKQRMODULE = 24

// LINKQRQUIET - cisza wokół kodu w modułach (norma wymaga 4).
const LINKQRQUIET = 4

// nLinkQR - dane szablonu "linkqr".
type nLinkQR struct {
	API     string // adres kodu bez rozszerzenia, np. /api/events/3/qr
	FullURL string // to koduje QR
	Hint    string
	URLHint string
}

// eventPublicURL - stały adres rezerwacji organizacji, ten dla gości: pokazuje
// imprezę, która jest w sprzedaży (EventGetCurrent), więc działa też dla
// następnych edycji. Adres z ?event-id=... to tylko podgląd w panelu.
func eventPublicURL(user User) string { return "/res/" + user.URL }

// formPublicURL - adres formularza dla gości.
func formPublicURL(user User, templ FormTemplate) string {
	return fmt.Sprintf("/form/%s/%s", user.URL, templ.URL)
}

// eventLinkNote - uwaga pod stałym linkiem, gdy goście nie zobaczą pod nim
// teraz tej imprezy; "" = zobaczą.
func eventLinkNote(db *DB, user User, event Event, lang string) string {
	cur, err := EventGetCurrent(db, user.ID)
	switch {
	case err != nil:
		return T(lang, "event.link_none")
	case cur.ID != event.ID:
		return T(lang, "event.link_other", cur.Name)
	}
	return ""
}

// EventQRAPI - GET /api/events/{id}/qr.png|qr.svg[?download=1]: stały link
// do rezerwacji organizacji.
func EventQRAPI(db *DB, cs *sessions.CookieStore) func(w http.ResponseWriter, r *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		user, _, ok := adminEvent(w, r, db, cs)
		if !ok {
			return
		}
		serveLinkQR(w, r, eventPublicURL(user), user.URL)
	}
}

// FormQRAPI - GET /api/forms/{id}/qr.png|qr.svg[?download=1]: adres formularza.
func FormQRAPI(db *DB, cs *sessions.CookieStore) func(w http.ResponseWriter, r *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		user, templ, ok := adminFormTemplate(w, r, db, cs, false)
		if !ok {
			return
		}
		serveLinkQR(w, r, formPublicURL(user, templ), user.URL+"-"+templ.URL)
	}
}

// serveLinkQR wysyła kod QR z pełnym adresem path (adres serwera z żądania,
// jak linki w mailach); rozszerzenie z trasy. PNG ma białe tło, SVG jest
// przezroczysty (na kolorowe plakaty, skaluje się bez utraty ostrości).
func serveLinkQR(w http.ResponseWriter, r *http.Request, path, name string) {
	ext := mux.Vars(r)["ext"]
	if ext != "svg" {
		ext = "png"
	}
	qrc, err := qrcode.NewWith(requestBase(r)+path, qrcode.WithErrorCorrectionLevel(qrcode.ErrorCorrectionQuart))
	if err != nil {
		log.Printf("serveLinkQR: %v", err)
		http.Error(w, "qr error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	if r.URL.Query().Get("download") != "" {
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="qr-%s.%s"`, name, ext))
	}
	var wr qrcode.Writer
	if ext == "svg" {
		w.Header().Set("Content-Type", "image/svg+xml")
		wr = qrSVGWriter{w}
	} else {
		w.Header().Set("Content-Type", "image/png")
		wr = standard.NewWithWriter(nopCloser{w},
			standard.WithBuiltinImageEncoder(standard.PNG_FORMAT),
			standard.WithFgColorRGBHex("#000000"), // domyślny szary słabo wychodzi w druku
			standard.WithQRWidth(LINKQRMODULE), standard.WithBorderWidth(LINKQRMODULE*LINKQRQUIET))
	}
	if err := qrc.Save(wr); err != nil {
		log.Printf("serveLinkQR: save: %v", err)
	}
}

// qrSVGWriter rysuje kod QR jako SVG: czarne moduły na przezroczystym tle,
// jeden moduł = 1 jednostka, sąsiednie moduły w rzędzie sklejone w jeden
// prostokąt (mniejszy plik, bez szczelin przy skalowaniu).
type qrSVGWriter struct{ w io.Writer }

func (q qrSVGWriter) Write(mat qrcode.Matrix) error {
	bm := mat.Bitmap()
	size := len(bm) + 2*LINKQRQUIET
	var d strings.Builder
	for y, row := range bm {
		for x := 0; x < len(row); {
			if !row[x] {
				x++
				continue
			}
			start := x
			for x < len(row) && row[x] {
				x++
			}
			fmt.Fprintf(&d, "M%d %dh%dv1h-%dz", start+LINKQRQUIET, y+LINKQRQUIET, x-start, x-start)
		}
	}
	_, err := fmt.Fprintf(q.w, `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d" width="%d" height="%d" shape-rendering="crispEdges"><path fill="#000" d="%s"/></svg>
`, size, size, size*LINKQRMODULE/2, size*LINKQRMODULE/2, d.String())
	return err
}

func (qrSVGWriter) Close() error { return nil }

type nopCloser struct{ io.Writer }

func (nopCloser) Close() error { return nil }
