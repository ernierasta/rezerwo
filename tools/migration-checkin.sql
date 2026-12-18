-- Skaner biletów przy wejściu (ticket_scan.go).
--
-- reservations.checked_in: kiedy gość z tym miejscem wszedł (unix), NULL =
-- jeszcze nie. Kolumna w samej rezerwacji, żeby usunięcie albo zwolnienie
-- miejsca kasowało też wejście.
--
-- użycie: sqlite3 db.sql < tools/migration-checkin.sql

BEGIN;
ALTER TABLE reservations ADD COLUMN checked_in INTEGER;
COMMIT;
