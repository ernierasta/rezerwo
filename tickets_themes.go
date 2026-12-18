package main

// Gotowe style biletu w kolorach tematów stron gościa (themes.go,
// scss/_themes.scss): kliknięty w edytorze ustawia kolor biletu, kolor
// napisów i tło, a teksty, układ i krój napisów zostają.

// TicketTheme - styl biletu (JSON dla js/n_ticket.js)
type TicketTheme struct {
	Key    string   `json:"key"`
	Name   string   `json:"name"`
	Dark   bool     `json:"dark"`
	Accent string   `json:"accent"`
	Ink    string   `json:"ink"`
	Bg     TicketBg `json:"bg"`
}

var ticketThemes = []TicketTheme{
	{Key: "klasyczny", Accent: "#007bff", Ink: "#212529"},
	{Key: "pastel", Accent: "#3d6285", Ink: "#2c3440", Bg: TicketBg{Type: "grad", C1: "#ffffff", C2: "#e9f1f8", Dir: "h"}},
	{Key: "piasek", Accent: "#a0573a", Ink: "#3a3029", Bg: TicketBg{Type: "grad", C1: "#fffdfa", C2: "#f6ede3", Dir: "h"}},
	{Key: "szalwia", Accent: "#3e6b55", Ink: "#27332c", Bg: TicketBg{Type: "grad", C1: "#ffffff", C2: "#e6f1ea", Dir: "h"}},
	{Key: "macierz", Accent: "#e4005e", Ink: "#1f2933", Bg: TicketBg{Type: "grad", C1: "#ffffff", C2: "#fde8f0", Dir: "h"}},
	{Key: "pzko", Accent: "#c8102e", Ink: "#161616", Bg: TicketBg{Type: "grad", C1: "#ffffff", C2: "#fcf0f2", Dir: "h"}},
	{Key: "noc", Dark: true, Accent: "#8db8e0", Ink: "#e3e9f0", Bg: TicketBg{Type: "grad", C1: "#1c2530", C2: "#141b24", Dir: "d"}},
	{Key: "grafit", Dark: true, Accent: "#e3b769", Ink: "#ece8e1", Bg: TicketBg{Type: "grad", C1: "#262626", C2: "#161616", Dir: "d"}},
	{Key: "sliwka", Dark: true, Accent: "#e6a3c3", Ink: "#eee4ee", Bg: TicketBg{Type: "grad", C1: "#2b2131", C2: "#1c1620", Dir: "d"}},
}

// TicketThemes - style z nazwami w języku panelu
func TicketThemes(lang string) []TicketTheme {
	out := make([]TicketTheme, len(ticketThemes))
	for i, t := range ticketThemes {
		t.Name = ThemeName(lang, t.Key)
		out[i] = t
	}
	return out
}
