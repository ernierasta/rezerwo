package main

// account_refs.go: maile i teksty imprez odwołują się do konta bankowego po
// nazwie ({{.QRPayMail "Konto klubu"}}, {{.PayInfo "Konto klubu"}}). Strona
// konta pokazuje więc także maile, które go używają, a zmiana nazwy konta
// poprawia te odwołania - inaczej kod QR w mailach po cichu by zniknął.

import (
	"regexp"
	"strconv"
)

// accountRefRE - akcja szablonu z nazwą konta: grupa 1 = początek akcji
// z kodem, grupa 2 = nazwa w cudzysłowie (jak z %q / strconv.Quote).
var accountRefRE = regexp.MustCompile(`(\{\{-?\s*\.(?:QRPay|QRPayMail|PayInfo|PayAccount|PayIBAN|PayVS|PayMessage)\s+)("(?:[^"\\]|\\.)*")`)

// textUsesAccount - czy tekst szablonu odwołuje się do konta name.
func textUsesAccount(text, name string) bool {
	for _, m := range accountRefRE.FindAllStringSubmatch(text, -1) {
		if s, err := strconv.Unquote(m[2]); err == nil && s == name {
			return true
		}
	}
	return false
}

// renameAccountRefs - odwołania do konta oldName przepisane na newName.
func renameAccountRefs(text, oldName, newName string) (string, bool) {
	changed := false
	out := accountRefRE.ReplaceAllStringFunc(text, func(s string) string {
		m := accountRefRE.FindStringSubmatch(s)
		if n, err := strconv.Unquote(m[2]); err != nil || n != oldName {
			return s
		}
		changed = true
		return m[1] + strconv.Quote(newName)
	})
	return out, changed
}

// AccountRefsRename przepisuje nazwę konta w mailach organizacji i w tekstach
// "Po zamówieniu" jej imprez. Zwraca liczbę zmienionych tekstów.
func (db *DB) AccountRefsRename(userID int64, oldName, newName string) (int, error) {
	if oldName == newName {
		return 0, nil
	}
	tx, err := db.DB.Beginx()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	n := 0
	type row struct {
		ID   int64  `db:"id"`
		Text string `db:"text"`
	}
	for _, q := range []struct{ sel, upd string }{
		{`SELECT id, text FROM notifications WHERE users_id_fk=$1`, `UPDATE notifications SET text=$1 WHERE id=$2`},
		{`SELECT id, ordered_note_text AS text FROM events WHERE users_id_fk=$1`, `UPDATE events SET ordered_note_text=$1 WHERE id=$2`},
	} {
		var rows []row
		if err := tx.Select(&rows, q.sel, userID); err != nil {
			return 0, err
		}
		for _, r := range rows {
			if t, ok := renameAccountRefs(r.Text, oldName, newName); ok {
				if _, err := tx.Exec(q.upd, t, r.ID); err != nil {
					return 0, err
				}
				n++
			}
		}
	}
	return n, tx.Commit()
}
