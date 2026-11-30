package main

// people_list.go: lista zapisanych przy polu wyboru na stronie gościa.
//
// Pole checkbox z ustawieniem "Pokaż listę zapisanych" (people_list) ma pod
// każdą opcją imiona i nazwiska osób, które ją zaznaczyły - zgłoszenia gości
// i osoby dopisane przez menedżerów (form_fill.go), bez e-maili. Lista
// odświeża się z resztą stanu formularza (live.go), a gość, który zaznacza
// opcję, od razu widzi przy niej siebie (js/n_formpage.js). Zgłoszenie bez
// imienia i nazwiska (formularz anonimowy) się nie pokazuje. Pusta lista
// się nie pokazuje; z ustawieniem people_slots i celem pola (panel_goal)
// brakujące osoby to puste miejsca (0/3 = trzy puste), kolejne osoby ponad
// cel po prostu dochodzą.
//
// Pole liczbowe z tym samym ustawieniem (np. "ile osób przyjdzie pomóc
// przy sprzątaniu") ma jedną listę: gość, który wpisze liczbę, dostaje tyle
// pól na imiona i nazwiska (nieobowiązkowe). Pierwsze ma wpisanego jego
// samego, ale może je zmienić (zapisujemy je tylko, gdy jest inne niż
// zgłaszający). Liczba zostaje zwykłą odpowiedzią (sumy, cele, maile bez
// zmian), imiona są w tabeli formpeople. Osoba bez imienia pokazuje się jako
// "osoba od: <pierwsza osoba>".

import (
	"log"
	"math"
	"strconv"
	"strings"
)

// MAXPEOPLE - najwięcej pól na imiona przy polu liczbowym w jednym zgłoszeniu
// (i najwięcej osób jednego zgłoszenia na liście)
const MAXPEOPLE = 20

// PEOPLENAMELEN - najdłuższe imię i nazwisko osoby
const PEOPLENAMELEN = 100

// isPeopleList - pole z listą zapisanych na stronie gościa.
func isPeopleList(d FormDefField) bool {
	t := d.S("type")
	return (t == "checkbox-group" || t == "number") && d.B("people_list") && d.S("name") != ""
}

// isPeopleNumber - pole liczbowe z listą zapisanych (i imionami osób).
func isPeopleNumber(d FormDefField) bool {
	return isPeopleList(d) && d.S("type") == "number"
}

// peopleCount - ile osób deklaruje odpowiedź pola liczbowego (całe, >= 0).
func peopleCount(v string) int64 {
	f, err := strconv.ParseFloat(strings.TrimSpace(v), 64)
	if err != nil || math.IsNaN(f) || f < 1 {
		return 0
	}
	if f > 1e6 {
		return 1e6
	}
	return int64(f)
}

// cleanPeople - imiona do zapisania: najwyżej n (i MAXPEOPLE) pozycji, bez
// zbędnych spacji, przycięte do PEOPLENAMELEN; pierwsza pusta, jeśli to sam
// zgłaszający (self = jego imię i nazwisko).
func cleanPeople(names []string, n int64, self string) []string {
	if n > MAXPEOPLE {
		n = MAXPEOPLE
	}
	if int64(len(names)) > n {
		names = names[:n]
	}
	out := make([]string, len(names))
	for i, v := range names {
		v = strings.Join(strings.Fields(v), " ")
		if r := []rune(v); len(r) > PEOPLENAMELEN {
			v = strings.TrimSpace(string(r[:PEOPLENAMELEN]))
		}
		if i == 0 && strings.EqualFold(v, self) {
			v = ""
		}
		out[i] = v
	}
	return out
}

// numberPeople - osoby jednego zgłoszenia przy polu liczbowym do listy:
// n osób, imiona z formpeople (idx -> imię), pierwsza bez imienia to sam
// zgłaszający, kolejne bez imienia - "osoba od: <pierwsza>". Zgłoszenie
// anonimowe bez imion się nie pokazuje.
func numberPeople(lang, self string, n int64, names map[int64]string) []string {
	if n > MAXPEOPLE {
		n = MAXPEOPLE
	}
	first := names[0]
	if first == "" {
		first = self
	}
	var out []string
	for i := int64(0); i < n; i++ {
		who := names[i]
		switch {
		case i == 0:
			who = first
		case who == "" && first != "":
			who = T(lang, "gform.people_companion", first)
		}
		if who != "" {
			out = append(out, who)
		}
	}
	return out
}

// personLabel - "Imię Nazwisko" zgłoszenia.
func personLabel(name, surname string) string {
	return strings.Join(strings.Fields(name+" "+surname), " ")
}

// peopleLists - osoby przy opcjach pól z listą zapisanych:
// pole -> wartość opcji -> imiona i nazwiska (po nazwisku); pole liczbowe
// ma jedną listę pod wartością "". counts - ile osób jest przy polach
// liczbowych (osoby zgłoszeń anonimowych liczą się, choć ich nie widać).
// Nil, gdy formularz nie ma takich pól.
func peopleLists(db *DB, templ FormTemplate, defs []FormDefField) (lists map[string]map[string][]string, counts map[string]int64) {
	out := map[string]map[string][]string{}
	counts = map[string]int64{}
	numbers := map[string]bool{}
	for _, d := range defs {
		if !isPeopleList(d) {
			continue
		}
		m := map[string][]string{}
		if isPeopleNumber(d) {
			numbers[d.S("name")] = true
			m[""] = []string{}
			counts[d.S("name")] = 0
		} else {
			eachOption(d, func(value, _ string) { m[value] = []string{} })
		}
		out[d.S("name")] = m
	}
	if len(out) == 0 {
		return nil, nil
	}
	aa, err := db.PersonAnswersForTemplate(templ.ID)
	if err != nil {
		log.Printf("peopleLists: form %d: %v", templ.ID, err)
		return out, counts
	}
	// imiona osób przy polach liczbowych: zgłoszenie -> pole -> idx -> imię
	names := map[int64]map[string]map[int64]string{}
	if len(numbers) > 0 {
		pp, err := db.FormPeopleForTemplate(templ.ID)
		if err != nil {
			log.Printf("peopleLists: people of form %d: %v", templ.ID, err)
		}
		for _, p := range pp {
			if names[p.FormID] == nil {
				names[p.FormID] = map[string]map[int64]string{}
			}
			if names[p.FormID][p.Field] == nil {
				names[p.FormID][p.Field] = map[int64]string{}
			}
			names[p.FormID][p.Field][p.Idx] = p.Name
		}
	}
	lang := formLang(templ)
	for _, a := range aa {
		m, ok := out[a.Field]
		if !ok {
			continue
		}
		who := personLabel(a.Name.String, a.Surname.String)
		if numbers[a.Field] {
			n := peopleCount(a.Value)
			counts[a.Field] += n
			m[""] = append(m[""], numberPeople(lang, who, n, names[a.FormID][a.Field])...)
			continue
		}
		if who == "" {
			continue
		}
		seen := map[string]bool{}
		for _, v := range strings.Split(a.Value, ", ") {
			v = strings.TrimSpace(v)
			if l, ok := m[v]; ok && !seen[v] {
				seen[v] = true
				m[v] = append(l, who)
			}
		}
	}
	return out, counts
}

// peopleSlots - ile miejsc na osoby pokazać przy opcji pola (0 = bez
// pustych miejsc).
func peopleSlots(d FormDefField) int64 {
	if !d.B("people_slots") {
		return 0
	}
	g := intOf(d["panel_goal"])
	if g < 0 || g > 200 {
		return 0
	}
	return g
}

// AttachPeopleLists dokleja listy zapisanych do pól strony gościa.
func AttachPeopleLists(rows []RenderRow, defs []FormDefField, lists map[string]map[string][]string, counts map[string]int64) {
	slots := map[string]int64{}
	for _, d := range defs {
		if isPeopleList(d) {
			slots[d.S("name")] = peopleSlots(d)
		}
	}
	for i := range rows {
		for j := range rows[i].Fields {
			f := &rows[i].Fields[j]
			m, ok := lists[f.Name]
			if !ok {
				continue
			}
			if f.Type == "number" {
				f.PeopleList = true
				f.Slots = slots[f.Name]
				f.PeopleNames = m[""]
				f.PeopleN = counts[f.Name]
				f.PeopleMax = peopleMax(f.Max)
				if n := f.Slots - f.PeopleN; n > 0 {
					f.PeopleBlanks = make([]struct{}, n)
				}
				continue
			}
			if f.Type != "checkbox-group" {
				continue
			}
			f.PeopleList = true
			f.Slots = slots[f.Name]
			for k := range f.Options {
				o := &f.Options[k]
				o.People = m[o.Value]
				if n := f.Slots - int64(len(o.People)); n > 0 {
					o.Blanks = make([]struct{}, n)
				}
			}
		}
	}
}

// peopleMax - ile pól na imiona może się pokazać przy polu liczbowym
// (MAXPEOPLE albo mniej, gdy pole ma mniejsze maksimum).
func peopleMax(max string) int64 {
	if f, err := strconv.ParseFloat(strings.TrimSpace(max), 64); err == nil && f >= 0 && f < MAXPEOPLE {
		return int64(f)
	}
	return MAXPEOPLE
}
