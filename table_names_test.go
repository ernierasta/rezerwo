package main

import "testing"

// Nazwa stołu (furnitures.label) zastępuje numer na planie gościa i w opisie
// miejsca; długa nazwa dostaje mniejszą czcionkę, na pionowym stole jest
// obrócona.
func TestTableText(t *testing.T) {
	w4, _, _ := tableSize("horizontal", 4)
	cases := []struct {
		name   string
		f      svgFurniture
		want   string
		rotate bool
		small  bool // czcionka mniejsza niż zwykłe 11 px
	}{
		{"number", svgFurniture{Number: 7, W: 95, H: 20, Shape: "rect"}, "7", false, false},
		{"short name fits", svgFurniture{Number: 10, Label: "Rzym", W: w4, H: 20, Shape: "rect"}, "Rzym", false, false},
		{"long name shrinks", svgFurniture{Number: 11, Label: "Florencja", W: w4, H: 20, Shape: "rect"}, "Florencja", false, true},
		{"vertical rotates", svgFurniture{Number: 1, Label: "Mediolan", W: 20, H: 95, Shape: "rect"}, "Mediolan", true, false},
		{"round", svgFurniture{Number: 2, Label: "Wenecja", W: 60, H: 60, Shape: "ellipse"}, "Wenecja", false, false},
	}
	for _, c := range cases {
		name, size, rotate, _ := tableText(c.f)
		if name != c.want || rotate != c.rotate || (size < 11) != c.small || size < 6 {
			t.Errorf("%s: got %q size %v rotate %v", c.name, name, size, rotate)
		}
	}

	for lang, want := range map[string]string{"pl": "stół Rzym, miejsce 5", "cs": "stůl Rzym, místo 5", "en": "table Rzym, seat 5"} {
		if got := seatTitle(lang, "Rzym", 5); got != want {
			t.Errorf("seatTitle %s: %q, want %q", lang, got, want)
		}
	}
	if got := seatTitle("pl", "", 5); got != "5" {
		t.Errorf("seatTitle without table: %q", got)
	}
}
