package main

import "testing"

func TestAccountRefs(t *testing.T) {
	text := `<p>{{.QRPayMail "Konto klubu"}}</p>{{.PayInfo "Konto klubu"}} {{.QRPay "Konto \"B\""}} {{.Name}} {{.PayIBAN "Konto klubu 2"}}`
	if !textUsesAccount(text, "Konto klubu") || !textUsesAccount(text, `Konto "B"`) || textUsesAccount(text, "Konto") {
		t.Fatal("textUsesAccount")
	}
	got, ok := renameAccountRefs(text, "Konto klubu", "Konto główne")
	want := `<p>{{.QRPayMail "Konto główne"}}</p>{{.PayInfo "Konto główne"}} {{.QRPay "Konto \"B\""}} {{.Name}} {{.PayIBAN "Konto klubu 2"}}`
	if !ok || got != want {
		t.Fatalf("renameAccountRefs:\n got %s\nwant %s", got, want)
	}
	if _, ok := renameAccountRefs(text, "Inne", "X"); ok {
		t.Fatal("renamed unrelated account")
	}
}

func TestAccountRefsRename(t *testing.T) {
	db := newTestDB(t)
	u1 := addUser(t, db, "a@example.com", "a")
	u2 := addUser(t, db, "b@example.com", "b")
	mail := func(uid int64) int64 {
		return must(t)(db.NotificationAdd(&Notification{Name: "m", Type: "mail", RelatedTo: "events", Text: `{{.QRPayMail "Konto"}}`, UserID: uid}))
	}
	m1, m2 := mail(u1), mail(u2)
	ev := addEvent(t, db, u1, "E")
	if _, err := db.DB.Exec(`UPDATE events SET ordered_note_text=$1 WHERE id=$2`, `{{.PayInfo "Konto"}}`, ev); err != nil {
		t.Fatal(err)
	}
	n, err := db.AccountRefsRename(u1, "Konto", "Nowe")
	if err != nil || n != 2 {
		t.Fatalf("AccountRefsRename = %d, %v; want 2", n, err)
	}
	for _, c := range []struct {
		q    string
		id   int64
		want string
	}{
		{`SELECT text FROM notifications WHERE id=$1`, m1, `{{.QRPayMail "Nowe"}}`},
		{`SELECT text FROM notifications WHERE id=$1`, m2, `{{.QRPayMail "Konto"}}`}, // inna organizacja
		{`SELECT ordered_note_text FROM events WHERE id=$1`, ev, `{{.PayInfo "Nowe"}}`},
	} {
		var got string
		if err := db.DB.Get(&got, c.q, c.id); err != nil || got != c.want {
			t.Errorf("%s %d = %q, %v; want %q", c.q, c.id, got, err, c.want)
		}
	}
}
