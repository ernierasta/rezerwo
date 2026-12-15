-- Historia poprawek zgłoszeń formularza przez administratora
-- (form_answer_edit.go): kto, kiedy i co zmienił (changes = JSON
-- [{label, old, new}]). Nowa tabela - stary program jej nie dotyka, więc
-- można uruchomić w każdej chwili przed restartem nowego.
--
-- użycie: sqlite3 db.sql < tools/migration-formeditlog.sql

BEGIN;
CREATE TABLE form_edit_log (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	date INTEGER NOT NULL,
	admin_email TEXT NOT NULL,
	changes TEXT NOT NULL,
	forms_id_fk INTEGER NOT NULL,
	FOREIGN KEY (forms_id_fk) REFERENCES forms(id) ON DELETE CASCADE
);
CREATE INDEX form_edit_log_form ON form_edit_log (forms_id_fk);
COMMIT;
