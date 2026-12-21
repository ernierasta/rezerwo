package main

// report_mail.go: maile wysyłane wprost z raportów (tabela rezerwacji
// i zgłoszenia formularza, js/n_compose.js).
//
//   - "Popraw i wyślij raz": treść maila z katalogu zmieniona tylko dla tej
//     wysyłki. Przychodzi w żądaniu wysyłki (nMailOnce) i nigdzie się nie
//     zapisuje - w logu zostaje ID maila, z którego powstała.
//   - "Nowy mail": zwykły mail katalogu, tworzy go MailCreateAPI.
//
// GET  .../reservations/mail?mail=8 i .../answers/mail?mail=8 - treść maila
//      i zmienne do edytora (bez mail= same zmienne),
// POST .../mail/preview - podgląd dla pierwszego z zaznaczonych.

import (
	"bytes"
	"errors"
	"fmt"
	"html/template"
	"log"
	"net/http"
	"path"
	"strconv"
	"strings"
	"text/template/parse"

	"github.com/gorilla/sessions"
)

// nMailOnce - treść maila tylko do tej wysyłki; bez Text idzie mail z katalogu.
type nMailOnce struct {
	Subject string  `json:"subject"`
	Text    *string `json:"text"`
	// nazwy plików z media/<org>/email/ rozdzielone ";" - nil: jak w katalogu
	Attachments *string `json:"attachments"`
	Images      *string `json:"images"`
}

// applyMailOnce podmienia treść maila w pamięci. Zwraca błąd dla admina
// (już przetłumaczony), gdy treści nie da się wysłać.
func applyMailOnce(r *http.Request, mail *Notification, o nMailOnce) error {
	if o.Text == nil {
		return nil
	}
	lang := PanelLang(r)
	subject, text := strings.TrimSpace(o.Subject), removeTrailingEmptyParagraphs(*o.Text)
	if subject == "" || text == "" {
		return errors.New(T(lang, "compose.empty"))
	}
	if err := checkMailTemplate(subject, text); err != nil {
		return fmt.Errorf("%s: %w", T(lang, "mail.template_error"), err)
	}
	// maile w katalogu pisze tylko zarządzający organizacją, a tę treść może
	// napisać też obsługa imprezy: bez dostępu do bazy i konta przez szablon
	if noOrg(r) {
		if err := checkMailRestricted(subject, text); err != nil {
			return fmt.Errorf("%s: %w", T(lang, "mail.template_error"), err)
		}
	}
	mail.Title = ToNS(subject)
	mail.Text = text
	if o.Attachments != nil {
		mail.AttachedFilesDelimited = ToNS(cleanFileList(*o.Attachments))
	}
	if o.Images != nil {
		mail.EmbeddedImgsDelimited = ToNS(cleanFileList(*o.Images))
	}
	return nil
}

// checkMailRestricted odrzuca akcje sięgające poza dane gościa: pola DB
// i User (metody bazy, hasło konta) oraz całą strukturę ({{.}}, {{$}}).
func checkMailRestricted(texts ...string) error {
	for _, s := range texts {
		t, err := template.New("mail").Parse(s)
		if err != nil {
			return err
		}
		for _, tt := range t.Templates() {
			if tt.Tree == nil {
				continue
			}
			if err := checkMailNode(tt.Tree.Root); err != nil {
				return err
			}
		}
	}
	return nil
}

func checkMailNode(n parse.Node) error {
	idents := func(names []string) error {
		for _, name := range names {
			if name == "DB" || name == "User" {
				return fmt.Errorf("{{%s}}", n)
			}
		}
		return nil
	}
	all := func(nodes ...parse.Node) error {
		for _, x := range nodes {
			if err := checkMailNode(x); err != nil {
				return err
			}
		}
		return nil
	}
	branch := func(b *parse.BranchNode) error {
		if err := all(b.Pipe, b.List); err != nil {
			return err
		}
		return checkMailNode(b.ElseList)
	}
	switch n := n.(type) {
	case *parse.ListNode:
		if n != nil {
			return all(n.Nodes...)
		}
	case *parse.PipeNode:
		if n != nil {
			for _, c := range n.Cmds {
				if err := all(c.Args...); err != nil {
					return err
				}
			}
		}
	case *parse.ActionNode:
		return checkMailNode(n.Pipe)
	case *parse.IfNode:
		return branch(&n.BranchNode)
	case *parse.RangeNode:
		return branch(&n.BranchNode)
	case *parse.WithNode:
		return branch(&n.BranchNode)
	case *parse.TemplateNode:
		return checkMailNode(n.Pipe)
	case *parse.DotNode:
		return fmt.Errorf("{{%s}}", n)
	case *parse.FieldNode:
		return idents(n.Ident)
	case *parse.VariableNode:
		if len(n.Ident) == 1 && n.Ident[0] == "$" {
			return fmt.Errorf("{{%s}}", n)
		}
		return idents(n.Ident)
	case *parse.ChainNode:
		if err := idents(n.Field); err != nil {
			return err
		}
		return checkMailNode(n.Node)
	}
	return nil
}

// orderRecipients grupuje rezerwacje po adresie e-mail klienta (jeden mail na
// adres), w kolejności zaznaczenia.
func orderRecipients(db *DB, event Event, ids []int64) ([]string, map[string][]ReservationFull) {
	byEmail := map[string][]ReservationFull{}
	order := []string{}
	for _, id := range ids {
		rf, err := db.ReservationFullGetByID(id, event.ID)
		if err != nil {
			log.Printf("orderRecipients: reservation %d: %v", id, err)
			continue
		}
		email := rf.CustEmail.String
		if email == "" {
			continue
		}
		if _, seen := byEmail[email]; !seen {
			order = append(order, email)
		}
		byEmail[email] = append(byEmail[email], rf)
	}
	return order, byEmail
}

// renderOrderPreview - temat i treść maila dla zamówienia, bez biletów PDF
// (pdf: byłyby w załączniku). W odróżnieniu od wysyłki zgłasza błędy szablonu.
func renderOrderPreview(db *DB, user User, event Event, mail Notification, frs []ReservationFull) (subject, text string, pdf bool, err error) {
	of := orderFuncsFromReservations(db, user, event, frs)
	of.Preview = true
	subject, text, err = renderSampleMail(of, nMailPreviewMsg{Subject: mail.Title.String, Text: mail.Text})
	return subject, text, of.PDFAttached, err
}

// renderAnswerPreview - jak renderOrderPreview, dla zgłoszenia formularza.
func renderAnswerPreview(db *DB, user User, templ FormTemplate, form Form, mail Notification) (string, string, error) {
	if err := checkMailTemplate(mail.Title.String, mail.Text); err != nil {
		return "", "", err
	}
	ff := &FormFuncs{DB: db, User: user, Template: templ, FormID: form.ID, NameSurname: form.Surname.String + "_" + form.Name.String}
	t, err := parseFormMail("preview", mail.Text)
	if err != nil {
		return "", "", err
	}
	var buf bytes.Buffer
	if err := t.Execute(&buf, ff); err != nil {
		return "", "", err
	}
	// kody QR są w mailu obrazkami cid:, w podglądzie zwykłym adresem
	text := buf.String()
	for _, p := range ff.EmbeddedImgs {
		text = strings.ReplaceAll(text, `"cid:`+template.HTMLEscapeString(path.Base(p))+`"`, `"/`+template.HTMLEscapeString(p)+`"`)
	}
	return formMailSubject(form.Name.String, form.Surname.String, mail.Title.String, form.ID, user, templ, db), text, nil
}

// writeMailSource - odpowiedź dla okna edycji maila: zmienne do wstawiania
// i (z ?mail=ID) treść maila z katalogu.
func writeMailSource(w http.ResponseWriter, r *http.Request, db *DB, user User, vars []mailVar, related string) {
	resp := map[string]interface{}{"vars": vars, "accounts": accountNames(db, user)}
	if q := r.URL.Query().Get("mail"); q != "" {
		id, _ := strconv.ParseInt(q, 10, 64)
		mail, err := reportMail(db, user, id, related)
		if err != nil {
			jsonMsg(w, http.StatusNotFound, map[string]string{"msg": "mail template not found"})
			return
		}
		resp["mail"] = nMailSource{
			ID: mail.ID, Name: mail.Name, RelatedTo: mail.RelatedTo, Subject: mail.Title.String, Text: mail.Text,
			Attachments: mail.AttachedFilesDelimited.String, Images: mail.EmbeddedImgsDelimited.String,
		}
	}
	jsonMsg(w, http.StatusOK, resp)
}

// reportMail - mail organizacji, który wolno wysłać z raportu imprezy
// ("events") albo formularza ("forms").
func reportMail(db *DB, user User, id int64, related string) (Notification, error) {
	mail, err := db.NotificationGetByID(id, user.ID)
	if err == nil && (mail.RelatedTo == "events") != (related == "events") {
		err = fmt.Errorf("mail %d is for %s", id, mail.RelatedTo)
	}
	return mail, err
}

func writeReportPreview(w http.ResponseWriter, r *http.Request, mail Notification, to, subject, text string, pdf bool, err error) {
	lang := PanelLang(r)
	if err != nil {
		jsonMsg(w, http.StatusBadRequest, map[string]string{"msg": T(lang, "mail.template_error") + ": " + err.Error()})
		return
	}
	files := []string{}
	if s := mail.AttachedFilesDelimited.String; s != "" {
		files = strings.Split(s, ";")
	}
	if pdf {
		files = append(files, T(lang, "mail.pdf_tickets"))
	}
	jsonMsg(w, http.StatusOK, map[string]interface{}{"subject": subject, "html": text, "files": files, "to": to})
}

// ReservationsMailSourceAPI - GET /api/events/{id}/reservations/mail
func ReservationsMailSourceAPI(db *DB, cs *sessions.CookieStore) func(w http.ResponseWriter, r *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		user, _, ok := adminEvent(w, r, db, cs)
		if !ok {
			return
		}
		writeMailSource(w, r, db, user, eventMailVars, "events")
	}
}

// ReservationsMailPreviewAPI - POST /api/events/{id}/reservations/mail/preview
func ReservationsMailPreviewAPI(db *DB, cs *sessions.CookieStore) func(w http.ResponseWriter, r *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		user, event, ok := adminEvent(w, r, db, cs)
		if !ok {
			return
		}
		m, ok := decodeIDs(w, r)
		if !ok {
			return
		}
		var mail Notification // nowy mail nie ma jeszcze ID - cała treść w żądaniu
		if err := applyMailOnce(r, &mail, m.nMailOnce); err != nil {
			jsonMsg(w, http.StatusBadRequest, map[string]string{"msg": err.Error()})
			return
		}
		order, byEmail := orderRecipients(db, event, m.IDs)
		if len(order) == 0 {
			jsonMsg(w, http.StatusBadRequest, map[string]string{"msg": T(PanelLang(r), "compose.no_recipients")})
			return
		}
		subject, text, pdf, err := renderOrderPreview(db, user, event, mail, byEmail[order[0]])
		writeReportPreview(w, r, mail, order[0], subject, text, pdf, err)
	}
}

// AnswersMailSourceAPI - GET /api/forms/{id}/answers/mail
func AnswersMailSourceAPI(db *DB, cs *sessions.CookieStore) func(w http.ResponseWriter, r *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		user, templ, ok := adminFormTemplate(w, r, db, cs, false)
		if !ok {
			return
		}
		writeMailSource(w, r, db, user, formMailVars(templ), "forms")
	}
}

// AnswersMailPreviewAPI - POST /api/forms/{id}/answers/mail/preview
func AnswersMailPreviewAPI(db *DB, cs *sessions.CookieStore) func(w http.ResponseWriter, r *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		user, templ, ok := adminFormTemplate(w, r, db, cs, false)
		if !ok {
			return
		}
		m, ok := decodeIDs(w, r)
		if !ok {
			return
		}
		var mail Notification
		if err := applyMailOnce(r, &mail, m.nMailOnce); err != nil {
			jsonMsg(w, http.StatusBadRequest, map[string]string{"msg": err.Error()})
			return
		}
		for _, id := range m.IDs {
			form, err := db.FormGet(id, templ.ID)
			if err != nil || form.Email.String == "" {
				continue
			}
			subject, text, err := renderAnswerPreview(db, user, templ, form, mail)
			writeReportPreview(w, r, mail, form.Email.String, subject, text, false, err)
			return
		}
		jsonMsg(w, http.StatusBadRequest, map[string]string{"msg": T(PanelLang(r), "compose.no_recipients")})
	}
}
