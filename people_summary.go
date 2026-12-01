package main

// people_summary.go: element formularza "Podsumowanie braków" (typ
// peoplesum, dodaje się go w designerze pól jak nagłówek czy akapit).
//
// Pokazuje w jednym miejscu, gdzie jeszcze brakuje ludzi: obejmuje pola
// z listą zapisanych (people_list.go) i celem (panel_goal) - przy polu
// wyboru każdą opcję (funkcję), przy polu liczbowym całe pole. Ustawienia
// elementu w definicji:
//
//	label        tytuł (jak etykieta nagłówka)
//	sum_fields   nazwy pól, które obejmuje; brak/pusta lista = wszystkie
//	sum_scope    "section" - tylko pola części formularza (od nagłówka do
//	             nagłówka), w której stoi element; brak = cały formularz
//	sum_detail   "auto" (domyślnie) / "full" / "mid" / "short"
//	sum_limit    przy "auto": do tylu braków szczegółowo (domyślnie
//	             SUMLIMIT), do 3× tyle wierszami, powyżej skrótowo
//	sum_hide_done true - bez wiersza z obsadzonymi funkcjami
//	sum_done_label własny tekst tego wiersza zamiast "obsadzone" (przed
//	             dwukropkiem i nazwami albo liczbą funkcji)
//	sum_all_label własny tekst "wszystko obsadzone" (w nagłówku i po
//	             dwukropku przy części bez braków)
//	sum_fold     true - zwinięte do jednego wiersza "obsadzono 12 / 15" ze
//	             strzałką, rozwija się do pełnej postaci; przy wybranej
//	             części z warunkiem wiersz pokazuje jej stan (n_formpage.js)
//	sum_place    "panel" - w panelu z prawej strony gościa (przyklejonym,
//	             widać go przy przewijaniu) zamiast w formularzu; w formularzu
//	             zostaje niewidoczna kotwica z warunkiem części, a panel
//	             chowa podsumowanie razem z nią (js/n_formpage.js)
//
// Funkcje grupują się wg części formularza (nagłówków), nazwą funkcji jest
// krótka etykieta pola (pogrubiony początek albo tekst przed " – "); pole
// z kilkoma opcjami to osobna grupa, w której funkcjami są opcje.
//
// Grupa części z warunkiem (np. "Klasa = 1") podświetla się na stronie, gdy
// ta część jest widoczna - bez osobnych ustawień (js/n_formpage.js). Gdy
// widać tylko części, w których niczego nie brakuje (OKSecs), braki innych
// części szarzeją, a podsumowanie robi się zielone z wierszem "4. klasa:
// wszystko obsadzone". Bez wybranej części zielone wiersze stoją między
// brakami innych części (kolejność Ord), a zwinięte podsumowanie wymienia
// stan każdej części - od razu widać, kto już ma komplet.
//
// Poziomy szczegółów: full - każda niepełna funkcja z imionami zapisanych
// i czerwonymi wolnymi miejscami; mid - funkcja, stan i ile brakuje w jednym
// wierszu; short - pole i łączny brak, funkcje jako krótkie kafelki z liczbą
// brakujących. Czym mniej brakuje, tym więcej szczegółów.

import (
	"bytes"
	"fmt"
	"html/template"
	"log"
	"regexp"
	"strings"
)

// PEOPLESUM - typ elementu "Podsumowanie braków"
const PEOPLESUM = "peoplesum"

// SUMLIMIT - domyślny próg szczegółów przy sum_detail "auto"
const SUMLIMIT = 6

// SUMDONEMAX - najwięcej nazw obsadzonych funkcji w wierszu "obsadzone"
// (więcej - sama liczba)
const SUMDONEMAX = 8

// SumItem - jedna funkcja (pole z jedną opcją albo liczbowe, albo opcja
// pola wyboru z kilkoma opcjami).
type SumItem struct {
	Label string
	// Field - nazwa pola (klik w funkcję na stronie gościa przewija do niego)
	Field  string
	N      int64
	Goal   int64
	Miss   int64
	Pct    int
	Names  []string
	Blanks []struct{}
}

// SumGroup - niepełne funkcje jednej części formularza (nagłówka) albo
// jednego pola z kilkoma opcjami.
type SumGroup struct {
	Label string
	// Sec - id nagłówka części (RenderField.ID); strona podświetla grupę,
	// gdy część z warunkiem jest widoczna (wybrana klasa), js/n_formpage.js
	Sec string
	// Ord - numer części formularza (kolejność na stronie razem z zielonymi
	// wierszami części bez braków)
	Ord   int
	Miss  int64
	Items []SumItem
}

// PeopleSum - podsumowanie gotowe do szablonu "psum" (n_formfield.html).
type PeopleSum struct {
	Title  template.HTML
	Level  string // full, mid, short; "" = nic nie brakuje
	Miss   int64
	Groups []SumGroup
	Done   []string // obsadzone funkcje (puste, gdy jest ich dużo - wtedy DoneN)
	DoneN  int64
	Empty  bool // żadne pole nie pasuje (brak listy zapisanych z celem)
	// Section - nazwa części przy sum_scope "section" (widać ją tylko
	// w panelu z prawej - w formularzu nagłówek części stoi tuż nad)
	Section string
	ShowOK  bool // pokazać wiersz z obsadzonymi
	// DoneLabel - własny tekst wiersza z obsadzonymi (sum_done_label)
	DoneLabel string
	// OKSecs - części z warunkiem, objęte podsumowaniem, w których niczego
	// nie brakuje (js/n_formpage.js pokazuje je, gdy gość je widzi)
	OKSecs []SumSec
	// AllLabel - własny tekst "wszystko obsadzone" (sum_all_label)
	AllLabel string
	// Fold - zwinięte do wiersza z Filled / Total (sum_fold)
	Fold bool
	// Filled / Total - obsadzone miejsca (najwyżej do celu każdej funkcji)
	// i suma celów
	Filled, Total int64
	// Secs - stan części z warunkiem objętych podsumowaniem (wiersz
	// zwiniętego podsumowania przy wybranej części)
	Secs []SumSec
}

// SumSec - część formularza (nagłówek) w podsumowaniu.
type SumSec struct {
	ID            string // RenderField.ID nagłówka
	Label         string
	Ord           int // numer części (jak SumGroup.Ord)
	Filled, Total int64
}

// sumCandidate - pole, które może trafić do podsumowania.
func sumCandidate(d FormDefField) bool {
	return isPeopleList(d) && intOf(d["panel_goal"]) > 0
}

// sumFieldNames - nazwy pól wybranych w elemencie (nil = wszystkie).
func sumFieldNames(d FormDefField) map[string]bool {
	vals, ok := d["sum_fields"].([]interface{})
	if !ok || len(vals) == 0 {
		return nil
	}
	out := map[string]bool{}
	for _, v := range vals {
		if s, ok := v.(string); ok && s != "" {
			out[s] = true
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// sumLevel - poziom szczegółów przy łącznym braku miss.
func sumLevel(d FormDefField, miss int64) string {
	switch d.S("sum_detail") {
	case "full", "mid", "short":
		return d.S("sum_detail")
	}
	limit := intOf(d["sum_limit"])
	if limit <= 0 {
		limit = SUMLIMIT
	}
	switch {
	case miss <= limit:
		return "full"
	case miss <= 3*limit:
		return "mid"
	}
	return "short"
}

var leadBold = regexp.MustCompile(`(?is)^\s*<(b|strong)>(.*?)</(?:b|strong)>`)

// shortLabel - krótka nazwa funkcji z etykiety pola: pogrubiony początek
// ("<b>Przygotowanie sali</b> – 5.2., 7:00") albo tekst przed " – ".
func shortLabel(label string) string {
	if m := leadBold.FindStringSubmatch(label); m != nil {
		if s := strings.Trim(plainLabel(m[2]), " –-:,"); s != "" {
			return s
		}
	}
	s := plainLabel(label)
	for _, sep := range []string{" – ", " - ", " — "} {
		if i := strings.Index(s, sep); i > 0 {
			s = s[:i]
		}
	}
	return strings.TrimSpace(s)
}

// BuildPeopleSum składa podsumowanie elementu defs[at]. Funkcje grupują się
// wg części formularza (nagłówków); pole z kilkoma opcjami to osobna grupa
// z opcjami jako funkcjami. sum_scope "section" - tylko część formularza,
// w której stoi element.
func BuildPeopleSum(defs []FormDefField, at int, lists map[string]map[string][]string, counts map[string]int64) PeopleSum {
	d := defs[at]
	ps := PeopleSum{Title: SafeLabel(d.S("label")), ShowOK: !d.B("sum_hide_done"), Empty: true,
		DoneLabel: strings.TrimSpace(d.S("sum_done_label")),
		AllLabel:  strings.TrimSpace(d.S("sum_all_label")),
		Fold:      d.B("sum_fold")}
	want := sumFieldNames(d)
	// część formularza elementu: numer nagłówka przed nim
	section := func(i int) int {
		n := 0
		for j := 0; j < i && j < len(defs); j++ {
			if defs[j].S("type") == "header" {
				n++
			}
		}
		return n
	}
	mySection := section(at)
	onlySection := d.S("sum_scope") == "section"

	if onlySection {
		for j, n := 0, 0; j < at; j++ {
			if defs[j].S("type") == "header" {
				if n++; n == mySection {
					ps.Section = shortLabel(defs[j].S("label"))
				}
			}
		}
	}

	var done []string
	head, headID, sec := "", "", 0
	// części z warunkiem objęte podsumowaniem: czy coś w nich brakuje
	var condSecs []SumSec
	secMiss := map[string]bool{}
	headCond := false
	cur := -1 // indeks części z warunkiem w condSecs (-1 = brak)
	for i, f := range defs {
		if f.S("type") == "header" {
			head = shortLabel(f.S("label"))
			headID = fmt.Sprintf("f%d", i) // RenderField.ID nagłówka
			_, headCond = f["show_if"]
			cur = -1
			sec++
			continue
		}
		name := f.S("name")
		if !sumCandidate(f) || (want != nil && !want[name]) || (onlySection && sec != mySection) {
			continue
		}
		ps.Empty = false
		if headCond && cur < 0 {
			cur = len(condSecs)
			condSecs = append(condSecs, SumSec{ID: headID, Label: head, Ord: sec})
		}
		goal := intOf(f["panel_goal"])
		flabel := shortLabel(f.S("label"))
		m := lists[name]

		// funkcje pola: liczba albo opcje; pole z jedną opcją to jedna funkcja
		// o nazwie pola ("Sprzątanie": [x] Zgłaszam się)
		var items []SumItem
		opts := choiceOptions(f)
		multi := !isPeopleNumber(f) && len(opts) > 1
		if isPeopleNumber(f) {
			items = append(items, SumItem{Label: flabel, Field: name, N: counts[name], Names: m[""]})
		} else {
			seen := map[string]bool{}
			for _, o := range opts {
				if seen[o.value] {
					continue
				}
				seen[o.value] = true
				l := flabel
				if multi {
					l = o.label
				}
				items = append(items, SumItem{Label: l, Field: name, N: int64(len(m[o.value])), Names: m[o.value]})
			}
		}

		glabel := head
		if multi {
			glabel = flabel
			if head != "" && !onlySection {
				glabel = head + " · " + flabel
			}
		}
		for _, it := range items {
			it.Goal = goal
			filled := min(it.N, goal)
			ps.Filled += filled
			ps.Total += goal
			if cur >= 0 {
				condSecs[cur].Filled += filled
				condSecs[cur].Total += goal
			}
			if it.N >= goal {
				done = append(done, it.Label)
				continue
			}
			it.Miss = goal - it.N
			secMiss[headID] = true
			it.Pct = pct(it.N, goal)
			it.Blanks = make([]struct{}, it.Miss)
			if k := len(ps.Groups); k == 0 || ps.Groups[k-1].Label != glabel || ps.Groups[k-1].Sec != headID {
				ps.Groups = append(ps.Groups, SumGroup{Label: glabel, Sec: headID, Ord: sec})
			}
			g := &ps.Groups[len(ps.Groups)-1]
			g.Miss += it.Miss
			g.Items = append(g.Items, it)
			ps.Miss += it.Miss
		}
	}
	ps.Secs = condSecs
	if ps.Miss > 0 {
		ps.Level = sumLevel(d, ps.Miss)
		for _, c := range condSecs {
			if !secMiss[c.ID] {
				ps.OKSecs = append(ps.OKSecs, c)
			}
		}
	}
	ps.DoneN = int64(len(done))
	if len(done) <= SUMDONEMAX {
		ps.Done = done
	}
	return ps
}

// SidePeopleSum - podsumowanie w panelu z prawej (sum_place "panel").
type SidePeopleSum struct {
	ID  string
	Sum *PeopleSum
}

// AttachPeopleSums dokleja podsumowania do elementów peoplesum strony;
// defs - definicja, z której zbudowano rows (indeksy RenderField.Def).
// side - strona ma panel z prawej (strona gościa): podsumowania
// z sum_place "panel" trafiają tam (wynik), w formularzu zostaje kotwica.
func AttachPeopleSums(rows []RenderRow, defs []FormDefField, lists map[string]map[string][]string, counts map[string]int64, side bool) []SidePeopleSum {
	var out []SidePeopleSum
	for i := range rows {
		for j := range rows[i].Fields {
			f := &rows[i].Fields[j]
			if f.Type != PEOPLESUM || f.Def < 0 || f.Def >= len(defs) {
				continue
			}
			ps := BuildPeopleSum(defs, f.Def, lists, counts)
			f.Sum = &ps
			if side && defs[f.Def].S("sum_place") == "panel" && !ps.Empty {
				f.SumSide = true
				out = append(out, SidePeopleSum{ID: f.ID, Sum: f.Sum})
			}
		}
	}
	return out
}

// hasPeopleSum - czy formularz ma element podsumowania.
func hasPeopleSum(defs []FormDefField) bool {
	for _, d := range defs {
		if d.S("type") == PEOPLESUM {
			return true
		}
	}
	return false
}

// renderPeopleSums - HTML wnętrza każdego podsumowania (id elementu ->
// HTML) dla /live.
func renderPeopleSums(lang, theme string, rows []RenderRow) map[string]string {
	var t *template.Template
	out := map[string]string{}
	for _, row := range rows {
		for _, f := range row.Fields {
			if f.Sum == nil {
				continue
			}
			if t == nil {
				var err error
				if t, err = template.New("n_formfield.html").Funcs(GuestFuncs(lang, theme)).ParseFiles("tmpl/n_formfield.html"); err != nil {
					log.Printf("renderPeopleSums: %v", err)
					return nil
				}
			}
			var buf bytes.Buffer
			if err := t.ExecuteTemplate(&buf, "psum", f.Sum); err != nil {
				log.Printf("renderPeopleSums: %s: %v", f.ID, err)
				continue
			}
			out[f.ID] = strings.TrimSpace(buf.String())
		}
	}
	return out
}
