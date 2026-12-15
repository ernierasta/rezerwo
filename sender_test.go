package main

import "testing"

// alt_email organizacji może mieć nazwę nadawcy ("Nazwa <adres>"), jak w
// produkcyjnych danych - zapis w superadminie/managerach nie może tego odrzucać.
func TestValidSender(t *testing.T) {
	for _, s := range []string{"a@b.cz", "Macierz Szkolna w Bystrzycy <bystrzyca@macierz.cz>", "Macierz Szkolna Wędrynia <wedrynia@macierz.cz>", `"Rezervace, X" <x@zori.cz>`} {
		if !validSender(s) {
			t.Errorf("validSender(%q) = false", s)
		}
	}
	for _, s := range []string{"", "x", "<a@b.cz>", "Name <a@b>", "a@b.cz, c@d.cz", "Name <a@b.cz> x"} {
		if validSender(s) {
			t.Errorf("validSender(%q) = true", s)
		}
	}
}
