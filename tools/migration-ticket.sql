-- Projekt biletu PDF imprezy (tickets.go, edytor /admin/events/{id}/ticket).
--
-- events.ticket - JSON TicketDesign: wysokość biletu, kolor akcentu, początek
-- nazwy plików i elementy (nazwa, data, tekst, miejsce, stół, sala, cena,
-- organizator, kod QR) z wielkością i miejscem na bilecie. Pusty = bilet
-- domyślny, z "Tekstem na bilecie" z maila dla gościa jak dotąd.
--
-- użycie: sqlite3 db.sql < tools/migration-ticket.sql

BEGIN;
ALTER TABLE events ADD COLUMN ticket TEXT NOT NULL DEFAULT '';
COMMIT;
