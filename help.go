package main

// help.go: filmy instruktażowe panelu - /admin/help (lista) i
// /admin/help/{slug} (odtwarzacz). Film to nie mp4, tylko nagranie DOM panelu
// (rrweb) z lektorem: help/<slug>.<lang>/{meta.json, events.json.gz,
// voice.webm, subs.<lang>.vtt}, serwowane statycznie spod /help/. Nagrywa je
// tmp/video (rec.js), kolejność i opis pochodzą z meta.json.

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sort"

	"github.com/gorilla/mux"
	"github.com/gorilla/sessions"
)

const HELPDIR = "help"

type helpChapter struct {
	T     float64 `json:"t"`
	Title string  `json:"title"`
}

type helpVideo struct {
	Slug  string `json:"slug"`
	Lang  string `json:"lang"`
	Title string `json:"title"`
	Desc  string `json:"desc"`
	Order int    `json:"order"`
	// Group - seria: "forms" = formularze, puste = imprezy i rezerwacje
	Group    string        `json:"group"`
	Duration float64       `json:"duration"`
	Chapters []helpChapter `json:"chapters"`
	// Dir - katalog nagrania pod /help/ (slug.lang)
	Dir string `json:"-"`
}

// HELPGROUPS - kolejność serii na liście filmów (help.group_<key> w locales)
var HELPGROUPS = []string{"events", "forms"}

// GroupKey - seria filmu; filmy bez "group" w meta.json należą do imprez
func (v helpVideo) GroupKey() string {
	if v.Group == "forms" {
		return "forms"
	}
	return "events"
}

type helpGroup struct {
	Key    string
	Videos []helpVideo
}

// helpGroups - filmy podzielone na serie (bez filmu skip), puste serie pominięte
func helpGroups(videos []helpVideo, skip string) []helpGroup {
	var out []helpGroup
	for _, k := range HELPGROUPS {
		g := helpGroup{Key: k}
		for _, v := range videos {
			if v.GroupKey() == k && v.Slug != skip {
				g.Videos = append(g.Videos, v)
			}
		}
		if len(g.Videos) > 0 {
			out = append(out, g)
		}
	}
	return out
}

// Length - czas trwania "3:25"
func (v helpVideo) Length() string {
	s := int(v.Duration + 0.5)
	return fmt.Sprintf("%d:%02d", s/60, s%60)
}

// helpVideos - filmy w języku lang; film bez wersji w tym języku po polsku
// (DEFAULTLANG). Posortowane według order.
func helpVideos(lang string) []helpVideo {
	metas, _ := filepath.Glob(filepath.Join(HELPDIR, "*", "meta.json"))
	bySlug := map[string]helpVideo{}
	for _, m := range metas {
		b, err := os.ReadFile(m)
		if err != nil {
			continue
		}
		var v helpVideo
		if err := json.Unmarshal(b, &v); err != nil || v.Slug == "" {
			log.Printf("helpVideos: %s: %v", m, err)
			continue
		}
		v.Dir = filepath.Base(filepath.Dir(m))
		if v.Dir != v.Slug+"."+v.Lang {
			continue
		}
		have, ok := bySlug[v.Slug]
		if !ok || (v.Lang == lang && have.Lang != lang) || (have.Lang != lang && v.Lang == DEFAULTLANG) {
			bySlug[v.Slug] = v
		}
	}
	out := make([]helpVideo, 0, len(bySlug))
	for _, v := range bySlug {
		out = append(out, v)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Order != out[j].Order {
			return out[i].Order < out[j].Order
		}
		return out[i].Slug < out[j].Slug
	})
	return out
}

type nHelpVars struct {
	NPage
	Videos []helpVideo
	Groups []helpGroup
	Video  helpVideo
	// Other - filmy w innym języku niż panel (na razie wszystkie po polsku)
	Other bool
}

// HelpPage - /admin/help: lista filmów.
func HelpPage(db *DB, cs *sessions.CookieStore) func(w http.ResponseWriter, r *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		user, ok := adminUser(w, r, db, cs)
		if !ok {
			return
		}
		lang := PanelLang(r)
		vars := nHelpVars{
			NPage:  NPage{Title: T(lang, "help.title"), Crumb: T(lang, "help.title"), OrgName: orgName(user)},
			Videos: helpVideos(lang),
		}
		vars.Groups = helpGroups(vars.Videos, "")
		for _, v := range vars.Videos {
			if v.Lang != lang {
				vars.Other = true
			}
		}
		nRender(w, r, lang, vars, "tmpl/n_help.html", "tmpl/n_help_cards.html")
	}
}

// HelpVideoPage - /admin/help/{slug}: odtwarzacz jednego filmu.
func HelpVideoPage(db *DB, cs *sessions.CookieStore) func(w http.ResponseWriter, r *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		user, ok := adminUser(w, r, db, cs)
		if !ok {
			return
		}
		lang := PanelLang(r)
		slug := mux.Vars(r)["slug"]
		vars := nHelpVars{
			NPage:  NPage{OrgName: orgName(user), UpURL: "/admin/help", UpLabel: T(lang, "help.title")},
			Videos: helpVideos(lang),
		}
		for _, v := range vars.Videos {
			if v.Slug == slug {
				vars.Video = v
			}
		}
		if vars.Video.Slug == "" {
			http.Redirect(w, r, "/admin/help", http.StatusSeeOther)
			return
		}
		vars.Groups = helpGroups(vars.Videos, slug)
		vars.Title, vars.Crumb = vars.Video.Title, vars.Video.Title
		vars.Other = vars.Video.Lang != lang
		nRender(w, r, lang, vars, "tmpl/n_help_video.html", "tmpl/n_help_cards.html")
	}
}
