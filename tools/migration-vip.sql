-- Bilety VIP (vip.go): miejsce za darmo dla sponsora.
--
-- reservations.vip: 1 = miejsce VIP (cena 0), ustawia gość polem "Bilety VIP"
-- w formularzu zamówienia, a potem admin w raporcie rezerwacji.
-- vip_log: każda zmiana VIP miejsca z ceną przed i po, żeby wiedzieć, komu
-- oddać pieniądze / kto ma dopłacić i do kogo wysłać nowy mail z kodem QR
-- (mailed_date NULL = gość jeszcze nie dostał maila po tej zmianie).
--
-- użycie: sqlite3 db.sql < tools/migration-vip.sql

BEGIN;
ALTER TABLE reservations ADD COLUMN vip INTEGER NOT NULL DEFAULT 0;
CREATE TABLE vip_log (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	date INTEGER NOT NULL,
	vip INTEGER NOT NULL,                 -- 1 = miejsce stało się VIP, 0 = przestało
	price_before INTEGER NOT NULL,
	price_after INTEGER NOT NULL,
	was_payed INTEGER NOT NULL DEFAULT 0, -- miejsce było już zapłacone
	admin_email TEXT,                     -- pusto = gość przy zamówieniu
	mailed_date INTEGER,                  -- kiedy gość dostał mail po zmianie
	reservations_id_fk INTEGER NOT NULL,
	orders_id_fk INTEGER,
	FOREIGN KEY (reservations_id_fk) REFERENCES reservations(id) ON DELETE CASCADE
);
CREATE INDEX vip_log_res ON vip_log (reservations_id_fk);
COMMIT;
