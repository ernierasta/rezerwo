package main

// super_ui.go: panel superadmina - /admin/super.
//
// Superadmin zarządza całą instalacją: dodaje organizacje (users) i zmienia
// ich dane (login, adres stron gości, hasło, kontakt). Kto nim jest, mówi
// tylko config.toml (SuperAdmins = ["e-mail", ...]) - przez panel nie da się
// tego nadać. Liczy się e-mail zalogowanego (konto organizacji albo
// menedżer), sesja jest sprawdzana jak zawsze w sessionLogin.
//
// Zmiana adresu (users.url) przenosi katalog media/<url>/ (bannery, obrazy
// maili, sponsorzy), ale stare linki /res/<url>, /form/<url>/... i kody QR
// przestają działać.

import (
	"database/sql"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"unicode/utf8"

	"github.com/gorilla/mux"
	"github.com/gorilla/sessions"
)

var (
	superMu     sync.RWMutex
	superAdmins = map[string]bool{}
)

// SetSuperAdmins ustawia listę e-maili superadminów (z config.toml).
func SetSuperAdmins(emails []string) {
	m := map[string]bool{}
	for _, e := range emails {
		if e = strings.ToLower(strings.TrimSpace(e)); e != "" {
			m[e] = true
		}
	}
	superMu.Lock()
	superAdmins = m
	superMu.Unlock()
}

// isSuper - zalogowany jest superadminem.
func isSuper(l Login) bool {
	if l.Email == "" {
		return false
	}
	superMu.RLock()
	defer superMu.RUnlock()
	return superAdmins[strings.ToLower(l.Email)]
}

// superLogin sprawdza sesję superadmina: bez sesji przekierowanie do
// logowania, zalogowany nie-superadmin dostaje 404 (strona) albo 403 (API).
func superLogin(w http.ResponseWriter, r *http.Request, db *DB, cs *sessions.CookieStore, html bool) (Login, bool) {
	login, ok := sessionLogin(r, db, cs)
	if !ok {
		if html {
			http.Redirect(w, r, "/admin/login", http.StatusSeeOther)
		} else {
			jsonMsg(w, http.StatusUnauthorized, map[string]string{"msg": "unauthorized"})
		}
		return Login{}, false
	}
	if !isSuper(login) {
		if html {
			http.NotFound(w, r)
		} else {
			jsonMsg(w, http.StatusForbidden, map[string]string{"msg": "forbidden"})
		}
		return Login{}, false
	}
	setRequestLogin(r, login)
	return login, true
}

type nSuperOrg struct {
	ID           int64
	Email        string
	URL          string
	Organization string
	Name         string
	Surname      string
	Phone        string
	AltEmail     string
	Events       int64
	Forms        int64
	Managers     int64
	// SharedURL - ten sam adres ma też inne konto
	SharedURL bool
}

type nSuperVars struct {
	NPage
	Orgs []nSuperOrg
}

// SuperPage - /admin/super
func SuperPage(db *DB, cs *sessions.CookieStore) func(w http.ResponseWriter, r *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		login, ok := superLogin(w, r, db, cs, true)
		if !ok {
			return
		}
		lang := PanelLang(r)
		vars := nSuperVars{NPage: NPage{Title: T(lang, "super.title"), OrgName: orgName(login.User), NoOrg: !login.CanOrg()}}
		oo, err := db.OrgSummaryGetAll()
		if err != nil {
			log.Printf("SuperPage: %v", err)
		}
		urls := map[string]int{}
		for _, o := range oo {
			urls[strings.ToLower(o.URL)]++
		}
		for _, o := range oo {
			vars.Orgs = append(vars.Orgs, nSuperOrg{
				ID: o.ID, Email: o.Email, URL: o.URL,
				Organization: o.Organization.String, Name: o.Name.String, Surname: o.Surname.String,
				Phone: o.Phone.String, AltEmail: o.AltEmail.String,
				Events: o.Events, Forms: o.Forms, Managers: o.Managers,
				SharedURL: urls[strings.ToLower(o.URL)] > 1,
			})
		}
		nRender(w, r, lang, vars, "tmpl/n_super.html")
	}
}

type nSuperOrgMsg struct {
	Email        string `json:"email"`
	URL          string `json:"url"`
	Organization string `json:"organization"`
	Name         string `json:"name"`
	Surname      string `json:"surname"`
	Phone        string `json:"phone"`
	AltEmail     string `json:"alt_email"`
	Password     string `json:"password"`
}

// orgURLRe - adres organizacji w /res/<url>, /form/<url>/... i media/<url>/.
var orgURLRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,39}$`)

// orgFromMsg sprawdza dane z formularza i przenosi je do u. Puste hasło przy
// zmianie (u.ID != 0) zostawia dotychczasowe. Zwraca komunikat błędu i nazwę
// pola, którego dotyczy.
func orgFromMsg(db *DB, lang string, m nSuperOrgMsg, u *User) (string, string) {
	email := strings.ToLower(strings.TrimSpace(m.Email))
	if !validEmail(email) {
		return T(lang, "managers.bad_email"), "email"
	}
	taken, err := db.OrgLoginEmailTaken(email, u.ID)
	if err != nil {
		log.Printf("orgFromMsg: %v", err)
		return T(lang, "common.save_error"), ""
	}
	if taken {
		return T(lang, "managers.email_taken"), "email"
	}
	url := strings.ToLower(strings.TrimSpace(m.URL))
	if !orgURLRe.MatchString(url) {
		return T(lang, "super.bad_url"), "url"
	}
	if url != strings.ToLower(u.URL) {
		n, err := db.UserURLCount(url, u.ID)
		if err != nil {
			log.Printf("orgFromMsg: %v", err)
			return T(lang, "common.save_error"), ""
		}
		if n > 0 {
			return T(lang, "super.url_taken"), "url"
		}
	}
	alt := strings.TrimSpace(m.AltEmail)
	if strings.EqualFold(alt, email) {
		alt = ""
	}
	if alt != "" && !validSender(alt) {
		return T(lang, "managers.bad_email"), "alt_email"
	}
	org := strings.TrimSpace(m.Organization)
	if org == "" {
		return T(lang, "super.no_name"), "organization"
	}
	for _, s := range []string{org, m.Name, m.Surname, m.Phone} {
		if utf8.RuneCountInString(s) > 200 {
			return T(lang, "super.too_long"), ""
		}
	}
	if m.Password != "" || u.ID == 0 {
		if utf8.RuneCountInString(m.Password) < MINPASSLEN {
			return T(lang, "managers.short_password", MINPASSLEN), "password"
		}
		h, err := hashPassword(m.Password)
		if err != nil {
			log.Printf("orgFromMsg: hash: %v", err)
			return T(lang, "common.save_error"), ""
		}
		u.Passwd = h
	}
	u.Email = email
	u.URL = url
	u.Organization = ToNS(org)
	u.Name = ToNS(strings.TrimSpace(m.Name))
	u.Surname = ToNS(strings.TrimSpace(m.Surname))
	u.Phone = ToNS(strings.TrimSpace(m.Phone))
	u.AltEmail = ToNS(alt)
	return "", ""
}

func readSuperOrgMsg(w http.ResponseWriter, r *http.Request) (nSuperOrgMsg, bool) {
	var m nSuperOrgMsg
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&m); err != nil {
		jsonMsg(w, http.StatusBadRequest, map[string]string{"msg": "bad request"})
		return m, false
	}
	return m, true
}

// SuperOrgCreateAPI - POST /api/super/orgs
func SuperOrgCreateAPI(db *DB, cs *sessions.CookieStore) func(w http.ResponseWriter, r *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		login, ok := superLogin(w, r, db, cs, false)
		if !ok {
			return
		}
		m, ok := readSuperOrgMsg(w, r)
		if !ok {
			return
		}
		lang := PanelLang(r)
		var u User
		if msg, field := orgFromMsg(db, lang, m, &u); msg != "" {
			jsonMsg(w, http.StatusBadRequest, map[string]string{"msg": msg, "field": field})
			return
		}
		id, err := db.UserAdd(&u)
		if err != nil {
			log.Printf("SuperOrgCreateAPI: %v", err)
			jsonMsg(w, http.StatusInternalServerError, map[string]string{"msg": T(lang, "common.save_error")})
			return
		}
		log.Printf("SuperOrgCreateAPI: %q added org %d %q (%s, url %s)", login.Email, id, u.Organization.String, u.Email, u.URL)
		jsonMsg(w, http.StatusOK, map[string]interface{}{"msg": "created", "id": id})
	}
}

// SuperOrgSaveAPI - POST /api/super/orgs/{id}; puste hasło = bez zmiany.
func SuperOrgSaveAPI(db *DB, cs *sessions.CookieStore) func(w http.ResponseWriter, r *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		login, ok := superLogin(w, r, db, cs, false)
		if !ok {
			return
		}
		id, err := strconv.ParseInt(mux.Vars(r)["id"], 10, 64)
		if err != nil {
			jsonMsg(w, http.StatusBadRequest, map[string]string{"msg": "bad id"})
			return
		}
		u, err := db.UserGetByID(id)
		if err != nil {
			if !errors.Is(err, sql.ErrNoRows) {
				log.Printf("SuperOrgSaveAPI %d: %v", id, err)
			}
			jsonMsg(w, http.StatusNotFound, map[string]string{"msg": "organization not found"})
			return
		}
		m, ok := readSuperOrgMsg(w, r)
		if !ok {
			return
		}
		lang := PanelLang(r)
		old := u
		if msg, field := orgFromMsg(db, lang, m, &u); msg != "" {
			jsonMsg(w, http.StatusBadRequest, map[string]string{"msg": msg, "field": field})
			return
		}
		if u.URL != old.URL {
			if msg := moveOrgMedia(db, lang, old, u.URL); msg != "" {
				jsonMsg(w, http.StatusBadRequest, map[string]string{"msg": msg, "field": "url"})
				return
			}
		}
		if err := db.UserSuperMod(&u); err != nil {
			log.Printf("SuperOrgSaveAPI %d: %v", id, err)
			jsonMsg(w, http.StatusInternalServerError, map[string]string{"msg": T(lang, "common.save_error")})
			return
		}
		if u.URL != old.URL {
			if err := renameOrgMedia(old.URL, u.URL); err != nil {
				log.Printf("SuperOrgSaveAPI %d: media %s -> %s: %v", id, old.URL, u.URL, err)
			}
		}
		log.Printf("SuperOrgSaveAPI: %q changed org %d: email %q -> %q, url %q -> %q, new password: %v",
			login.Email, id, old.Email, u.Email, old.URL, u.URL, m.Password != "")
		jsonMsg(w, http.StatusOK, map[string]string{"msg": "saved"})
	}
}

// moveOrgMedia sprawdza przed zmianą adresu, czy katalog media/<stary>/ da
// się przenieść: nie może go używać inne konto z tym samym adresem ani
// istnieć media/<nowy>/ (np. pozostałość po usuniętym koncie).
func moveOrgMedia(db *DB, lang string, old User, newURL string) string {
	if _, err := os.Stat(filepath.Join(MEDIAROOT, old.URL)); err != nil {
		return "" // nie ma czego przenosić
	}
	if _, err := os.Stat(filepath.Join(MEDIAROOT, newURL)); err == nil {
		return T(lang, "super.url_dir_exists")
	}
	n, err := db.UserURLCount(old.URL, old.ID)
	if err != nil {
		log.Printf("moveOrgMedia: %v", err)
		return T(lang, "common.save_error")
	}
	if n > 0 {
		return T(lang, "super.url_shared")
	}
	return ""
}

// renameOrgMedia przenosi media/<old>/ do media/<new>/ (jeśli istnieje).
func renameOrgMedia(oldURL, newURL string) error {
	src := filepath.Join(MEDIAROOT, oldURL)
	if _, err := os.Stat(src); err != nil {
		return nil
	}
	dst := filepath.Join(MEDIAROOT, newURL)
	if _, err := os.Stat(dst); err == nil {
		return errors.New("target directory exists")
	}
	return os.Rename(src, dst)
}

// Klucze sesji "zaloguj się jako": e-mail superadmina i - gdy był
// menedżerem - jego admins.id i odcisk hasła, żeby po powrocie sesja była
// dokładnie ta sama co przed (sessionLogin sprawdza ją jak zawsze).
const (
	SESSASSUPER    = "as_super"
	SESSASSUPERMGR = "as_super_mgr"
	SESSASSUPERPV  = "as_super_pv"
)

// SuperLoginAsAPI - POST /api/super/orgs/{id}/login: superadmin przechodzi
// na konto organizacji (jak jej login, bez hasła). Pasek na górze panelu
// (n_base.html) prowadzi z powrotem - SuperReturn.
func SuperLoginAsAPI(db *DB, cs *sessions.CookieStore) func(w http.ResponseWriter, r *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		login, ok := superLogin(w, r, db, cs, false)
		if !ok {
			return
		}
		id, err := strconv.ParseInt(mux.Vars(r)["id"], 10, 64)
		if err != nil {
			jsonMsg(w, http.StatusBadRequest, map[string]string{"msg": "bad id"})
			return
		}
		u, err := db.UserGetByID(id)
		if err != nil {
			jsonMsg(w, http.StatusNotFound, map[string]string{"msg": "organization not found"})
			return
		}
		lang := PanelLang(r)
		if isSuper(Login{Email: u.Email}) {
			jsonMsg(w, http.StatusBadRequest, map[string]string{"msg": T(lang, "super.as_super_target")})
			return
		}
		old, _ := cs.Get(r, AUTHCOOKIE)
		session := sessions.NewSession(cs, AUTHCOOKIE)
		session.Options = sessionOptions(false)
		session.Values["role"] = "admin"
		session.Values["email"] = u.Email
		session.Values[SESSASSUPER] = login.Email
		if mid, ok := old.Values["manager"].(int64); ok {
			session.Values[SESSASSUPERMGR] = mid
			session.Values[SESSASSUPERPV], _ = old.Values["pv"].(string)
		}
		if err := session.Save(r, w); err != nil {
			log.Printf("SuperLoginAsAPI: can not save session: %v", err)
			jsonMsg(w, http.StatusInternalServerError, map[string]string{"msg": "session error"})
			return
		}
		log.Printf("SuperLoginAsAPI: %q logged in as org %d (%s)", login.Email, u.ID, u.Email)
		jsonMsg(w, http.StatusOK, map[string]string{"msg": "ok", "next": "/admin"})
	}
}

// SuperReturn - POST /admin/super/return: koniec "zaloguj się jako",
// przywraca sesję superadmina i wraca na /admin/super. Bez zapisanego
// superadmina (albo gdy już nim nie jest) - wylogowanie.
func SuperReturn(db *DB, cs *sessions.CookieStore) func(w http.ResponseWriter, r *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		cur, _ := cs.Get(r, AUTHCOOKIE)
		login, ok := sessionLogin(r, db, cs)
		email := login.SuperFrom
		session := sessions.NewSession(cs, AUTHCOOKIE)
		session.Options = sessionOptions(false)
		if !ok || email == "" || !isSuper(Login{Email: email}) {
			session.Options.MaxAge = -1
			session.Save(r, w)
			http.Redirect(w, r, "/admin/login", http.StatusSeeOther)
			return
		}
		session.Values["role"] = "admin"
		session.Values["email"] = email
		if mid, ok := cur.Values[SESSASSUPERMGR].(int64); ok {
			session.Values["manager"] = mid
			session.Values["pv"], _ = cur.Values[SESSASSUPERPV].(string)
		}
		if err := session.Save(r, w); err != nil {
			log.Printf("SuperReturn: can not save session: %v", err)
			http.Error(w, "session error", http.StatusInternalServerError)
			return
		}
		log.Printf("SuperReturn: %q back from org %d (%s)", email, login.User.ID, login.Email)
		http.Redirect(w, r, "/admin/super", http.StatusSeeOther)
	}
}
