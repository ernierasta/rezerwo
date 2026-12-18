// n_ticket.js - edytor biletu PDF (tmpl/n_ticket.html, tickets_ui.go).
//
// Projekt to JSON TicketDesign (tickets.go): wysokość h, kolor accent,
// początek nazwy plików file i elementy items [{k, on, size, stub, text,
// mode}] w kolejności na bilecie. Edytor rysuje karty elementów w dwóch
// kolumnach (część główna i odcinek), a po każdej zmianie prosi serwer
// o podgląd: ten sam układ co w PDF, więc widać dokładnie gotowy bilet.
// Kliknięcie elementu na podglądzie pokazuje jego kartę, najechanie na
// kartę podświetla element na bilecie.

document.addEventListener('DOMContentLoaded', function () {
  'use strict';

  var root = document.getElementById('tkd');
  var id = root.dataset.eventId;
  var t = RZ.t;
  var data = JSON.parse(document.getElementById('tk-data').textContent);
  var design = clone(data.design);
  var saved = JSON.stringify(design);

  var prev = document.getElementById('tk-prev');
  var lists = {main: document.getElementById('tk-main'), stub: document.getElementById('tk-stub')};
  var state = document.getElementById('tk-state');
  var warn = document.getElementById('tk-warn');
  var SIZES = ['s', 'm', 'l', 'xl'];
  var current = null; // element podświetlony na podglądzie

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  function item(k) {
    for (var i = 0; i < design.items.length; i++) if (design.items[i].k === k) return design.items[i];
    return null;
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  // --- karty elementów -------------------------------------------------------

  function render() {
    lists.main.textContent = '';
    lists.stub.textContent = '';
    ['main', 'stub'].forEach(function (side) {
      var mine = design.items.filter(function (it) { return !!it.stub === (side === 'stub'); });
      mine.forEach(function (it, i) { lists[side].appendChild(card(it, i, mine.length)); });
      if (!mine.length) lists[side].appendChild(el('p', 'tkd-empty', t('ticket.empty')));
    });
    syncOpts();
  }

  function card(it, pos, count) {
    var c = el('div', 'tki' + (it.on ? '' : ' off'));
    c.dataset.k = it.k;

    var h = el('div', 'tki-h');
    var lab = el('label', 'tki-on');
    var box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = !!it.on;
    box.addEventListener('change', function () {
      it.on = box.checked;
      changed(true);
    });
    lab.appendChild(box);
    lab.appendChild(el('b', '', t('ticket.item.' + it.k)));
    h.appendChild(lab);

    var mv = el('span', 'tki-mv');
    mv.appendChild(moveBtn('↑', t('ticket.up'), pos === 0, function () { move(it, -1); }));
    mv.appendChild(moveBtn('↓', t('ticket.down'), pos === count - 1, function () { move(it, 1); }));
    var side = moveBtn(it.stub ? '←' : '→', it.stub ? t('ticket.to_main') : t('ticket.to_stub'), false, function () {
      it.stub = !it.stub;
      // na koniec listy po drugiej stronie
      design.items.splice(design.items.indexOf(it), 1);
      design.items.push(it);
      changed(true, it.k);
    });
    side.classList.add('side');
    mv.appendChild(side);
    h.appendChild(mv);
    c.appendChild(h);

    if (it.on) c.appendChild(body(it));

    c.addEventListener('mouseenter', function () { highlight(it.k); });
    c.addEventListener('mouseleave', function () { highlight(null); });
    c.addEventListener('focusin', function () { highlight(it.k); });
    return c;
  }

  function moveBtn(sym, title, disabled, fn) {
    var b = el('button', 'tki-btn', sym);
    b.type = 'button';
    b.title = title;
    b.setAttribute('aria-label', title);
    b.disabled = disabled;
    b.addEventListener('click', fn);
    return b;
  }

  // move przesuwa element o krok wśród elementów tej samej części
  function move(it, dir) {
    var same = design.items.filter(function (x) { return !!x.stub === !!it.stub; });
    var other = same[same.indexOf(it) + dir];
    if (!other) return;
    var a = design.items.indexOf(it), b = design.items.indexOf(other);
    design.items[a] = other;
    design.items[b] = it;
    changed(true, it.k);
  }

  function body(it) {
    var b = el('div', 'tki-b');

    if (it.k === 'qr') {
      b.appendChild(seg(['s', 'm', 'l', 'xl'], it.size, function (v) { it.size = v; changed(); }, 'ticket.size_'));
      b.appendChild(el('small', '', t('ticket.qr_hint')));
      return b;
    }
    b.appendChild(seg(SIZES, it.size, function (v) { it.size = v; changed(); }, 'ticket.size_'));

    switch (it.k) {
      case 'name':
      case 'org':
        b.appendChild(textInput(it, it.k === 'name' ? data.event : data.org, t('ticket.own_text')));
        break;
      case 'date':
        b.appendChild(textInput(it, t('ticket.time_ph'), t('ticket.time')));
        b.appendChild(el('small', '', data.date ? t('ticket.date_hint', data.date) : t('ticket.date_none')));
        break;
      case 'text':
        var ta = document.createElement('textarea');
        ta.className = 'inp';
        ta.rows = 3;
        ta.value = it.text || '';
        ta.placeholder = t('ticket.text_ph');
        ta.setAttribute('aria-label', t('ticket.item.text'));
        ta.addEventListener('input', function () { it.text = ta.value; changed(); });
        b.appendChild(ta);
        break;
      case 'table':
        b.appendChild(seg(['', 'number'], it.mode || '', function (v) { it.mode = v; changed(); }, 'ticket.table_'));
        b.appendChild(el('small', '', t('ticket.table_hint')));
        break;
      case 'room':
        b.appendChild(el('small', '', t('ticket.room_hint')));
        break;
      case 'price':
        b.appendChild(el('small', '', t('ticket.price_hint')));
        break;
      case 'seat':
        b.appendChild(el('small', '', t('ticket.seat_hint')));
        break;
    }
    return b;
  }

  function textInput(it, ph, label) {
    var w = el('div', 'tki-f');
    var l = el('label', '', label);
    var inp = document.createElement('input');
    inp.className = 'inp';
    inp.value = it.text || '';
    inp.placeholder = ph || '';
    inp.maxLength = 300;
    inp.id = 'tk-in-' + it.k;
    l.htmlFor = inp.id;
    inp.addEventListener('input', function () { it.text = inp.value; changed(); });
    w.appendChild(l);
    w.appendChild(inp);
    return w;
  }

  function seg(values, cur, onPick, prefix) {
    var s = el('div', 'seg');
    s.setAttribute('role', 'radiogroup');
    values.forEach(function (v) {
      var b = el('button', v === cur ? 'on' : '', t(prefix + (v || 'name')));
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', v === cur ? 'true' : 'false');
      b.addEventListener('click', function () {
        s.querySelectorAll('button').forEach(function (x) {
          x.classList.toggle('on', x === b);
          x.setAttribute('aria-checked', x === b ? 'true' : 'false');
        });
        onPick(v);
      });
      s.appendChild(b);
    });
    return s;
  }

  // --- ustawienia całego biletu ------------------------------------------------

  var heightSeg = document.getElementById('tk-height');
  var accent = document.getElementById('tk-accent');
  var file = document.getElementById('tk-file');

  function syncOpts() {
    heightSeg.querySelectorAll('button').forEach(function (b) {
      b.classList.toggle('on', b.dataset.v === design.h);
    });
    accent.querySelectorAll('button').forEach(function (b) {
      var on = b.dataset.v === (design.accent || '');
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    file.value = design.file || '';
    file.placeholder = data.event;
  }

  heightSeg.addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    design.h = b.dataset.v;
    syncOpts();
    changed();
  });
  accent.addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    design.accent = b.dataset.v;
    syncOpts();
    changed();
  });
  file.addEventListener('input', function () { design.file = file.value; changed(); });

  document.getElementById('tk-reset').addEventListener('click', function () {
    design = clone(data['default']);
    changed(true);
    RZ.toast(t('ticket.reset_done'));
  });

  // --- podgląd ---------------------------------------------------------------------

  var timer = null, seq = 0;

  // changed: projekt się zmienił; rebuild - karty do przerysowania
  // (kolejność, włączenie); focusK - karta, która dostaje fokus
  function changed(rebuild, focusK) {
    if (rebuild) {
      render();
      if (focusK) {
        var b = root.querySelector('.tki[data-k="' + focusK + '"] .tki-btn.side');
        if (b) b.focus();
      }
    }
    dirty();
    clearTimeout(timer);
    timer = setTimeout(preview, 180);
  }

  function dirty() {
    var d = JSON.stringify(design) !== saved;
    state.textContent = d ? t('ticket.unsaved') : '';
  }

  function preview() {
    var my = ++seq;
    RZ.postJSON('/api/events/' + id + '/ticket/preview', {design: design}).then(function (r) {
      if (my !== seq) return; // przyszła nowsza zmiana
      prev.innerHTML = r.svg;
      highlight(current);
      var files = document.getElementById('tk-files');
      files.textContent = t('ticket.files', [r.sheet, r.one]);
      files.dataset.sheet = r.sheet;
      document.getElementById('tk-perpage').textContent = t('ticket.per_page', r.per_page);
      document.getElementById('tk-file-hint').textContent = r.file_cut ? t('ticket.file_cut', 60) : t('ticket.file_hint');
      document.getElementById('tk-file-hint').classList.toggle('miss', !!r.file_cut);
      warn.textContent = '';
      (r.cut || []).forEach(function (k) {
        var li = el('li', '', t('ticket.cut', t('ticket.item.' + k)));
        li.dataset.k = k;
        warn.appendChild(li);
      });
      warn.hidden = !(r.cut && r.cut.length);
      root.querySelectorAll('.tki').forEach(function (c) {
        c.classList.toggle('cut', (r.cut || []).indexOf(c.dataset.k) >= 0);
      });
    }).catch(function (err) {
      if (my === seq) RZ.toast(err.message);
    });
  }

  function highlight(k) {
    current = k;
    prev.querySelectorAll('g[data-k]').forEach(function (g) {
      g.classList.toggle('hl', g.dataset.k === k);
    });
  }

  // klik w element biletu: jego karta
  prev.addEventListener('click', function (e) {
    var g = e.target.closest('g[data-k]');
    if (!g) return;
    var c = root.querySelector('.tki[data-k="' + g.dataset.k + '"]');
    if (!c) return;
    c.scrollIntoView({block: 'center', behavior: 'smooth'});
    c.classList.remove('flash');
    void c.offsetWidth; // ponowne odtworzenie animacji
    c.classList.add('flash');
    var f = c.querySelector('textarea, input.inp') || c.querySelector('input');
    if (f) f.focus({preventScroll: true});
  });

  // --- zapis i próbny PDF -------------------------------------------------------------

  function save() {
    RZ.postJSON('/api/events/' + id + '/ticket', {design: design}).then(function () {
      saved = JSON.stringify(design);
      dirty();
      RZ.toast(t('ticket.saved'));
    }).catch(function (err) { RZ.toast(err.message); });
  }

  document.getElementById('tk-save').addEventListener('click', save);
  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && e.key === 's') {
      e.preventDefault();
      save();
    }
  });

  document.getElementById('tk-pdf').addEventListener('click', function () {
    var btn = this;
    btn.disabled = true;
    fetch('/api/events/' + id + '/ticket/sample.pdf', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({design: design})
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.blob();
    }).then(function (blob) {
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = (document.getElementById('tk-files').dataset.sheet || 'bilety.pdf');
      a.target = '_blank';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 60000);
    }).catch(function (err) {
      RZ.toast(err.message);
    }).then(function () { btn.disabled = false; });
  });

  RZ.loadLocale(document.documentElement.lang || 'pl').then(function () {
    render();
    preview();
  });
});
