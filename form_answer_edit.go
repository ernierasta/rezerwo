package main

// form_answer_edit.go: administrator poprawia zgłoszenie gościa z raportu
// odpowiedzi - /admin/forms/{id}/answers/{fid}/edit.
//
// Strona to zwykły formularz gościa (n_formpage.html, te same pola, warunki,
// listy osób i kwoty) z wpisanymi zapisanymi odpowiedziami, tylko zapis idzie
// do panelu (POST /api/forms/{id}/answers/{fid}): bez maili do gościa, bez
// terminu poprawek i bez sprawdzania dowodu (edit_proof), także przy
// zamkniętym formularzu. Każda zapisana zmiana trafia do form_edit_log (kto,
// kiedy, które pola z jakich wartości na jakie), a raport pokazuje tę historię
// przy zgłoszeniu - żeby było jasne, że odpowiedź zmienił administrator,
// a nie gość.

import (
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"strconv"
	"strings"

	"github.com/gorilla/mux"
	"github.com/gorilla/sessions"
)

// FormEditLog - jedna poprawka zgłoszenia przez administratora (form_edit_log).
type FormEditLog struct {
	ID         int64  `db:"id"`
	Date       int64  `db:"date"`
	AdminEmail string `db:"admin_email"`
	Changes    string `db:"changes"` // JSON []answerChange
	FormID     int64  `db:"forms_id_fk"`
}

// nAnswerEdit - poprawka w raporcie odpowiedzi (nAnswerRow.Edits)
type nAnswerEdit struct {
	Date    int64          `json:"date"`
	Admin   string         `json:"admin"`
	Changes []answerChange `json:"changes"`
}

// answerEdits - poprawki administratorów przy zgłoszeniach formularza,
// od najnowszej: id zgłoszenia -> lista.
func answerEdits(db *DB, templID int64) map[int64][]nAnswerEdit {
	ll, err := db.FormEditLogGetForTmpl(templID)
	if err != nil {
		log.Printf("answerEdits: form %d: %v", templID, err)
	}
	out := map[int64][]nAnswerEdit{}
	for _, l := range ll {
		e := nAnswerEdit{Date: l.Date, Admin: l.AdminEmail}
		if err := json.Unmarshal([]byte(l.Changes), &e.Changes); err != nil {
			log.Printf("answerEdits: log %d: %v", l.ID, err)
		}
		out[l.FormID] = append(out[l.FormID], e)
	}
	return out
}

// adminAnswer - formularz z adresu (uprawnienia jak raport odpowiedzi) i jego
// zgłoszenie {fid}.
func adminAnswer(w http.ResponseWriter, r *http.Request, db *DB, cs *sessions.CookieStore, htmlErrors bool) (User, FormTemplate, Form, bool) {
	user, templ, ok := adminFormTemplate(w, r, db, cs, htmlErrors)
	if !ok {
		return user, templ, Form{}, false
	}
	fid, _ := strconv.ParseInt(mux.Vars(r)["fid"], 10, 64)
	f, err := db.FormGet(fid, templ.ID)
	if err != nil || f.UserID != user.ID {
		if htmlErrors {
			http.NotFound(w, r)
		} else {
			jsonMsg(w, http.StatusNotFound, map[string]string{"msg": "answer not found"})
		}
		return user, templ, f, false
	}
	return user, templ, f, true
}

func answersURL(templID, formID int64) string {
	return fmt.Sprintf("/admin/forms/%d/answers#a%d", templID, formID)
}

// FormAnswerEditPage - GET /admin/forms/{id}/answers/{fid}/edit
func FormAnswerEditPage(db *DB, cs *sessions.CookieStore) func(w http.ResponseWriter, r *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		user, templ, f, ok := adminAnswer(w, r, db, cs, true)
		if !ok {
			return
		}
		// pola formularza w jego języku (jak gość), napisy panelu - w języku panelu
		lang := formLang(templ)
		plang := PanelLang(r)
		defs, err := ParseFormDef(templ.Content.String)
		if err != nil {
			log.Printf("FormAnswerEditPage: form %d: %v", templ.ID, err)
		}
		who := strings.TrimSpace(f.Name.String + " " + f.Surname.String)
		if who == "" {
			who = f.Email.String
		}

		v := nFormPageVars{
			Lang:     lang,
			FormName: templ.Name,
			Rows:     BuildRenderRows(defs, templ.MoneyAmountFieldName.String),
			SendURL:  fmt.Sprintf("/api/forms/%d/answers/%d", templ.ID, f.ID),
			Open:     true,
			Currency: formCurrency(db, user, templ),
			Density:  DensityKey(templ.Density),
			// niepusty token włącza tryb poprawki (wpisane odpowiedzi, imiona
			// osób także przy odznaczonych polach); serwer go nie sprawdza
			EditToken: "admin",
			Prefill:   prefillJSON(db, defs, f.ID, templ.ID),
			Admin: &nAdminEdit{
				Note:     T(plang, "answers.edit_note", who, FormatDate(plang, f.CreatedDate)),
				Back:     answersURL(templ.ID, f.ID),
				BackL:    T(plang, "answers.edit_back"),
				Submit:   T(plang, "answers.edit_save"),
				CondNote: T(plang, "answers.edit_cond_note"),
			},
		}
		v.Head = guestHead(ParsePageHead(templ.PageHead), templ.Name, templ.Banner.String, user.URL, "")
		v.Title = T(plang, "answers.edit_title") + " – " + who
		for _, row := range v.Rows {
			for _, fl := range row.Fields {
				if fl.IsMoney {
					v.HasMoney = true
				}
			}
		}
		lists, counts := peopleLists(db, templ, defs)
		AttachPeopleLists(v.Rows, defs, lists, counts)
		guestRenderTheme(w, lang, templ.Theme, v, "tmpl/n_formpage.html", "tmpl/n_formfield.html")
	}
}

// nAdminEdit - napisy strony poprawki przez administratora (n_formpage.html)
type nAdminEdit struct {
	Note, Back, BackL, Submit string
	// CondNote - objaśnienie pól spoza warunków (n_formconds.js, tryb all)
	CondNote string
}

// FormAnswerEditAPI - POST /api/forms/{id}/answers/{fid}: zapis poprawki.
// Odpowiedź jak przy wysyłce gościa: {done: adres} albo {msg, field} z błędem.
func FormAnswerEditAPI(db *DB, cs *sessions.CookieStore) func(w http.ResponseWriter, r *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		user, templ, prev, ok := adminAnswer(w, r, db, cs, false)
		if !ok {
			return
		}
		lang := formLang(templ)
		body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
		if err != nil {
			jsonMsg(w, http.StatusBadRequest, map[string]string{"msg": err.Error()})
			return
		}
		var msg gformSendMsg
		if err := json.Unmarshal(body, &msg); err != nil {
			jsonMsg(w, http.StatusBadRequest, map[string]string{"msg": err.Error()})
			return
		}

		defs, err := ParseFormDef(templ.Content.String)
		if err != nil {
			log.Printf("FormAnswerEditAPI: form %d: %v", templ.ID, err)
		}
		// administrator może wypełnić pola i opcje spoza warunków (np. funkcję
		// innej klasy), więc nic nie czyścimy: ApplyConds liczy na kopii tylko
		// to, co jest wymagane (wymagane są pola, które gość by widział),
		// a poprawność wartości sprawdzamy we wszystkich polach
		guest := make([]FormAnswersJson, len(msg.Data))
		for i, d := range msg.Data {
			guest[i] = d
			guest[i].UserData = append([]string(nil), d.UserData...)
		}
		vis := ApplyConds(defs, guest)
		if bad := checkRequired(defs, vis, msg.Data); bad != "" {
			jsonMsg(w, http.StatusBadRequest, map[string]string{"msg": T(lang, "gform.err.missing", bad), "field": bad})
			return
		}
		all := make([]bool, len(defs))
		for i := range all {
			all[i] = true
		}
		if bad, why := checkValues(defs, all, msg.Data, templ.MoneyAmountFieldName.String, lang); bad != "" {
			jsonMsg(w, http.StatusBadRequest, map[string]string{"msg": bad + ": " + why, "field": bad})
			return
		}

		// nowy adres e-mail nie może należeć do innego zgłoszenia
		_, _, email := getBasicFields(msg.Data, "")
		email = strings.TrimSpace(email)
		if hasEmailField(msg.Data) && !strings.EqualFold(email, prev.Email.String) && email != "" {
			ff, err := db.FormGetAllByEmail(email, templ.ID, user.ID)
			if err != nil {
				log.Printf("FormAnswerEditAPI: e-mail check: %v", err)
			}
			for _, o := range ff {
				if o.ID != prev.ID {
					jsonMsg(w, http.StatusConflict, map[string]string{"msg": T(PanelLang(r), "answers.edit_email_used"), "field": ROLEEMAIL})
					return
				}
			}
		}

		changes := resubmitDiff(defs, prevAnswers(db, prev), msg.Data)
		done := answersURL(templ.ID, prev.ID)
		if len(changes) == 0 {
			jsonMsg(w, http.StatusOK, map[string]interface{}{"done": done})
			return
		}

		if _, _, _, err := SaveFormAnswers(db, user, templ, msg.Data, "", &prev); err != nil {
			log.Printf("FormAnswerEditAPI: %v", err)
			jsonMsg(w, http.StatusTeapot, map[string]string{"msg": T(lang, "gform.save_error")})
			return
		}
		if hasEmailField(msg.Data) && email != prev.Email.String {
			if err := db.FormModEmail(prev.ID, templ.ID, email); err != nil {
				log.Printf("FormAnswerEditAPI: e-mail of %d: %v", prev.ID, err)
			}
		}

		who := sessionAdmin(r, cs)
		if who == "" {
			who = user.Email
		}
		b, _ := json.Marshal(changes)
		if _, err := db.FormEditLogAdd(&FormEditLog{Date: nowUnix(), AdminEmail: who, Changes: string(b), FormID: prev.ID}); err != nil {
			log.Printf("FormAnswerEditAPI: log of %d: %v", prev.ID, err)
		}
		jsonMsg(w, http.StatusOK, map[string]interface{}{"done": done})
	}
}

// hasEmailField - w danych jest pole e-maila (formularz go ma)
func hasEmailField(data []FormAnswersJson) bool {
	for _, d := range data {
		if d.Name == ROLEEMAIL {
			return true
		}
	}
	return false
}
