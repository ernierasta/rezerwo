package main

import (
	"log"
	"net/http"
	"strconv"
)

// AboutStats - liczby na stronie głównej (/), liczone na bieżąco z bazy.
type AboutStats struct {
	Events int `db:"events"` // imprezy z datą
	Seats  int `db:"seats"`  // zamówione i zapłacone miejsca
	Forms  int `db:"forms"`  // wysłane zgłoszenia formularzy
}

// AboutStatsGet liczy imprezy, sprzedane miejsca i zgłoszenia formularzy.
func (db *DB) AboutStatsGet() (AboutStats, error) {
	var s AboutStats
	err := db.DB.Get(&s, `SELECT
		(SELECT COUNT(*) FROM events WHERE date > 0) AS events,
		(SELECT COUNT(*) FROM reservations WHERE status IN ('ordered','payed')) AS seats,
		(SELECT COUNT(*) FROM forms) AS forms`)
	return s, err
}

// thousands - liczba z twardą spacją co trzy cyfry (3 094 -> "3 094").
func thousands(n int) string {
	s := strconv.Itoa(n)
	out := ""
	for i, c := range s {
		if i > 0 && (len(s)-i)%3 == 0 {
			out += " "
		}
		out += string(c)
	}
	return out
}

// AboutHTML - strona główna: czym jest Rezerwo, liczby i oś czasu. Nie ma
// imprezy ani formularza, więc język jak w panelu (domyślnie polski).
func AboutHTML(db *DB) func(w http.ResponseWriter, r *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		lng := PanelLang(r)
		if r.URL.Path != "/" {
			w.WriteHeader(http.StatusNotFound)
			ErrorHTML(T(lng, "about.not_found_title"), T(lng, "about.not_found"), lng, w, r)
			return
		}
		st, err := db.AboutStatsGet()
		if err != nil {
			log.Printf("AboutHTML: %v", err)
		}
		guestRender(w, lng, struct {
			Title                string
			Events, Seats, Forms string
			HasStats             bool
			Full                 bool // liczby i kafelki; czeska wersja ich nie ma (komercyjna, tylko tekst, plan i historia)
		}{
			T(lng, "about.title"),
			thousands(st.Events), thousands(st.Seats), thousands(st.Forms),
			err == nil && st.Events > 0 && lng != "cs",
			lng != "cs",
		}, "tmpl/n_about.html")
	}
}
