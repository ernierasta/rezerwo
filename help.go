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
	Slug     string        `json:"slug"`
	Lang     string        `json:"lang"`
	Title    string        `json:"title"`
	Desc     string        `json:"desc"`
	Order    int           `json:"order"`
	Duration float64       `json:"duration"`
	Chapters []helpChapter `json:"chapters"`
	// Dir - katalog nagrania pod /help/ (slug.lang)
	Dir string `json:"-"`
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
		for _, v := range vars.Videos {
			if v.Lang != lang {
				vars.Other = true
			}
		}
		nRender(w, r, lang, vars, "tmpl/n_help.html")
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
		vars.Title, vars.Crumb = vars.Video.Title, vars.Video.Title
		vars.Other = vars.Video.Lang != lang
		nRender(w, r, lang, vars, "tmpl/n_help_video.html")
	}
}
