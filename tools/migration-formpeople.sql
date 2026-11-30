-- Imiona i nazwiska osób przy polu liczbowym z listą zapisanych
-- (people_list.go): gość deklaruje np. 2 osoby do przygotowania sali
-- i może podać, kto to jest. Liczba zostaje w formanswers (sumy, maile,
-- cele bez zmian), tu są tylko imiona: idx 0 = pierwsza osoba (pusta =
-- sam zgłaszający), 1.. = kolejne; zapisujemy tylko wpisane.
--
-- Nowa tabela, stary program jej nie dotyka - można uruchomić przed
-- restartem albo po nim.
--
-- użycie: sqlite3 db.sql < tools/migration-formpeople.sql

BEGIN;
CREATE TABLE IF NOT EXISTS formpeople (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	forms_id_fk INTEGER NOT NULL REFERENCES forms(id),
	formfields_id_fk INTEGER NOT NULL REFERENCES formfields(id),
	idx INTEGER NOT NULL,
	name TEXT NOT NULL,
	UNIQUE(forms_id_fk, formfields_id_fk, idx)
);
COMMIT;
