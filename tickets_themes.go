package main

// Gotowe style biletu: "domyślny" (czarny na białym) i jasne tematy stron
// gościa (themes.go, scss/_themes.scss). Kliknięty w edytorze ustawia kolor
// biletu, kolor napisów i tło, a teksty, układ i krój napisów zostają.

// TicketTheme - styl biletu (JSON dla js/n_ticket.js)
type TicketTheme struct {
	Key    string   `json:"key"`
	Name   string   `json:"name"`
	Accent string   `json:"accent"`
	Ink    string   `json:"ink"`
	Bg     TicketBg `json:"bg"`
}

// ticketThemeDefault - zwykły bilet: czarne napisy, białe tło
const ticketThemeDefault = "domyslny"

var ticketThemes = []TicketTheme{
	{Key: ticketThemeDefault},
	{Key: "klasyczny", Accent: "#007bff", Ink: "#212529"},
	{Key: "pastel", Accent: "#3d6285", Ink: "#2c3440", Bg: TicketBg{Type: "grad", C1: "#ffffff", C2: "#e9f1f8", Dir: "h"}},
	{Key: "piasek", Accent: "#a0573a", Ink: "#3a3029", Bg: TicketBg{Type: "grad", C1: "#fffdfa", C2: "#f6ede3", Dir: "h"}},
	{Key: "szalwia", Accent: "#3e6b55", Ink: "#27332c", Bg: TicketBg{Type: "grad", C1: "#ffffff", C2: "#e6f1ea", Dir: "h"}},
	{Key: "macierz", Accent: "#e4005e", Ink: "#1f2933", Bg: TicketBg{Type: "grad", C1: "#ffffff", C2: "#fde8f0", Dir: "h"}},
	{Key: "pzko", Accent: "#c8102e", Ink: "#161616", Bg: TicketBg{Type: "grad", C1: "#ffffff", C2: "#fcf0f2", Dir: "h"}},
}

// TicketThemes - style z nazwami w języku panelu
func TicketThemes(lang string) []TicketTheme {
	out := make([]TicketTheme, len(ticketThemes))
	for i, t := range ticketThemes {
		if t.Key == ticketThemeDefault {
			t.Name = T(lang, "ticket.theme_default")
		} else {
			t.Name = ThemeName(lang, t.Key)
		}
		out[i] = t
	}
	return out
}
