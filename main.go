package main

import (
	"database/sql"
	"encoding/json"
	"log"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/gorilla/mux"
	"github.com/gorilla/sessions"
	"github.com/microcosm-cc/bluemonday"
)

const (
	AUTHCOOKIE        = "auth"
	MEDIAROOT         = "media"
	MEDIAEMAILSUBDIR  = "email"
	MEDIAQRCODESUBDIR = "qrcode"
)

func main() {
	conf := SettingsNew()
	conf.Read("config.toml")

	cookieStore := sessions.NewCookieStore(conf.AuthenticationKey, conf.EncryptionKey)
	SetSuperAdmins(conf.SuperAdmins)
	SetSignKey(conf.AuthenticationKey)          // linki podziękowania/poprawiania przeżyją restart
	cookieStore.Options = sessionOptions(false) // 2 godziny, patrz auth.go

	mailConf := MailConfig{Server: conf.MailServer, Port: int(conf.MailPort), From: conf.MailFrom, User: conf.MailUser, Pass: conf.MailPass, IgnoreCert: conf.MailIgnoreCert}

	db := initDB()
	defer db.Close()
	HashPlainPasswords(db)

	StartMarkedCleanup(db)
	StartGeneratedCleanup(MEDIAROOT)

	if err := LoadLocales(); err != nil {
		log.Fatalf("can not load interface translations: %v", err)
	}

	rtr := mux.NewRouter()
	// nowy panel (redesign): strony z ID w adresie, do zakładek i nowej karty
	rtr.HandleFunc("/admin", AdminStartPage(db, cookieStore))
	rtr.Handle("/admin/start", http.RedirectHandler("/admin", http.StatusFound))
	rtr.HandleFunc("/admin/events/{id:[0-9]+}", EventPage(db, cookieStore))
	rtr.HandleFunc("/api/events", EventCreateAPI(db, cookieStore))
	rtr.HandleFunc("/api/events/{id:[0-9]+}", EventDeleteAPI(db, cookieStore)).Methods("DELETE")
	rtr.HandleFunc("/api/events/{id:[0-9]+}/qr.{ext:png|svg}", EventQRAPI(db, cookieStore)).Methods("GET")
	rtr.HandleFunc("/api/events/{id:[0-9]+}/section", EventSectionSave(db, cookieStore))
	rtr.HandleFunc("/admin/events/{id:[0-9]+}/reservations", ReservationsPage(db, cookieStore))
	rtr.HandleFunc("/admin/events/{id:[0-9]+}/ticket", TicketPage(db, cookieStore))
	rtr.HandleFunc("/api/events/{id:[0-9]+}/ticket", TicketSaveAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/events/{id:[0-9]+}/ticket/preview", TicketPreviewAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/events/{id:[0-9]+}/ticket/sample.pdf", TicketSampleAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/events/{id:[0-9]+}/ticket/mail", TicketMailAPI(db, cookieStore)).Methods("POST")
	// skaner biletów przy wejściu (ticket_scan.go), aplikacja PWA pod /admin/scan/
	rtr.Handle("/admin/scan", http.RedirectHandler("/admin/scan/", http.StatusFound))
	rtr.HandleFunc("/admin/scan/", ScanListPage(db, cookieStore))
	rtr.HandleFunc("/admin/scan/{id:[0-9]+}", ScanPage(db, cookieStore))
	rtr.HandleFunc("/admin/scan/manifest.webmanifest", ScanManifest)
	rtr.HandleFunc("/admin/scan/sw.js", ScanSW)
	rtr.HandleFunc("/api/events/{id:[0-9]+}/scan", ScanAPI(db, cookieStore)).Methods("GET", "POST")
	rtr.HandleFunc("/admin/events/{id:[0-9]+}/rooms/{roomid:[0-9]+}", RoomDesignerPage(db, cookieStore))
	rtr.HandleFunc("/admin/rooms/{roomid:[0-9]+}", RoomDesignerPage(db, cookieStore))
	rtr.HandleFunc("/api/events/{id:[0-9]+}/reservations", ReservationsListAPI(db, cookieStore)).Methods("GET")
	rtr.HandleFunc("/api/events/{id:[0-9]+}/reservations", ReservationsDeleteAPI(db, cookieStore)).Methods("DELETE")
	rtr.HandleFunc("/api/events/{id:[0-9]+}/reservations.csv", ReservationsCSVAPI(db, cookieStore))
	rtr.HandleFunc("/api/events/{id:[0-9]+}/report.csv", EventReportCSVAPI(db, cookieStore))
	rtr.HandleFunc("/api/events/{id:[0-9]+}/addons", EventAddonsCreateAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/events/{id:[0-9]+}/addons.csv", EventAddonsCSVAPI(db, cookieStore))
	rtr.HandleFunc("/api/events/{id:[0-9]+}/orders/{oid:[0-9]+}/items", OrderItemAddAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/events/{id:[0-9]+}/orders/{oid:[0-9]+}/items/{iid:[0-9]+}/status", OrderItemStatusAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/events/{id:[0-9]+}/orders/{oid:[0-9]+}/items/{iid:[0-9]+}", OrderItemDeleteAPI(db, cookieStore)).Methods("DELETE")
	rtr.HandleFunc("/api/events/{id:[0-9]+}/reservations/status", ReservationsStatusAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/events/{id:[0-9]+}/reservations/history", ReservationsHistoryAPI(db, cookieStore)).Methods("GET")
	rtr.HandleFunc("/api/events/{id:[0-9]+}/reservations/vip", ReservationsVipAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/events/{id:[0-9]+}/reservations/notes", ReservationNotesAPI(db, cookieStore)).Methods("PATCH")
	rtr.HandleFunc("/api/events/{id:[0-9]+}/reservations/mail", ReservationsMailAPI(db, mailConf, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/events/{id:[0-9]+}/reservations/mail", ReservationsMailSourceAPI(db, cookieStore)).Methods("GET")
	rtr.HandleFunc("/api/events/{id:[0-9]+}/reservations/mail/preview", ReservationsMailPreviewAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/admin/catalogs", CatalogsPage(db, cookieStore))
	rtr.HandleFunc("/admin/help", HelpPage(db, cookieStore))
	rtr.HandleFunc("/admin/help/{slug:[a-z0-9-]+}", HelpVideoPage(db, cookieStore))
	rtr.HandleFunc("/admin/mails/{id:[0-9]+}", MailPage(db, cookieStore))
	rtr.HandleFunc("/admin/accounts/{id:[0-9]+}", AccountPage(db, cookieStore))
	rtr.HandleFunc("/api/mails", MailCreateAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/mails/{id:[0-9]+}", MailSaveAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/mails/{id:[0-9]+}", MailDeleteAPI(db, cookieStore)).Methods("DELETE")
	rtr.HandleFunc("/api/mails/sources", MailSourcesAPI(db, cookieStore)).Methods("GET")
	rtr.HandleFunc("/api/mails/preview", MailSourcePreviewAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/media/banners", BannerFilesAPI(db, cookieStore)).Methods("GET", "POST")
	rtr.HandleFunc("/api/mails/{id:[0-9]+}/preview", MailPreviewAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/mails/{id:[0-9]+}/test", MailTestAPI(db, mailConf, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/accounts", AccountCreateAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/accounts/sources", AccountSourcesAPI(db, cookieStore)).Methods("GET")
	rtr.HandleFunc("/api/rooms", RoomCreateAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/rooms/sources", RoomSourcesAPI(db, cookieStore)).Methods("GET")
	rtr.HandleFunc("/api/rooms/{id:[0-9]+}", RoomDeleteAPI(db, cookieStore)).Methods("DELETE")
	rtr.HandleFunc("/api/accounts/{id:[0-9]+}", AccountSaveAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/accounts/{id:[0-9]+}", AccountDeleteAPI(db, cookieStore)).Methods("DELETE")
	rtr.HandleFunc("/admin/managers", ManagersPage(db, cookieStore))
	rtr.HandleFunc("/admin/super", SuperPage(db, cookieStore))
	rtr.HandleFunc("/api/super/orgs", SuperOrgCreateAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/super/orgs/{id:[0-9]+}", SuperOrgSaveAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/super/orgs/{id:[0-9]+}/login", SuperLoginAsAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/admin/super/return", SuperReturn(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/org/altemail", OrgAltEmailAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/managers", ManagerCreateAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/managers/{id:[0-9]+}", ManagerSaveAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/managers/{id:[0-9]+}", ManagerDeleteAPI(db, cookieStore)).Methods("DELETE")
	rtr.HandleFunc("/admin/forms/{id:[0-9]+}", FormPage(db, cookieStore))
	rtr.HandleFunc("/admin/forms/{id:[0-9]+}/answers", AnswersPage(db, cookieStore))
	rtr.HandleFunc("/admin/forms/{id:[0-9]+}/answers/{fid:[0-9]+}/edit", FormAnswerEditPage(db, cookieStore))
	rtr.HandleFunc("/admin/forms/{id:[0-9]+}/fields", FormFieldsPage(db, cookieStore))
	rtr.HandleFunc("/admin/forms/{id:[0-9]+}/fill", FormFillPage(db, cookieStore))
	rtr.HandleFunc("/api/forms/{id:[0-9]+}/fill", FormFillAPI(db, mailConf, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/forms/{id:[0-9]+}/fill/people", FormFillPeopleAPI(db, cookieStore)).Methods("GET")
	rtr.HandleFunc("/api/forms/{id:[0-9]+}/contacts", FormContactDelAPI(db, cookieStore)).Methods("DELETE")
	rtr.HandleFunc("/api/contacts/{id:[0-9]+}", ContactSaveAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/contacts/{id:[0-9]+}", ContactDelAPI(db, cookieStore)).Methods("DELETE")
	rtr.HandleFunc("/api/forms/{id:[0-9]+}/fields", FormFieldsSaveAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/forms", FormCreateAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/forms/url", FormURLSuggestAPI(db, cookieStore)).Methods("GET")
	rtr.HandleFunc("/api/forms/{id:[0-9]+}/infopanel", FormPanelPreviewAPI(db, cookieStore)).Methods("GET")
	rtr.HandleFunc("/api/forms/{id:[0-9]+}/maildraft", FormMailDraftAPI(db, cookieStore)).Methods("GET")
	rtr.HandleFunc("/api/forms/{id:[0-9]+}", FormDeleteAPI(db, cookieStore)).Methods("DELETE")
	rtr.HandleFunc("/api/forms/{id:[0-9]+}/qr.{ext:png|svg}", FormQRAPI(db, cookieStore)).Methods("GET")
	rtr.HandleFunc("/api/forms/{id:[0-9]+}/section", FormSectionSave(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/forms/{id:[0-9]+}/answers", AnswersListAPI(db, cookieStore)).Methods("GET")
	rtr.HandleFunc("/api/forms/{id:[0-9]+}/answers", AnswersDeleteAPI(db, cookieStore)).Methods("DELETE")
	rtr.HandleFunc("/api/forms/{id:[0-9]+}/answers/{fid:[0-9]+}", FormAnswerEditAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/forms/{id:[0-9]+}/answers.csv", AnswersCSVAPI(db, cookieStore))
	rtr.HandleFunc("/api/forms/{id:[0-9]+}/answers/status", AnswersStatusAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/forms/{id:[0-9]+}/answers/mail", AnswersMailAPI(db, mailConf, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/forms/{id:[0-9]+}/answers/mail", AnswersMailSourceAPI(db, cookieStore)).Methods("GET")
	rtr.HandleFunc("/api/forms/{id:[0-9]+}/answers/mail/preview", AnswersMailPreviewAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/admin/pages/{id:[0-9]+}", LinkPagePage(db, cookieStore))
	rtr.HandleFunc("/api/pages", LinkPageCreateAPI(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/pages/{id:[0-9]+}", LinkPageDeleteAPI(db, cookieStore)).Methods("DELETE")
	rtr.HandleFunc("/api/pages/{id:[0-9]+}/section", LinkPageSectionSave(db, cookieStore)).Methods("POST")
	rtr.HandleFunc("/api/pages/{id:[0-9]+}/qr.{ext:png|svg}", LinkPageQRAPI(db, cookieStore)).Methods("GET")
	rtr.HandleFunc("/locales/{file}", LocalesJSONHandler())

	// strony dla gości
	rtr.HandleFunc("/res/{user}", GuestReservationPage(db, cookieStore))
	rtr.HandleFunc("/res/{user}/live", GuestRoomLiveAPI(db, cookieStore)).Methods("GET")
	rtr.HandleFunc("/order", GuestOrderPage(db, cookieStore))
	rtr.HandleFunc("/p/{userurl}/{pageurl}", GuestLinkPage(db, cookieStore))
	rtr.HandleFunc("/form/{userurl}/{formurl}", GuestFormPage(db, cookieStore))
	rtr.HandleFunc("/form/{userurl}/{formurl}/send", GuestFormSendAPI(db, mailConf)).Methods("POST")
	rtr.HandleFunc("/form/{userurl}/{formurl}/live", GuestFormLiveAPI(db, cookieStore)).Methods("GET")
	rtr.HandleFunc("/form/{userurl}/{formurl}/done", GuestFormDonePage(db))
	rtr.HandleFunc("/", AboutHTML(db))

	handleStatic("js")
	handleStatic("css")
	handleStatic("img")
	handleStatic(HELPDIR) // filmy instruktażowe (help.go)
	handleStatic("media") //user data
	http.Handle("/", rtr)
	http.HandleFunc("/order/status", ReservationOrderStatusHTML(db, mailConf))
	http.HandleFunc("/admin/login", AdminLoginHTML())
	http.HandleFunc("/admin/logout", AdminLogout(cookieStore))
	http.HandleFunc("/admin/devlogin", DevLogin(db, cookieStore))
	http.HandleFunc("/admin/lang", SetPanelLangHandler(db, cookieStore))
	http.HandleFunc("/api/login", LoginAPI(db, cookieStore))
	http.HandleFunc("/api/room", DesignerSetRoomSize(db, cookieStore))
	http.HandleFunc("/api/eventcopyinfo", EventCopyInfoAPI(db, cookieStore))
	http.HandleFunc("/api/eventcopy", EventCopyAPI(db, cookieStore))
	http.HandleFunc("/api/furnit", DesignerMoveObject(db, cookieStore))
	http.HandleFunc("/api/furdel", DesignerDeleteObject(db, cookieStore))
	http.HandleFunc("/api/ordercancel", OrderCancel(db))
	http.HandleFunc("/api/renumber", DesignerRenumberType(db, cookieStore))

	// REZERWO_ADDR allows running second (test) instance next to the default one
	addr := ":3002"
	if a := os.Getenv("REZERWO_ADDR"); a != "" {
		addr = a
	}
	log.Fatal(http.ListenAndServe(addr, nil))
}

func initDB() *DB {
	db := DBInit("db.sql")
	db.MustConnect()
	log.Printf("connected to database ...")
	return db
}

func handleStatic(dir string) {
	fs := http.FileServer(noDirFS{http.Dir(dir)})
	http.Handle("/"+dir+"/", http.StripPrefix("/"+dir+"/", fs))
}

// noDirFS ukrywa katalogi: bez tego /media/<org>/qrcode/ i .../pdf/ pokazywały
// każdemu listę plików z nazwiskami gości (kody QR, bilety).
type noDirFS struct{ fs http.FileSystem }

func (n noDirFS) Open(name string) (http.File, error) {
	f, err := n.fs.Open(name)
	if err != nil {
		return nil, err
	}
	if st, err := f.Stat(); err != nil || st.IsDir() {
		f.Close()
		return nil, os.ErrNotExist
	}
	return f, nil
}

// reallyEmpty - "" gdy w HTML nie ma żadnego tekstu (same puste akapity edytora)
func reallyEmpty(s string) string {
	if bluemonday.StripTagsPolicy().Sanitize(s) == "" {
		return ""
	}
	return s
}

func ErrorHTML(errorTitle, errorText, lang string, w http.ResponseWriter, r *http.Request) {
	errorHTML(w, http.StatusOK, errorTitle, errorText, lang)
}

// ErrorHTMLNotFound - ta sama strona błędu, ale z kodem 404. Dla adresów,
// pod których nic nie ma (zepsuty link do organizacji), żeby były widoczne
// w logach i w statystykach, a nie chodziły jako zwykłe 200.
func ErrorHTMLNotFound(errorTitle, errorText, lang string, w http.ResponseWriter, r *http.Request) {
	errorHTML(w, http.StatusNotFound, errorTitle, errorText, lang)
}

func errorHTML(w http.ResponseWriter, status int, errorTitle, errorText, lang string) {
	w.WriteHeader(status)
	guestRender(w, KnownLang(lang), nErrorVars{Title: errorTitle, Text: errorText, Back: true}, "tmpl/n_error.html")
}

// jsonMsg writes v as JSON response with given status code
func jsonMsg(w http.ResponseWriter, status int, v interface{}) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(v); err != nil {
		log.Printf("jsonMsg: error encoding response, %v", err)
	}
}

// ToNS, ToNI - pusty napis i zero zapisujemy w bazie jako NULL
func ToNS(s string) sql.NullString {
	return sql.NullString{String: s, Valid: s != ""}
}

func ToNI(i int64) sql.NullInt64 {
	return sql.NullInt64{Int64: i, Valid: i != 0}
}

func ToNB(b bool) sql.NullBool {
	return sql.NullBool{Bool: b, Valid: true}
}

func ToDate(unix int64) string {
	t := time.Unix(unix, 0)
	return t.Format("2006-01-02")
}

// ToUnix - data "2006-01-02" z formularza panelu (UTC)
func ToUnix(s string) (int64, error) {
	t, err := time.Parse("2006-01-02", s)
	if err != nil {
		return -1, err
	}
	return t.Unix(), nil
}

// removeTrailingEmptyParagraphs removes empty nonsense added by quill editor.
// this functions should run on all quills outputs!
func removeTrailingEmptyParagraphs(html string) string {
	const trailing = "<p><br></p>"
	html = strings.TrimSpace(html) // optional: remove leading/trailing whitespace
	for strings.HasSuffix(html, trailing) {
		html = strings.TrimSuffix(html, trailing)
	}
	// Re-trim space if needed after removal
	return strings.TrimSpace(html)
}
