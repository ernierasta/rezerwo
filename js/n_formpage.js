// n_formpage.js - formularz dla gościa (tmpl/n_formpage.html).
// Pola renderuje serwer; tu jest tylko: mnożnik i suma do zapłaty, opcja
// "Inne", pola warunkowe (n_formconds.js), walidacja z komunikatami w języku
// formularza, szkic w przeglądarce i wysyłka. Ukryte pola idą puste. Format wysyłanych danych jak w starym formRender:
// [{name: "pole", userData: ["wartość", ...]}].

(function () {
  'use strict';

  var root = document.getElementById('gform');
  var form = document.getElementById('gform-form');
  if (!root || !form) return;

  var t = RZ.t;
  var fields = Array.prototype.slice.call(form.querySelectorAll('.ff[data-name]'));
  var submit = document.getElementById('gform-submit');
  var msgEl = document.getElementById('gform-msg');
  var totalEl = document.getElementById('gform-total');
  var currency = root.dataset.currency || '';
  var draftKey = root.dataset.draft;
  var sent = false;
  var conds = null;
  RZ.multiSelect(form);

  // --- liczby na żywo (live.go) ------------------------------------------
  // Co 30 s pytamy o panel informacyjny i liczby przy polach; zmienione
  // liczby się przewijają. Cele niczego nie blokują (12 / 10 jest w porządku).
  // Opcje list zbieramy już teraz: listy zależne (n_formconds.js) zdejmują
  // część opcji z <select>, a liczby mają się zmieniać i w nich.
  var liveSelOpts = Array.prototype.map.call(form.querySelectorAll('select option[data-label]'), function (o) {
    return {o: o, ff: o.closest('.ff')};
  });

  function optKey(el, value) {
    return (el.getAttribute('data-when') || '') + '|' + value;
  }

  function liveStat(ff, html) {
    var cur = ff.querySelector(':scope > .ff-stat');
    if (!html) {
      if (cur) cur.remove();
      return;
    }
    var fresh = document.createElement('div');
    fresh.innerHTML = html.trim();
    var n = fresh.firstElementChild;
    if (!n) return;
    if (!cur) {
      var before = ff.classList.contains('ff-group') ? null : ff.querySelector(':scope > .ff-d');
      ff.insertBefore(n, before || ff.querySelector(':scope > .ff-err'));
      RZ.hit(n);
      return;
    }
    if (cur.className !== n.className) cur.className = n.className;
    RZ.morph(cur, n.innerHTML);
  }

  function liveOpts(ff, opts) {
    Array.prototype.forEach.call(ff.querySelectorAll('label.opt'), function (l) {
      var inp = l.querySelector('input');
      if (!inp || inp.hasAttribute('data-other')) return;
      var o = opts[optKey(l, inp.value)];
      if (!o) return;
      var small = l.querySelector('.opt-stat');
      if (!o.t) {
        if (small) small.remove();
        return;
      }
      if (!small) {
        small = document.createElement('small');
        small.className = 'opt-stat';
        l.appendChild(small);
      }
      small.classList.toggle('done', !!o.d);
      RZ.setText(small, o.t);
    });
    liveSelOpts.forEach(function (x) {
      if (x.ff !== ff) return;
      var o = opts[optKey(x.o, x.o.value)];
      if (!o) return;
      var text = x.o.dataset.label + (o.t ? ' (' + o.t + ')' : '');
      if (x.o.textContent !== text) x.o.textContent = text;
    });
  }

  function applyLive(d) {
    var inner = root.querySelector('.gform-info .inner');
    if (inner && typeof d.info === 'string') RZ.morph(inner, d.info, 'li, .ip-row');
    var f = d.fields || {};
    fields.forEach(function (ff) {
      var lf = f[ff.dataset.name];
      if (!lf) return;
      if (lf.people && plData[ff.dataset.name]) {
        plData[ff.dataset.name] = lf.people;
        plN[ff.dataset.name] = lf.n || 0;
        renderPL(ff, true);
      }
      if (lf.opts) liveOpts(ff, lf.opts);
      else if (lf.stat !== undefined || !lf.people) liveStat(ff, lf.stat);
    });
    // podsumowania braków (people_summary.go): całe wnętrze z serwera
    var sums = d.sums || {};
    Object.keys(sums).forEach(function (id) {
      var el = root.querySelector('.ff-psum[data-sum="' + id + '"]');
      if (!el || el.dataset.sig === sums[id]) return;
      if (el.dataset.sig !== undefined || el.innerHTML.trim() !== sums[id]) {
        // zwinięte podsumowanie (sum_fold) zostaje rozwinięte, jeśli gość je rozwinął
        var det = el.querySelector('.psum-det'), open = !!(det && det.open);
        el.innerHTML = sums[id];
        if (open && (det = el.querySelector('.psum-det'))) det.open = true;
      }
      el.dataset.sig = sums[id];
    });
    markSumGroups();
  }

  // --- listy zapisanych (people_list.go) -----------------------------------
  // Pod opcjami pola są imiona i nazwiska osób, które je zaznaczyły; gość,
  // który zaznacza opcję, od razu widzi przy niej siebie ("ty"). Jego
  // wcześniejszy wpis (poprawka zgłoszenia) nie pokazuje się drugi raz.
  var plData = {};
  var plN = {}; // pole liczbowe: ile osób jest na liście (z niewidocznymi)
  var plFields = fields.filter(function (ff) { return ff.querySelector('.ff-people-list'); });
  plFields.forEach(function (ff) {
    var m = {};
    Array.prototype.forEach.call(ff.querySelectorAll('.fpl'), function (g) {
      m[g.dataset.v] = Array.prototype.map.call(g.querySelectorAll('.fpl-ul li:not(.fpl-slot)'), function (li) { return li.textContent; });
      if (g.dataset.n !== undefined) plN[ff.dataset.name] = +g.dataset.n || 0;
    });
    plData[ff.dataset.name] = m;
  });

  function myName() {
    var n = form.querySelector('[name="name-REQUIRED"]');
    var s = form.querySelector('[name="surname-REQUIRED"]');
    return ((n ? n.value : '') + ' ' + (s ? s.value : '')).trim().replace(/\s+/g, ' ');
  }

  function optInput(ff, v) {
    var hit = null;
    Array.prototype.forEach.call(ff.querySelectorAll('label.opt input'), function (i) {
      if (!hit && !i.hasAttribute('data-other') && i.value === v) hit = i;
    });
    return hit;
  }

  function renderPL(ff, fromServer) {
    if (ff.dataset.type === 'number') {
      renderPLNumber(ff, fromServer);
      return;
    }
    var data = plData[ff.dataset.name] || {};
    var me = myName();
    var meLow = me.toLowerCase();
    var goal = +ff.querySelector('.ff-people-list').dataset.slots || 0;
    Array.prototype.forEach.call(ff.querySelectorAll('.fpl'), function (g) {
      var inp = optInput(ff, g.dataset.v);
      var lab = inp && inp.closest('label.opt');
      g.hidden = !!(lab && lab.hidden);
      var checked = !!(inp && inp.checked && !ff.hidden && !g.hidden);
      var names = (data[g.dataset.v] || []).slice();
      if (meLow && (checked || root.dataset.edit)) {
        for (var i = 0; i < names.length; i++) {
          if (names[i].toLowerCase() === meLow) { names.splice(i, 1); break; }
        }
      }
      var sig = names.join('\n') + '\n' + (checked ? '+' + me : '');
      var ul = g.querySelector('.fpl-ul');
      if (ul.dataset.sig === sig) return;
      var before = {};
      Array.prototype.forEach.call(ul.querySelectorAll('li:not(.me):not(.fpl-slot)'), function (li) { before[li.textContent] = true; });
      ul.dataset.sig = sig;
      ul.textContent = '';
      names.forEach(function (n) {
        var li = document.createElement('li');
        li.textContent = n;
        ul.appendChild(li);
        if (fromServer && !before[n]) RZ.hit(li);
      });
      if (checked) {
        var li = document.createElement('li');
        li.className = 'me';
        var b = document.createElement('span');
        b.textContent = me || t('gform.people_you');
        li.appendChild(b);
        if (me) {
          var tag = document.createElement('small');
          tag.textContent = t('gform.people_you');
          li.appendChild(tag);
        }
        ul.appendChild(li);
      }
      plSlots(g, ul, names.length + (checked ? 1 : 0), goal);
    });
  }

  // plSlots - puste miejsca do celu pola (ponad cel kolejne osoby po prostu
  // dochodzą) i nagłówek listy: "n / cel" i ile brakuje (czerwone, gdy brak)
  function plSlots(g, ul, n, goal) {
    for (var k = n; k < goal; k++) {
      var slot = document.createElement('li');
      slot.className = 'fpl-slot';
      slot.textContent = t('gform.people_free');
      ul.appendChild(slot);
    }
    g.classList.toggle('empty', !ul.children.length);
    g.classList.toggle('short', goal > 0 && n < goal);
    g.classList.toggle('full', goal > 0 && n >= goal);
    RZ.setText(g.querySelector('.fpl-n'), goal ? n + ' / ' + goal : String(n));
    var miss = g.querySelector('.fpl-miss');
    if (goal && !miss) {
      miss = document.createElement('em');
      miss.className = 'fpl-miss';
      g.querySelector('.fpl-h').appendChild(miss);
    }
    if (miss) RZ.setText(miss, n < goal ? t('gform.people_missing', goal - n) : '✓');
  }

  function renderAllPL() { plFields.forEach(function (ff) { renderPL(ff, false); }); }

  // fillList - lista osób: cudze (names), moje (mine, z "ty" przy mnie),
  // puste miejsca do celu; n - ile osób pokazać w nagłówku
  function fillList(g, names, mine, me, n, goal, fromServer) {
    var ul = g.querySelector('.fpl-ul');
    var sig = names.join('\n') + '\n+' + mine.join('\n') + '\n' + n;
    if (ul.dataset.sig === sig) return;
    var before = {};
    Array.prototype.forEach.call(ul.querySelectorAll('li:not(.me):not(.fpl-slot)'), function (li) { before[li.textContent] = true; });
    ul.dataset.sig = sig;
    ul.textContent = '';
    names.forEach(function (nm) {
      var li = document.createElement('li');
      li.textContent = nm;
      ul.appendChild(li);
      if (fromServer && !before[nm]) RZ.hit(li);
    });
    mine.forEach(function (nm) {
      var li = document.createElement('li');
      li.className = 'me';
      var b = document.createElement('span');
      b.textContent = nm;
      li.appendChild(b);
      if (me && nm === me) {
        var tag = document.createElement('small');
        tag.textContent = t('gform.people_you');
        li.appendChild(tag);
      }
      ul.appendChild(li);
    });
    plSlots(g, ul, n, goal);
  }

  // lista osób pola liczbowego: osoby z serwera i te, które gość właśnie
  // deklaruje; jego wcześniejsze wpisy (poprawka) nie pokazują się drugi raz
  function renderPLNumber(ff, fromServer) {
    var name = ff.dataset.name;
    var g = ff.querySelector('.fpl');
    if (!g) return;
    var goal = +ff.querySelector('.ff-people-list').dataset.slots || 0;
    var me = myName();
    var mine = myPeople(ff);
    var names = ((plData[name] || {})[''] || []).slice();
    var removed = 0;
    if (mine.length || root.dataset.edit) {
      var own = {};
      (me ? [me, t('gform.people_companion', me)] : []).concat(mine).forEach(function (x) { own[x.toLowerCase()] = true; });
      names = names.filter(function (x) {
        if (own[x.toLowerCase()]) { removed++; return false; }
        return true;
      });
    }
    var n = Math.max(0, (plN[name] || 0) - removed) + pnDeclared(ff);
    fillList(g, names, mine, me, n, goal, fromServer);
  }

  // --- imiona osób przy polu liczbowym (people_list.go) --------------------
  // Gość wpisuje liczbę osób i dostaje tyle pól na ich imiona (nieobowiązkowe).
  // W pierwszym jest on sam (imię i nazwisko z formularza), dopóki go nie
  // zmieni; wtedy wysyłamy pierwsze puste, a serwer wie, że to zgłaszający.
  var pnFields = fields.filter(function (ff) { return ff.querySelector('.ff-pnames'); });
  var pnState = {}; // nazwa pola -> {vals: [imiona], own: pierwsze wpisane ręcznie}
  pnFields.forEach(function (ff) { pnState[ff.dataset.name] = {vals: [], own: false}; });

  // pnDeclared - ile osób gość deklaruje (0, gdy pole ukryte albo puste)
  function pnDeclared(ff) {
    var el = ff.querySelector('input.num');
    var n = el ? Math.floor(Number(el.value)) : 0;
    if (ff.hidden || !isFinite(n) || n < 1) return 0;
    return n;
  }

  // pnCount - ile pól na imiona pokazać
  function pnCount(ff) {
    var box = ff.querySelector('.ff-pnames');
    return Math.min(pnDeclared(ff), box ? +box.dataset.max || 0 : 0);
  }

  // myPeople - osoby, które gość deklaruje, tak jak pokaże je lista
  function myPeople(ff) {
    var st = pnState[ff.dataset.name];
    var n = pnDeclared(ff);
    if (!st || !n) return [];
    var me = myName();
    var first = (st.own && (st.vals[0] || '').trim()) || me || t('gform.people_you');
    var out = [];
    for (var i = 0; i < Math.min(n, pnCount(ff) || n); i++) {
      var v = i === 0 ? first : (st.vals[i] || '').trim().replace(/\s+/g, ' ');
      if (!v) v = t('gform.people_companion', first);
      out.push(v);
    }
    return out;
  }

  // peopleOf - imiona do wysłania (pierwsze puste = sam zgłaszający)
  function peopleOf(ff) {
    var st = pnState[ff.dataset.name];
    var out = [];
    for (var i = 0; i < pnCount(ff); i++) out.push((st.vals[i] || '').trim());
    if (!st.own && out.length) out[0] = '';
    return out;
  }

  // pnSaved - imiona do szkicu (wszystkie wpisane, także ponad obecną liczbę)
  function pnSaved(ff) {
    var st = pnState[ff.dataset.name];
    var out = st.vals.slice();
    if (!st.own && out.length) out[0] = '';
    return out;
  }

  // renderPN dopasowuje liczbę pól na imiona; sync - wpisz wartości ze stanu
  function renderPN(ff, sync) {
    var st = pnState[ff.dataset.name];
    var box = ff.querySelector('.ff-pnames');
    var list = box.querySelector('.ff-pnames-list');
    var n = pnCount(ff);
    if (!st.own) st.vals[0] = myName();
    box.hidden = n === 0;
    while (list.children.length > n) list.removeChild(list.lastChild);
    while (list.children.length < n) {
      var i = list.children.length;
      var row = document.createElement('label');
      row.className = 'ff-pname';
      var sp = document.createElement('span');
      sp.textContent = t('gform.people_n', i + 1);
      var inp = document.createElement('input');
      inp.className = 'inp';
      inp.type = 'text';
      inp.maxLength = 100;
      inp.autocomplete = 'off';
      inp.placeholder = t('gform.people_ph');
      inp.dataset.pi = String(i);
      inp.value = st.vals[i] || '';
      row.appendChild(sp);
      row.appendChild(inp);
      list.appendChild(row);
    }
    Array.prototype.forEach.call(list.querySelectorAll('input'), function (inp) {
      var k = +inp.dataset.pi;
      if (sync || (k === 0 && !st.own && document.activeElement !== inp)) inp.value = st.vals[k] || '';
    });
  }

  function renderAllPN(sync) { pnFields.forEach(function (ff) { renderPN(ff, sync); }); }

  if (pnFields.length) {
    form.addEventListener('input', function (e) {
      var el = e.target;
      if (el.dataset.pi !== undefined) {
        var st = pnState[el.closest('.ff').dataset.name];
        var k = +el.dataset.pi;
        st.vals[k] = el.value;
        if (k === 0) st.own = el.value.trim() !== '' && el.value.trim().replace(/\s+/g, ' ') !== myName();
        return;
      }
      if (el.name === 'name-REQUIRED' || el.name === 'surname-REQUIRED' || el.closest('.ff-number')) renderAllPN();
    });
    form.addEventListener('change', function () { setTimeout(function () { renderAllPN(); }, 0); });
  }

  if (plFields.length) {
    // po n_formconds.js, który na tę samą zmianę chowa pola i opcje
    var plLater = function () { setTimeout(renderAllPL, 0); };
    form.addEventListener('change', plLater);
    form.addEventListener('input', function (e) {
      var ff = e.target.closest('.ff');
      if (e.target.name === 'name-REQUIRED' || e.target.name === 'surname-REQUIRED' || (ff && ff.querySelector('.ff-pnames'))) plLater();
    });
  }

  // --- pomocnicze --------------------------------------------------------

  function inputs(ff) {
    return Array.prototype.slice.call(ff.querySelectorAll('input:not(.other-text):not([data-pi]), select, textarea'));
  }

  function money(n) {
    var s = (Math.round(n * 100) / 100).toLocaleString(root.dataset.lang || 'pl');
    return currency ? s + ' ' + currencySign(currency) : s;
  }

  function currencySign(c) {
    return {CZK: 'Kč', EUR: '€', PLN: 'zł'}[c] || c;
  }

  // --- mnożnik i suma ----------------------------------------------------

  function multValue(inp) {
    var n = Number(inp.value) || 0;
    var price = Number(inp.dataset.price) || 1;
    return {n: n, price: price, total: n * price};
  }

  function updateMult(ff) {
    var inp = ff.querySelector('input');
    var out = ff.querySelector('.mult-res b');
    if (inp && out) out.textContent = String(multValue(inp).total);
  }

  function updateTotal() {
    if (!totalEl) return;
    var sum = 0;
    fields.forEach(function (ff) {
      if (!ff.classList.contains('money') || ff.hidden) return;
      var inp = ff.querySelector('input');
      if (!inp) return;
      if (ff.dataset.type === 'multiplierField') sum += multValue(inp).total;
      else sum += Number(inp.value) || 0;
    });
    totalEl.textContent = money(sum);
    totalEl.closest('.gform-sum').classList.toggle('zero', sum === 0);
  }

  // --- opcja "Inne" ------------------------------------------------------

  // fromText: zmiana przyszła z pola tekstowego - wpisanie czegoś zaznacza "Inne",
  // bo goście klikają od razu w pole, a nie w kwadracik obok
  function syncOther(ff, fromText) {
    var other = ff.querySelector('[data-other]');
    if (!other) return;
    var txt = ff.querySelector('.other-text');
    if (fromText && txt.value.trim() !== '' && !other.checked) other.checked = true;
    txt.classList.toggle('off', !other.checked);
    other.value = txt.value.trim();
    if (other.checked && document.activeElement === other) txt.focus();
  }

  // --- zbieranie odpowiedzi ----------------------------------------------

  function valueOf(ff) {
    var type = ff.dataset.type;
    if (type === 'checkbox-group' || type === 'radio-group') {
      return inputs(ff).filter(function (i) { return i.checked && i.value !== ''; })
        .map(function (i) { return i.value; });
    }
    var el = ff.querySelector('input:not(.other-text), select, textarea');
    if (!el) return [];
    if (type === 'multiplierField') {
      if (el.value === '') return [''];
      var m = multValue(el);
      return [m.n + ' * ' + m.price + ' = ' + m.total];
    }
    if (el.multiple) {
      return Array.prototype.slice.call(el.selectedOptions).map(function (o) { return o.value; });
    }
    if (el.hasAttribute('data-date')) {
      // zapis zawsze jako dd.mm.rrrr, niezależnie od tego, jak gość wpisał
      var dt = RZ.parseDate(el.value);
      return [dt ? RZ.fmtDate(dt) : el.value.trim()];
    }
    return [el.value.trim()];
  }

  function collect() {
    return fields.map(function (ff) {
      var d = {name: ff.dataset.name, userData: ff.hidden ? [] : valueOf(ff)};
      if (pnState[ff.dataset.name] && !ff.hidden) d.people = peopleOf(ff);
      return d;
    });
  }

  // --- walidacja ---------------------------------------------------------

  function errorOf(ff) {
    if (ff.hidden) return '';
    var type = ff.dataset.type;
    var required = ff.hasAttribute('data-required') && !ff.classList.contains('cond-out');

    if (type === 'checkbox-group' || type === 'radio-group') {
      var other = ff.querySelector('[data-other]');
      if (other && other.checked && other.value === '') return t('gform.err.other');
      if (required && valueOf(ff).length === 0) return t('gform.err.choose');
      return '';
    }

    var el = ff.querySelector('input, select, textarea');
    if (!el) return '';
    if (required && el.value.trim() === '') {
      return el.tagName === 'SELECT' ? t('gform.err.choose') : t('gform.err.required');
    }
    return RZ.inputError(el);
  }

  function showError(ff, text) {
    var err = ff.querySelector('.ff-err');
    ff.classList.toggle('bad', !!text);
    if (!err) return;
    err.textContent = text;
    err.hidden = !text;
    inputs(ff).forEach(function (i) {
      if (text) i.setAttribute('aria-invalid', 'true');
      else i.removeAttribute('aria-invalid');
    });
  }

  function validate() {
    var firstBad = null;
    fields.forEach(function (ff) {
      var e = errorOf(ff);
      showError(ff, e);
      if (e && !firstBad) firstBad = ff;
    });
    if (firstBad) {
      firstBad.scrollIntoView({behavior: 'smooth', block: 'center'});
      var focusEl = firstBad.querySelector('.msel-btn, input, select, textarea');
      if (focusEl) setTimeout(function () { focusEl.focus({preventScroll: true}); }, 250);
    }
    return !firstBad;
  }

  // --- szkic: wpisane dane przeżywają przeładowanie strony ----------------

  function saveDraft() {
    if (!draftKey || sent) return;
    var d = {};
    fields.forEach(function (ff) {
      var o = ff.querySelector('.other-text');
      d[ff.dataset.name] = {v: valueOf(ff), o: o ? o.value : undefined, p: pnState[ff.dataset.name] ? pnSaved(ff) : undefined};
    });
    try { localStorage.setItem(draftKey, JSON.stringify(d)); } catch (e) { /* prywatne okno */ }
  }

  function clearDraft() {
    try { localStorage.removeItem(draftKey); } catch (e) { /* nic */ }
  }

  // setField wpisuje zapisaną wartość {v: [...], o: "tekst Inne"} do pola
  function setField(ff, saved) {
    var vals = saved.v || [];
    var type = ff.dataset.type;
    var st = pnState[ff.dataset.name];
    if (st) {
      st.vals = (saved.p || []).slice();
      st.own = !!(st.vals[0] && st.vals[0].trim());
    }
    var other = ff.querySelector('.other-text');
    if (other && saved.o !== undefined) other.value = saved.o;
    if (type === 'checkbox-group' || type === 'radio-group') {
      inputs(ff).forEach(function (i) {
        i.checked = i.hasAttribute('data-other') ? (saved.o && vals.indexOf(saved.o) >= 0) : vals.indexOf(i.value) >= 0;
      });
      syncOther(ff);
      return;
    }
    var el = ff.querySelector('input, select, textarea');
    if (!el) return;
    if (type === 'multiplierField') {
      var m = /^(\S+) \*/.exec(vals[0] || '');
      el.value = m ? m[1] : '';
      updateMult(ff);
      return;
    }
    if (el.multiple) {
      Array.prototype.forEach.call(el.options, function (o) { o.selected = vals.indexOf(o.value) >= 0; });
      RZ.multiSync(ff);
      return;
    }
    if (vals[0] !== undefined) el.value = vals[0];
  }

  // fillAll wpisuje zapisane wartości {nazwa: {v, o}}. Opcje pola zależnego
  // pojawiają się dopiero po wyborze rodzica, więc wpisujemy kilka razy.
  function fillAll(d) {
    for (var k = 0; k < 3; k++) {
      fields.forEach(function (ff) {
        if (d[ff.dataset.name]) setField(ff, d[ff.dataset.name]);
      });
      if (!conds.apply()) break;
    }
    renderAllPN(true);
  }

  // restoreDraft oddaje true, jeśli był szkic tego formularza
  function restoreDraft() {
    var d;
    try { d = JSON.parse(localStorage.getItem(draftKey) || 'null'); } catch (e) { d = null; }
    if (!d) return false;
    fillAll(d);
    return true;
  }

  // --- zapamiętane dane gościa ---------------------------------------------
  // Formularz idzie fetch-em, więc przeglądarka nie zapamiętuje wpisów sama.
  // Po wysłaniu zapisujemy powtarzające się pola (imię, nazwisko, e-mail,
  // telefon, najstarsze dziecko, klasa) i wpisujemy je w następny formularz
  // tej samej organizacji. Pola rozpoznajemy po nazwie i etykiecie, bo
  // w różnych formularzach nazywają się różnie ("dziecko", "imieucznia", ...).

  var rememberKey = 'rezerwo.gform.remember.' + (location.pathname.split('/')[2] || '');

  function fieldKind(ff) {
    var name = ff.dataset.name, type = ff.dataset.type;
    if (name === 'name-REQUIRED') return 'name';
    if (name === 'surname-REQUIRED') return 'surname';
    if (name === 'email-REQUIRED') return 'email';
    var l = ff.querySelector('.ff-l');
    var label = l ? l.textContent.replace('*', '').trim().toLowerCase() : '';
    if (/^klas/.test(label)) return 'class';
    if (type !== 'text') return '';
    var el = ff.querySelector('input');
    if (el && el.type === 'tel' || /telefon/.test(label)) return 'phone';
    if (el && el.type === 'email') return 'email';
    if (/najst(arsz|\.)/.test(label) && /(dzieck|ucznia)/.test(label)) return 'child';
    return '';
  }

  function remember() {
    if (root.hasAttribute('data-admin')) return; // to nie dane administratora
    var m;
    try { m = JSON.parse(localStorage.getItem(rememberKey) || '{}') || {}; } catch (e) { return; }
    fields.forEach(function (ff) {
      var k = fieldKind(ff);
      if (!k) return;
      var v = valueOf(ff);
      if (v.length === 0 || v[0] === '') return;
      var o = ff.querySelector('.other-text');
      m[k] = {v: v, o: o ? o.value : undefined};
    });
    try { localStorage.setItem(rememberKey, JSON.stringify(m)); } catch (e) { /* prywatne okno */ }
  }

  function recall() {
    var m;
    try { m = JSON.parse(localStorage.getItem(rememberKey) || 'null'); } catch (e) { m = null; }
    if (!m) return;
    var filled = [];
    fields.forEach(function (ff) {
      var k = fieldKind(ff);
      if (!k || !m[k]) return;
      var sel = ff.querySelector('select');
      if (sel) {
        // lista często ma wybraną z góry opcję "--Wybierz--", więc nie pytamy
        // o pustość, tylko czy zapamiętana wartość jest wśród opcji
        var vals = m[k].v || [];
        var has = Array.prototype.some.call(sel.options, function (o) { return o.value !== '' && vals.indexOf(o.value) >= 0; });
        if (!has) return;
      } else if (valueOf(ff).some(function (v) { return v !== ''; })) {
        return;
      }
      setField(ff, m[k]);
      if (valueOf(ff).some(function (v) { return v !== ''; })) filled.push(ff);
    });
    conds.apply();
    var note = document.getElementById('gform-remembered');
    if (!filled.length || !note) return;
    note.hidden = false;
    document.getElementById('gform-remembered-clear').addEventListener('click', function () {
      filled.forEach(function (ff) { setField(ff, {v: [''], o: ''}); });
      conds.apply();
      renderAllPN(true);
      updateTotal();
      try { localStorage.removeItem(rememberKey); } catch (e) { /* nic */ }
      note.hidden = true;
      saveDraft();
    });
  }

  // --- kopia wysłanych odpowiedzi ------------------------------------------
  // Gość, który wraca poprawić zgłoszenie (np. dopisać się do kolejnej
  // funkcji), dostaje wpisane wszystkie swoje odpowiedzi, a nie tylko dane
  // podstawowe - inaczej wysłałby pusty wybór i niechcący wypisał się
  // z reszty. Kopia żyje tyle, ile serwer pozwala poprawiać (EDITDAYS od
  // pierwszego wysłania); później i tak nie da się już nic zmienić.

  var sentKey = draftKey ? draftKey + '.sent' : '';
  var editMs = (Number(root.dataset.editdays) || 0) * 24 * 3600 * 1000;

  function snapshot() {
    var d = {};
    fields.forEach(function (ff) {
      var o = ff.querySelector('.other-text');
      d[ff.dataset.name] = {v: ff.hidden ? [] : valueOf(ff), o: o && !ff.hidden ? o.value : undefined,
        p: pnState[ff.dataset.name] && !ff.hidden ? pnSaved(ff) : undefined};
    });
    return d;
  }

  function emailOf(d) {
    var e = d && d['email-REQUIRED'];
    return e && e.v && e.v[0] ? String(e.v[0]).trim().toLowerCase() : '';
  }

  function loadSent() {
    var s;
    try { s = JSON.parse(localStorage.getItem(sentKey) || 'null'); } catch (e) { s = null; }
    if (!s || !s.d || !(s.until > Date.now())) {
      if (s) try { localStorage.removeItem(sentKey); } catch (e) { /* nic */ }
      return null;
    }
    return s;
  }

  function keepSent() {
    if (!sentKey || !editMs) return;
    var d = snapshot();
    var old = loadSent();
    // termin liczy się od pierwszego wysłania tego samego zgłoszenia
    var until = old && emailOf(old.d) === emailOf(d) ? old.until : Date.now() + editMs;
    try { localStorage.setItem(sentKey, JSON.stringify({until: until, d: d})); } catch (e) { /* prywatne okno */ }
  }

  // restoreSent oddaje true, jeśli wpisała wysłane wcześniej odpowiedzi
  function restoreSent() {
    var s = sentKey && loadSent();
    if (!s) return false;
    fillAll(s.d);
    var note = document.getElementById('gform-restored');
    if (!note) return true;
    note.hidden = false;
    document.getElementById('gform-restored-clear').addEventListener('click', function () {
      fields.forEach(function (ff) { setField(ff, {v: [''], o: ''}); });
      conds.apply();
      renderAllPN(true);
      RZ.multiSync(form);
      updateTotal();
      try { localStorage.removeItem(sentKey); } catch (e) { /* nic */ }
      note.hidden = true;
      clearDraft();
      renderAllPL();
    });
    return true;
  }

  // --- zdarzenia ---------------------------------------------------------

  // applyConds przelicza pola warunkowe; ukryte pole nie pokazuje błędu
  function applyConds() {
    var changed = conds.apply();
    RZ.multiSync(form);
    if (changed) {
      fields.forEach(function (ff) { if (ff.hidden && ff.classList.contains('bad')) showError(ff, ''); });
    }
    return changed;
  }

  form.addEventListener('input', function (e) {
    var ff = e.target.closest('.ff');
    if (!ff) return;
    if (ff.dataset.type === 'multiplierField') updateMult(ff);
    if (e.target.classList.contains('other-text')) syncOther(ff, true);
    applyConds();
    if (ff.classList.contains('bad')) showError(ff, errorOf(ff));
    if (!form.querySelector('.ff.bad')) msgEl.hidden = true;
    updateTotal();
    saveDraft();
  });

  form.addEventListener('change', function (e) {
    var ff = e.target.closest('.ff');
    if (!ff) return;
    syncOther(ff);
    if (applyConds()) updateTotal();
    if (ff.classList.contains('bad')) showError(ff, errorOf(ff));
    saveDraft();
  });

  // błąd pokazujemy po wyjściu z pola, nie w trakcie pisania
  form.addEventListener('focusout', function (e) {
    var ff = e.target.closest('.ff');
    if (!ff || ff.contains(e.relatedTarget)) return;
    var inp = e.target;
    if (inp.value !== '' || ff.classList.contains('bad')) showError(ff, errorOf(ff));
  });

  // domyślne "0" w polu liczbowym: wpisana liczba zastępuje zero, a nie daje "025"
  form.addEventListener('focusin', function (e) {
    var el = e.target;
    if (el.type === 'number' && el.value === '0') setTimeout(function () { el.select(); }, 0);
  });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    msgEl.hidden = true;
    fields.forEach(syncOther);
    if (!validate()) {
      msgEl.textContent = t('gform.err.fix');
      msgEl.hidden = false;
      return;
    }

    send(false);
  });

  // --- wysyłka; ten sam e-mail = poprawka własnego zgłoszenia ---------------

  var dlgDiff = document.getElementById('gform-resubmit');
  var dlgSame = document.getElementById('gform-same');

  var diffResp = null; // ostatnia odpowiedź z listą zmian (oba tryby)

  function send(confirm, mode) {
    var uniq = document.getElementById('uniqid');
    submit.disabled = true;
    var label = submit.textContent;
    submit.textContent = t('gform.sending');
    var done = function () {
      submit.disabled = false;
      submit.textContent = label;
    };

    RZ.postJSON(root.dataset.send, {uniqid: uniq ? uniq.textContent : '', data: collect(), confirm: confirm, mode: mode || '', edit: root.dataset.edit || ''})
      .then(function (resp) {
        if (resp.confirm) {
          done();
          showDiff(resp);
          return;
        }
        if (resp.same) {
          done();
          document.getElementById('gform-same-show').href = resp.done;
          dlgSame.hidden = false;
          return;
        }
        sent = true;
        keepSent();
        clearDraft();
        remember();
        location.href = resp.done;
      })
      .catch(function (err) {
        done();
        var ff = err.field && form.querySelector('.ff[data-name="' + err.field + '"]');
        if (ff) {
          showError(ff, err.message);
          ff.scrollIntoView({behavior: 'smooth', block: 'center'});
        }
        msgEl.textContent = err.message || t('gform.save_error');
        msgEl.hidden = false;
      });
  }

  function cell(text, cls) {
    var td = document.createElement('td');
    if (text === '') {
      td.textContent = t('gform.resubmit_empty');
      td.className = 'empty';
    } else {
      td.textContent = text;
      if (cls) td.className = cls;
    }
    return td;
  }

  function modeValue() {
    var on = document.querySelector('input[name="gform-mode"]:checked');
    return on ? on.value : 'add';
  }

  // tabela zmian dla wybranego trybu: zastąp (changes) / dopisz (add)
  function renderDiff() {
    var changes = (modeValue() === 'add' && diffResp.add ? diffResp.add : diffResp.changes) || [];
    var body = document.getElementById('gform-diff-rows');
    body.textContent = '';
    changes.forEach(function (c) {
      var tr = document.createElement('tr');
      tr.appendChild(cell(c.label));
      tr.appendChild(cell(c.old, 'old'));
      tr.appendChild(cell(c.new, 'new'));
      body.appendChild(tr);
    });
    if (!changes.length) {
      var tr = document.createElement('tr');
      var td = document.createElement('td');
      td.colSpan = 3;
      td.className = 'none';
      td.textContent = t('gform.resubmit_none');
      tr.appendChild(td);
      body.appendChild(tr);
    }
  }

  function showDiff(resp) {
    diffResp = resp;
    document.getElementById('gform-mode').hidden = !resp.add;
    document.querySelector('input[name="gform-mode"][value="add"]').checked = true; // domyślnie dopisz
    renderDiff();
    dlgDiff.hidden = false;
    document.getElementById('gform-resubmit-save').focus();
  }

  if (dlgDiff) {
    document.getElementById('gform-resubmit-save').addEventListener('click', function () {
      dlgDiff.hidden = true;
      send(true, diffResp && diffResp.add ? modeValue() : 'replace');
    });
    document.querySelectorAll('input[name="gform-mode"]').forEach(function (el) {
      el.addEventListener('change', renderDiff);
    });
    document.getElementById('gform-resubmit-back').addEventListener('click', function () { dlgDiff.hidden = true; });
    document.getElementById('gform-same-back').addEventListener('click', function () { dlgSame.hidden = true; });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { dlgDiff.hidden = true; dlgSame.hidden = true; }
    });
  }

  // pola warunkowe: od razu, żeby ukryte pola nie mignęły przed wczytaniem tekstów
  // administrator (data-admin) widzi i może wypełnić także pola i opcje spoza
  // warunków - np. przypisać funkcję innej klasy bez zaznaczania tej klasy
  conds = RZ.formConds(form, valueOf, root.hasAttribute('data-admin'));
  // każde przeliczenie (też przy szkicu i poprawce) przestawia podsumowania
  // braków w panelu z prawej
  var condsApply = conds.apply;
  conds.apply = function () {
    var r = condsApply();
    syncSideSums();
    return r;
  };
  syncSideSums();

  // Bez ostrzeżenia "Opuścić stronę?" (beforeunload): ten dialog rysuje
  // przeglądarka w swoim języku, a wpisane dane i tak przeżywają w szkicu.
  RZ.noNativeTips(form);

  // podsumowania braków w panelu z prawej (people_summary.go, sum_place
  // "panel"): z warunkiem części chowają się razem ze swoją kotwicą
  // w formularzu, którą przełącza n_formconds.js
  function syncSideSums() {
    Array.prototype.forEach.call(form.querySelectorAll('.ff-psum-anchor'), function (a) {
      var s = root.querySelector('.gform-info .ff-psum[data-sum="' + a.dataset.psum + '"]');
      if (s) s.hidden = a.hidden;
    });
    markSumGroups();
  }

  // markSumGroups podświetla w podsumowaniach grupy części, które gość
  // właśnie widzi: część z warunkiem (np. wybrana klasa) i niewidoczna
  // z powodu warunku; części bez warunku się nie podświetlają. Widoczna część,
  // w której niczego nie brakuje, pokazuje swój wiersz "wszystko obsadzone";
  // gdy widać tylko takie części, braki innych szarzeją, a całość zielenieje
  function markSumGroups() {
    function seen(id) {
      var h = form.querySelector('.ff-header[data-sec="' + id + '"]');
      return !!(h && h.dataset.show && !h.hidden);
    }
    Array.prototype.forEach.call(root.querySelectorAll('.psum'), function (ps) {
      // czy gość widzi którąś z części tego podsumowania (np. wybrał klasę);
      // bez tego widać stan wszystkich części
      var sel = Array.prototype.some.call(ps.querySelectorAll('[data-sec]'), function (e) { return seen(e.dataset.sec); });
      var any = false, ok = false, many = ps.querySelectorAll('.psum-grp').length > 1;
      Array.prototype.forEach.call(ps.querySelectorAll('.psum-grp[data-sec]'), function (g) {
        var on = seen(g.dataset.sec);
        g.classList.toggle('on', on && many);
        if (on) any = true;
      });
      Array.prototype.forEach.call(ps.querySelectorAll('.psum-secok'), function (p) {
        var on = seen(p.dataset.sec);
        p.hidden = sel && !on;
        if (on) ok = true;
      });
      // zwinięte (sum_fold): stan wybranych części, bez wyboru wszystkich
      Array.prototype.forEach.call(ps.querySelectorAll('.psum-cnt[data-sec]'), function (c) {
        c.hidden = sel && !seen(c.dataset.sec);
      });
      var all = ps.querySelector('[data-all]');
      if (all) all.hidden = sel && !!ps.querySelector('.psum-cnt[data-sec]');
      ps.classList.toggle('has-on', any && many);
      ps.classList.toggle('sec-ok', ok && !any);
    });
  }

  // Klik w rozwiniętym podsumowaniu: funkcja przewija do swojego pola, nazwa
  // części (klasy) albo jej zielony wiersz - do nagłówka części. Niewidoczną
  // część najpierw wybiera: zaznacza klasę w polu, od którego zależy.
  function showSection(id) {
    var h = form.querySelector('.ff-header[data-sec="' + id + '"]');
    if (!h || !h.hidden || !h.dataset.show) return h;
    var c;
    try { c = JSON.parse(h.dataset.show); } catch (e) { return h; }
    var ff = c && form.querySelector('.ff[data-name="' + CSS.escape(c.field) + '"]');
    if (!ff || ff.hidden || !c.values || !c.values.length) return h;
    var sel = ff.querySelector('select');
    if (sel) {
      sel.value = c.values[0];
      sel.dispatchEvent(new Event('input', {bubbles: true}));
      sel.dispatchEvent(new Event('change', {bubbles: true}));
    } else {
      var inp = Array.prototype.find.call(ff.querySelectorAll('input[type="checkbox"], input[type="radio"]'), function (i) {
        return c.values.indexOf(i.value) >= 0;
      });
      if (inp && !inp.checked) inp.click(); // input + change: warunki, szkic
    }
    return h;
  }

  function goTo(el) {
    if (!el || el.hidden) return;
    // nagłówek części na górę (cała sekcja pod nim), pole na środek
    el.scrollIntoView({behavior: 'smooth', block: el.classList.contains('ff-header') ? 'start' : 'center'});
    el.classList.remove('psum-flash');
    void el.offsetWidth; // animacja od nowa przy kolejnym kliknięciu
    el.classList.add('psum-flash');
    setTimeout(function () { el.classList.remove('psum-flash'); }, 1800);
  }

  root.classList.add('psum-nav');
  root.addEventListener('click', function (e) {
    var t = e.target.closest('.psum [data-go], .psum .psum-g, .psum .psum-secok');
    if (!t) return;
    var sec = t.closest('[data-sec]');
    var h = sec ? showSection(sec.dataset.sec) : null;
    var ff = t.dataset.go ? form.querySelector('.ff[data-name="' + CSS.escape(t.dataset.go) + '"]') : null;
    goTo(ff && !ff.hidden ? ff : h);
  });

  // panel informacyjny na telefonie zwinięty, żeby formularz był od razu widać
  // (z podsumowaniem braków zostaje otwarty - to ono ma być widać)
  var info = root.querySelector('.gform-info');
  if (info && !info.classList.contains('has-sums') && window.matchMedia('(max-width: 860px)').matches) info.open = false;

  RZ.loadLocale(root.dataset.lang || 'pl').then(function () {
    // link z maila: zapisane odpowiedzi zamiast szkicu i zapamiętanych danych;
    // inaczej szkic, potem kopia wysłanych odpowiedzi, a na końcu same dane
    // podstawowe z innych formularzy organizacji
    if (root.dataset.prefill) {
      try { fillAll(JSON.parse(root.dataset.prefill)); } catch (e) { /* nic */ }
    } else if (!restoreDraft() && !restoreSent()) recall();
    fields.forEach(function (ff) {
      if (ff.dataset.type === 'multiplierField') updateMult(ff);
    });
    updateTotal();
    renderAllPN();
    renderAllPL();
    if (root.dataset.live) RZ.live(root.dataset.live, 30000, applyLive);
  });
})();
