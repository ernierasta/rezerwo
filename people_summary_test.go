package main

import (
	"strings"
	"testing"
)

// Podsumowanie braków: obejmuje pola z listą zapisanych i celem, poziom
// szczegółów zależy od łącznego braku, obsadzone funkcje idą do jednego
// wiersza; sum_fields zawęża pola.
func TestPeopleSum(t *testing.T) {
	if err := LoadLocales(); err != nil {
		t.Fatal(err)
	}
	defs, err := ParseFormDef(`[
	 {"type":"peoplesum","label":"Braki"},
	 {"type":"checkbox-group","name":"dyzur","label":"Dyżury","people_list":true,"panel_goal":2,"values":[{"label":"Szatnia","value":"szatnia"},{"label":"Bufet","value":"bufet"},{"label":"Kasa","value":"kasa"}]},
	 {"type":"number","name":"sprzatanie","label":"Sprzątanie","people_list":true,"panel_goal":10},
	 {"type":"checkbox-group","name":"bez","label":"Bez celu","people_list":true,"values":[{"label":"Tak","value":"tak"}]}
	]`)
	if err != nil {
		t.Fatal(err)
	}
	lists := map[string]map[string][]string{
		"dyzur":      {"szatnia": {"Jan Nowak"}, "bufet": {}, "kasa": {"Ala", "Ola"}},
		"sprzatanie": {"": {"Ewa"}},
		"bez":        {"tak": {"X"}},
	}
	counts := map[string]int64{"sprzatanie": 9}

	ps := BuildPeopleSum(defs, 0, lists, counts)
	// szatnia 1, bufet 2, sprzątanie 1 = 4 braki <= SUMLIMIT
	if ps.Miss != 4 || ps.Level != "full" {
		t.Fatalf("miss %d level %q, want 4 full", ps.Miss, ps.Level)
	}
	// pole z kilkoma opcjami to osobna grupa, liczbowe idzie do części ("")
	if len(ps.Groups) != 2 || ps.Groups[0].Label != "Dyżury" || len(ps.Groups[0].Items) != 2 || ps.Groups[0].Miss != 3 ||
		ps.Groups[1].Label != "" || ps.Groups[1].Items[0].Label != "Sprzątanie" {
		t.Errorf("groups = %+v", ps.Groups)
	}
	if strings.Join(ps.Done, ",") != "Kasa" {
		t.Errorf("done = %v", ps.Done)
	}

	// więcej braków: wiersze, potem skrót; poziom można też wymusić
	counts["sprzatanie"] = 0
	if ps = BuildPeopleSum(defs, 0, lists, counts); ps.Miss != 13 || ps.Level != "mid" {
		t.Errorf("miss %d level %q, want 13 mid", ps.Miss, ps.Level)
	}
	defs[0]["sum_limit"] = float64(2)
	if ps = BuildPeopleSum(defs, 0, lists, counts); ps.Level != "short" {
		t.Errorf("limit 2: level %q, want short", ps.Level)
	}
	defs[0]["sum_detail"] = "full"
	if ps = BuildPeopleSum(defs, 0, lists, counts); ps.Level != "full" {
		t.Errorf("forced: level %q", ps.Level)
	}

	// tylko wybrane pole
	defs[0]["sum_fields"] = []interface{}{"dyzur"}
	if ps = BuildPeopleSum(defs, 0, lists, counts); ps.Miss != 3 || len(ps.Groups) != 1 {
		t.Errorf("sum_fields: miss %d groups %d", ps.Miss, len(ps.Groups))
	}

	// wszystko obsadzone
	lists["dyzur"] = map[string][]string{"szatnia": {"a", "b"}, "bufet": {"c", "d"}, "kasa": {"e", "f"}}
	if ps = BuildPeopleSum(defs, 0, lists, counts); ps.Miss != 0 || ps.Level != "" || ps.DoneN != 3 {
		t.Errorf("all filled: %+v", ps)
	}

	// pole bez listy zapisanych albo bez celu nie trafia do podsumowania
	defs[0]["sum_fields"] = []interface{}{"bez"}
	if ps = BuildPeopleSum(defs, 0, lists, counts); !ps.Empty {
		t.Error("field without goal must not be summarised")
	}
}

// Szablon "psum" na stronie i w /live: czerwone wolne miejsca, imiona,
// tytuł; element nie jest polem formularza (nie ma nazwy ani odpowiedzi).
func TestPeopleSumRender(t *testing.T) {
	if err := LoadLocales(); err != nil {
		t.Fatal(err)
	}
	defs, _ := ParseFormDef(`[
	 {"type":"peoplesum","label":"Gdzie <b>brakuje</b>"},
	 {"type":"checkbox-group","name":"dyzur","label":"Dyżury","people_list":true,"panel_goal":3,"values":[{"label":"Szatnia","value":"szatnia"}]}
	]`)
	if isInputType(PEOPLESUM) {
		t.Error("peoplesum must not be an input field")
	}
	lists := map[string]map[string][]string{"dyzur": {"szatnia": {"Jan <Nowak>"}}}
	rows := BuildRenderRows(defs, "")
	AttachPeopleSums(rows, defs, lists, nil, false)
	html := renderPeopleSums("pl", "", rows)["f0"]
	for _, want := range []string{"Gdzie <b>brakuje</b>", "<li>Jan &lt;Nowak&gt;</li>", `class="fpl-slot"`, "Brakuje jeszcze: 2", `<span data-go="dyzur">Dyżury</span>`} {
		if !strings.Contains(html, want) {
			t.Errorf("psum without %q:\n%s", want, html)
		}
	}
	if n := strings.Count(html, `class="fpl-slot"`); n != 2 {
		t.Errorf("free places = %d, want 2", n)
	}
}

// Funkcje jako pola z jedną opcją ("Zgłaszam się") w częściach formularza
// (formularz balu): nazwą funkcji jest pogrubiony początek etykiety, grupą
// nagłówek części; zakres "section" bierze tylko część elementu.
func TestPeopleSumSections(t *testing.T) {
	defs, err := ParseFormDef(`[
	 {"type":"peoplesum","label":"Wszystko"},
	 {"type":"header","label":"<b>Funkcje dla klasy 1</b>"},
	 {"type":"peoplesum","label":"Klasa 1","sum_scope":"section"},
	 {"type":"checkbox-group","name":"k1_sala","label":"<b>Przygotowanie sali</b> – 5.2.2027, 7:00","people_list":true,"panel_goal":3,"values":[{"label":"Zgłaszam się"}]},
	 {"type":"checkbox-group","name":"k1_kot","label":"Kotyliony – 20 sztuk","people_list":true,"panel_goal":1,"values":[{"label":"Zgłaszam się"}]},
	 {"type":"header","label":"Funkcje dla klasy 2"},
	 {"type":"checkbox-group","name":"k2_sala","label":"<b>Przygotowanie sali</b> – 5.2.2027","people_list":true,"panel_goal":3,"values":[{"label":"Zgłaszam się"}]}
	]`)
	if err != nil {
		t.Fatal(err)
	}
	lists := map[string]map[string][]string{
		"k1_sala": {"Zgłaszam się": {"Jan"}},
		"k1_kot":  {"Zgłaszam się": {"Ala"}},
		"k2_sala": {"Zgłaszam się": {}},
	}
	ps := BuildPeopleSum(defs, 0, lists, nil)
	if ps.Miss != 5 || len(ps.Groups) != 2 || ps.Groups[0].Label != "Funkcje dla klasy 1" || ps.Groups[1].Label != "Funkcje dla klasy 2" {
		t.Fatalf("whole form: %+v", ps)
	}
	// grupa zna nagłówek swojej części (podświetlenie wybranej klasy)
	if ps.Groups[0].Sec != "f1" || ps.Groups[1].Sec != "f5" {
		t.Errorf("sections = %q, %q", ps.Groups[0].Sec, ps.Groups[1].Sec)
	}
	if it := ps.Groups[0].Items[0]; it.Label != "Przygotowanie sali" || it.N != 1 || it.Miss != 2 {
		t.Errorf("item = %+v", it)
	}
	if strings.Join(ps.Done, ",") != "Kotyliony" {
		t.Errorf("done = %v", ps.Done)
	}
	ps = BuildPeopleSum(defs, 2, lists, nil)
	if ps.Miss != 2 || len(ps.Groups) != 1 {
		t.Errorf("section: %+v", ps)
	}
}

// sum_place "panel": podsumowanie idzie do panelu z prawej strony gościa,
// w formularzu zostaje tylko kotwica z warunkiem części; strona menedżera
// (side=false) pokazuje je w formularzu.
func TestPeopleSumPanel(t *testing.T) {
	defs, _ := ParseFormDef(`[
	 {"type":"checkbox-group","name":"klasa","label":"Klasa","values":[{"label":"1"},{"label":"2"}]},
	 {"type":"peoplesum","label":"Braki","sum_place":"panel"},
	 {"type":"header","label":"Klasa 1","show_if":{"field":"klasa","values":["1"]}},
	 {"type":"peoplesum","label":"Braki klasy","sum_place":"panel","sum_scope":"section"},
	 {"type":"checkbox-group","name":"k1","label":"Sala","people_list":true,"panel_goal":2,"values":[{"label":"Tak"}]}
	]`)
	lists := map[string]map[string][]string{"k1": {"Tak": {}}}
	rows := BuildRenderRows(defs, "")
	side := AttachPeopleSums(rows, defs, lists, nil, true)
	if len(side) != 2 || side[0].ID != "f1" || side[1].ID != "f3" {
		t.Fatalf("side = %+v", side)
	}
	if side[1].Sum.Miss != 2 {
		t.Errorf("section miss = %d", side[1].Sum.Miss)
	}
	rows = BuildRenderRows(defs, "")
	if side = AttachPeopleSums(rows, defs, lists, nil, false); len(side) != 0 {
		t.Errorf("without side panel: %+v", side)
	}
	for _, r := range rows {
		for _, f := range r.Fields {
			if f.SumSide {
				t.Errorf("%s in side panel without one", f.ID)
			}
		}
	}
}

// Część z warunkiem, w której niczego nie brakuje (np. 4. klasa), trafia do
// OKSecs - strona pokazuje przy niej "wszystko obsadzone" i szarzy braki
// innych części; sum_done_label zmienia tekst wiersza z obsadzonymi.
func TestPeopleSumOKSections(t *testing.T) {
	if err := LoadLocales(); err != nil {
		t.Fatal(err)
	}
	defs, _ := ParseFormDef(`[
	 {"type":"checkbox-group","name":"klasa","label":"Klasa","values":[{"label":"3"},{"label":"4"}]},
	 {"type":"peoplesum","label":"Braki","sum_done_label":"Mamy już"},
	 {"type":"header","label":"Klasa 3","show_if":{"field":"klasa","values":["3"]}},
	 {"type":"checkbox-group","name":"k3","label":"Sala","people_list":true,"panel_goal":2,"values":[{"label":"Tak"}]},
	 {"type":"header","label":"<b>4. klasa</b> – funkcje","show_if":{"field":"klasa","values":["4"]}},
	 {"type":"checkbox-group","name":"k4","label":"Bufet","people_list":true,"panel_goal":1,"values":[{"label":"Tak"}]},
	 {"type":"header","label":"Bez warunku"},
	 {"type":"checkbox-group","name":"x","label":"Kasa","people_list":true,"panel_goal":1,"values":[{"label":"Tak"}]}
	]`)
	lists := map[string]map[string][]string{"k3": {"Tak": {}}, "k4": {"Tak": {"Ala"}}, "x": {"Tak": {"Ola"}}}
	ps := BuildPeopleSum(defs, 1, lists, nil)
	if len(ps.OKSecs) != 1 || ps.OKSecs[0].ID != "f4" || ps.OKSecs[0].Label != "4. klasa" {
		t.Fatalf("ok sections = %+v", ps.OKSecs)
	}
	rows := BuildRenderRows(defs, "")
	AttachPeopleSums(rows, defs, lists, nil, false)
	html := renderPeopleSums("pl", "", rows)["f1"]
	for _, want := range []string{`class="psum-secok" data-sec="f4" style="--o: 2">✓ 4. klasa: wszystko obsadzone`, "✓ Mamy już: Bufet, Kasa", `class="psum-grp" data-sec="f2" style="--o: 1"`} {
		if !strings.Contains(html, want) {
			t.Errorf("psum without %q:\n%s", want, html)
		}
	}
}

// sum_fold: wiersz "obsadzono X / Y" (całość i każda część z warunkiem),
// pełna postać pod strzałką; sum_all_label zastępuje "wszystko obsadzone".
func TestPeopleSumFold(t *testing.T) {
	if err := LoadLocales(); err != nil {
		t.Fatal(err)
	}
	defs, _ := ParseFormDef(`[
	 {"type":"checkbox-group","name":"klasa","label":"Klasa","values":[{"label":"3"},{"label":"4"}]},
	 {"type":"peoplesum","label":"Braki","sum_fold":true,"sum_all_label":"mamy komplet"},
	 {"type":"header","label":"Klasa 3","show_if":{"field":"klasa","values":["3"]}},
	 {"type":"checkbox-group","name":"k3","label":"Sala","people_list":true,"panel_goal":2,"values":[{"label":"Tak"}]},
	 {"type":"header","label":"Klasa 4","show_if":{"field":"klasa","values":["4"]}},
	 {"type":"checkbox-group","name":"k4","label":"Bufet","people_list":true,"panel_goal":1,"values":[{"label":"Tak"}]}
	]`)
	lists := map[string]map[string][]string{"k3": {"Tak": {"Jan"}}, "k4": {"Tak": {"Ala", "Ola"}}}
	ps := BuildPeopleSum(defs, 1, lists, nil)
	// nadmiar w klasie 4 nie łata braku w klasie 3
	if ps.Filled != 2 || ps.Total != 3 || len(ps.Secs) != 2 || ps.Secs[1].Filled != 1 || ps.Secs[1].Total != 1 {
		t.Fatalf("counts: %d/%d secs %+v", ps.Filled, ps.Total, ps.Secs)
	}
	rows := BuildRenderRows(defs, "")
	AttachPeopleSums(rows, defs, lists, nil, false)
	html := renderPeopleSums("pl", "", rows)["f1"]
	for _, want := range []string{`<details class="psum-det">`, `class="psum-tot" data-all>obsadzono 2 / 3</b>`,
		`class="psum-cnt" data-sec="f2"><span>Klasa 3</span><b>1 / 2</b>`,
		`class="psum-cnt ok" data-sec="f4"><span>Klasa 4</span><b>✓ 1 / 1</b>`, "Klasa 4: mamy komplet", `class="psum-arr"`} {
		if !strings.Contains(html, want) {
			t.Errorf("folded psum without %q:\n%s", want, html)
		}
	}
	if strings.Count(html, "Braki") != 1 {
		t.Errorf("title twice in folded psum:\n%s", html)
	}
	lists["k3"]["Tak"] = []string{"Jan", "Ewa"}
	rows = BuildRenderRows(defs, "")
	AttachPeopleSums(rows, defs, lists, nil, false)
	if html = renderPeopleSums("pl", "", rows)["f1"]; !strings.Contains(html, "✓ mamy komplet</b>") {
		t.Errorf("all filled without own text:\n%s", html)
	}
}
