// n_ticket.js - edytor biletu PDF (tmpl/n_ticket.html, tickets_ui.go).
//
// Projekt to JSON TicketDesign (tickets.go): wysokość h, kolor accent,
// początek nazwy plików file, tło bg {t, c1, c2, dir, img, fade} i elementy
// items [{k, on, size, stub, text, mode, b, i, u, color, label, fields}]
// w kolejności na bilecie. Edytor rysuje karty elementów w dwóch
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
    var sizeLabel = function (v) { return t('ticket.size_' + v); };

    if (it.k === 'qr') {
      var qrow = el('div', 'tki-fmt');
      qrow.appendChild(seg(SIZES, it.size, function (v) { it.size = v; changed(); }, sizeLabel));
      qrow.appendChild(alignSeg(it));
      b.appendChild(qrow);
      b.appendChild(el('small', '', t('ticket.qr_hint')));
      return b;
    }
    if (it.k === 'img') {
      var irow = el('div', 'tki-fmt');
      irow.appendChild(seg(SIZES, it.size, function (v) { it.size = v; changed(); }, sizeLabel));
      irow.appendChild(alignSeg(it));
      b.appendChild(irow);
      imgBody(it, b);
      return b;
    }
    var row = el('div', 'tki-fmt');
    row.appendChild(seg(SIZES, it.size, function (v) { it.size = v; changed(); }, sizeLabel));
    row.appendChild(styleToggles(it));
    row.appendChild(alignSeg(it));
    row.appendChild(colorPick(it));
    b.appendChild(row);

    switch (it.k) {
      case 'name':
        b.appendChild(textInput(it, data.event, t('ticket.name_own')));
        b.appendChild(el('small', '', t('ticket.name_hint', data.event)));
        break;
      case 'org':
        b.appendChild(textInput(it, data.org, t('ticket.own_text')));
        break;
      case 'date':
        b.appendChild(seg(['', 'long'], it.mode || '', function (v) { it.mode = v; changed(); }, function (v) {
          var ex = v === 'long' ? data.date_long : data.date;
          return t(v === 'long' ? 'ticket.date_long' : 'ticket.date_num') + (ex ? ' · ' + ex : '');
        }));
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
        b.appendChild(seg(['', 'number'], it.mode || '', function (v) { it.mode = v; changed(); }, function (v) {
          return t('ticket.table_' + (v || 'name'));
        }));
        b.appendChild(labelInput(it, data.table_label, t('ticket.label_table')));
        b.appendChild(el('small', '', t('ticket.table_hint')));
        break;
      case 'addons':
        addonsBody(it, b);
        break;
      case 'room':
        b.appendChild(el('small', '', t('ticket.room_hint')));
        break;
      case 'price':
        b.appendChild(el('small', '', t('ticket.price_hint')));
        break;
      case 'seat':
        b.appendChild(labelInput(it, data.seat_label, t('ticket.label_seat')));
        b.appendChild(el('small', '', t('ticket.seat_hint')));
        break;
    }
    return b;
  }

  // wyrównanie: brak wyboru = jak część biletu (bilet do lewej, odcinek do
  // środka); kod QR w części głównej stoi z boku, więc tylko lewo/prawo
  var ALIGN_ICON = {
    l: 'M2 3h12M2 6.5h8M2 10h12M2 13.5h8',
    c: 'M2 3h12M4 6.5h8M2 10h12M4 13.5h8',
    r: 'M2 3h12M6 6.5h8M2 10h12M6 13.5h8'
  };
  function alignSeg(it) {
    var sideQR = it.k === 'qr' && !it.stub;
    var vals = sideQR ? ['l', 'r'] : ['l', 'c', 'r'];
    var cur = it.al || (sideQR ? 'r' : (it.stub ? 'c' : 'l'));
    if (sideQR && cur === 'c') cur = 'r';
    var w = el('div', 'seg tki-al');
    w.setAttribute('role', 'radiogroup');
    w.setAttribute('aria-label', t('ticket.align'));
    vals.forEach(function (v) {
      var btn = el('button', v === cur ? 'on' : '');
      btn.type = 'button';
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', v === cur ? 'true' : 'false');
      btn.title = t('ticket.align_' + v);
      btn.setAttribute('aria-label', t('ticket.align_' + v));
      btn.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="' + ALIGN_ICON[v] + '"/></svg>';
      btn.addEventListener('click', function () {
        it.al = v;
        w.querySelectorAll('button').forEach(function (x) {
          x.classList.toggle('on', x === btn);
          x.setAttribute('aria-checked', x === btn ? 'true' : 'false');
        });
        changed();
      });
      w.appendChild(btn);
    });
    return w;
  }

  // B, I, U - przełączniki kroju napisu
  function styleToggles(it) {
    var w = el('div', 'seg tki-st');
    [['b', 'B', 'ticket.bold'], ['i', 'I', 'ticket.italic'], ['u', 'U', 'ticket.under']].forEach(function (d) {
      var btn = el('button', 'st-' + d[0] + (it[d[0]] ? ' on' : ''), d[1]);
      btn.type = 'button';
      btn.title = t(d[2]);
      btn.setAttribute('aria-label', t(d[2]));
      btn.setAttribute('aria-pressed', it[d[0]] ? 'true' : 'false');
      btn.addEventListener('click', function () {
        it[d[0]] = !it[d[0]];
        btn.classList.toggle('on', !!it[d[0]]);
        btn.setAttribute('aria-pressed', it[d[0]] ? 'true' : 'false');
        changed();
      });
      w.appendChild(btn);
    });
    return w;
  }

  // kolor napisu: domyślny (jak cały bilet) albo własny
  function defaultColor(it) {
    return (it.k === 'name' || it.k === 'seat') && design.accent ? design.accent : (design.ink || '#1c1c1e');
  }

  function colorPick(it) {
    var w = el('div', 'tki-col');
    var auto = el('button', 'tki-auto' + (it.color ? '' : ' on'), t('ticket.color_auto'));
    auto.type = 'button';
    auto.title = t('ticket.color_auto_hint');
    var inp = document.createElement('input');
    inp.type = 'color';
    inp.className = 'tki-cp' + (it.color ? ' on' : '');
    inp.value = it.color || defaultColor(it);
    inp.title = t('ticket.color');
    inp.setAttribute('aria-label', t('ticket.color'));
    inp.addEventListener('input', function () {
      it.color = inp.value;
      auto.classList.remove('on');
      inp.classList.add('on');
      changed();
    });
    auto.addEventListener('click', function () {
      it.color = '';
      inp.value = defaultColor(it);
      auto.classList.add('on');
      inp.classList.remove('on');
      changed();
    });
    w.appendChild(inp);
    w.appendChild(auto);
    return w;
  }

  // napis przed numerem miejsca / stołu: brak label = domyślny z języka
  // imprezy, pusty = sam numer
  function labelInput(it, def, label) {
    var w = textInput(it, t('ticket.label_none'), label, 'label');
    var inp = w.querySelector('input');
    inp.value = it.label == null ? def : it.label;
    inp.maxLength = 60;
    w.appendChild(el('small', '', t('ticket.label_hint', def)));
    return w;
  }

  // obrazek na bilecie: wgranie albo wybór z obrazków organizacji
  function imgBody(it, b) {
    var row = el('div', 'tki-img');
    var thumb = document.createElement('img');
    thumb.alt = '';
    var name = el('small', '', '');
    function sync() {
      if (it.img) {
        thumb.src = data.media + it.img.split('/').map(encodeURIComponent).join('/');
        thumb.hidden = false;
        name.textContent = it.img;
      } else {
        thumb.removeAttribute('src');
        thumb.hidden = true;
        name.textContent = t('ticket.img_none');
      }
    }
    function pick(n) {
      it.img = n;
      sync();
      changed(true, it.k);
    }
    var file = document.createElement('input');
    file.type = 'file';
    file.accept = 'image/png,image/jpeg,image/gif,image/webp';
    file.hidden = true;
    file.addEventListener('change', function () {
      var f = file.files && file.files[0];
      file.value = '';
      if (!f) return;
      name.textContent = t('banner.uploading');
      RZ.uploadMedia(f).then(function (r) { pick(r.name); })
        .catch(function (err) { sync(); RZ.toast(err.message); });
    });
    var up = el('button', 'btn quiet sm', t('banner.upload'));
    up.type = 'button';
    up.addEventListener('click', function () { file.click(); });
    var choose = el('button', 'btn quiet sm', t('banner.choose'));
    choose.type = 'button';
    choose.addEventListener('click', function () {
      RZ.mediaMenu(choose, it.img, function (f) { pick(f.name); });
    });
    var btns = el('div', 'bp-btns');
    btns.appendChild(up);
    btns.appendChild(choose);
    if (it.img) {
      var del = el('button', 'link', t('banner.remove'));
      del.type = 'button';
      del.addEventListener('click', function () { pick(''); });
      btns.appendChild(del);
    }
    var side = el('div', '');
    side.appendChild(btns);
    side.appendChild(name);
    row.appendChild(thumb);
    row.appendChild(side);
    row.appendChild(file);
    b.appendChild(row);
    b.appendChild(el('small', '', t('ticket.img_hint')));
    sync();
  }

  function addonsBody(it, b) {
    if (!data.addons.length) {
      b.appendChild(el('small', '', t('ticket.addons_none')));
      return;
    }
    b.appendChild(seg(['', 'value'], it.mode || '', function (v) { it.mode = v; changed(); }, function (v) {
      return t(v ? 'ticket.addons_value' : 'ticket.addons_label');
    }));
    var box = el('div', 'tki-fields');
    box.appendChild(el('span', 'tki-fl', t('ticket.addons_fields')));
    var all = data.addons.map(function (f) { return f.name; });
    var on = function (n) { return !it.fields || !it.fields.length || it.fields.indexOf(n) >= 0; };
    data.addons.forEach(function (f) {
      var lab = el('label', 'check');
      var c = document.createElement('input');
      c.type = 'checkbox';
      c.checked = on(f.name);
      c.addEventListener('change', function () {
        var picked = all.filter(function (n) {
          return n === f.name ? c.checked : on(n);
        });
        // wszystkie zaznaczone = puste (nowe pola też trafią na bilet)
        it.fields = picked.length === all.length ? [] : picked;
        if (!picked.length) it.fields = ['-'];
        changed();
      });
      lab.appendChild(c);
      lab.appendChild(el('span', '', f.label || f.name));
      box.appendChild(lab);
    });
    b.appendChild(box);
    b.appendChild(el('small', '', t('ticket.addons_hint')));
  }

  // textInput - pole tekstowe dla it[key] (domyślnie it.text)
  function textInput(it, ph, label, key) {
    key = key || 'text';
    var w = el('div', 'tki-f');
    var l = el('label', '', label);
    var inp = document.createElement('input');
    inp.className = 'inp';
    inp.value = it[key] || '';
    inp.placeholder = ph || '';
    inp.maxLength = 300;
    inp.id = 'tk-in-' + it.k + '-' + key;
    l.htmlFor = inp.id;
    inp.addEventListener('input', function () { it[key] = inp.value; changed(); });
    w.appendChild(l);
    w.appendChild(inp);
    return w;
  }

  function seg(values, cur, onPick, label) {
    var s = el('div', 'seg');
    s.setAttribute('role', 'radiogroup');
    values.forEach(function (v) {
      var b = el('button', v === cur ? 'on' : '', label(v));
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

  var accentOwn = document.getElementById('tk-accent-own');
  var gapSeg = document.getElementById('tk-gap');
  var ink = document.getElementById('tk-ink');
  var inkAuto = document.getElementById('tk-ink-auto');
  var themes = document.getElementById('tk-themes');

  function syncOpts() {
    heightSeg.querySelectorAll('button').forEach(function (b) {
      b.classList.toggle('on', b.dataset.v === design.h);
    });
    gapSeg.querySelectorAll('button').forEach(function (b) {
      var on = b.dataset.v === (design.gap || '');
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    var known = false;
    accent.querySelectorAll('button').forEach(function (b) {
      var on = b.dataset.v === (design.accent || '');
      known = known || on;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    accentOwn.value = design.accent || '#1c1c1e';
    accentOwn.classList.toggle('on', !known);
    ink.value = design.ink || '#1c1c1e';
    ink.classList.toggle('on', !!design.ink);
    inkAuto.classList.toggle('on', !design.ink);
    var cur = currentTheme();
    themes.querySelectorAll('.tkt').forEach(function (b) {
      b.classList.toggle('on', b.dataset.v === cur);
      b.setAttribute('aria-current', b.dataset.v === cur ? 'true' : 'false');
    });
    file.value = design.file || '';
    var nm = item('name');
    file.placeholder = nm && nm.on && nm.text ? nm.text : data.event;
    syncBg();
  }

  // --- tło ---------------------------------------------------------------------------

  var bgBox = document.getElementById('tk-bg');
  var bgType = document.getElementById('tk-bg-type');
  var bgC1 = document.getElementById('tk-bg-c1');
  var bgC2 = document.getElementById('tk-bg-c2');
  var bgDir = document.getElementById('tk-bg-dir');
  var bgFade = document.getElementById('tk-bg-fade');
  var bgName = document.getElementById('tk-bg-name');
  var bgThumb = document.getElementById('tk-bg-thumb');
  var bgFile = document.getElementById('tk-bg-file');

  function bg() {
    if (!design.bg) design.bg = {};
    return design.bg;
  }

  function syncBg() {
    var b = bg(), ty = b.t || '';
    bgBox.dataset.t = ty;
    bgType.querySelectorAll('button').forEach(function (x) {
      x.classList.toggle('on', x.dataset.v === ty);
      x.setAttribute('aria-checked', x.dataset.v === ty ? 'true' : 'false');
    });
    bgDir.querySelectorAll('button').forEach(function (x) {
      x.classList.toggle('on', x.dataset.v === (b.dir || 'h'));
    });
    bgC1.value = b.c1 || (ty === 'color' ? '#fdf6e3' : '#ffffff');
    bgC2.value = b.c2 || '#dbeafe';
    bgFade.value = b.fade || 0;
    document.getElementById('tk-bg-fade-v').textContent = (b.fade || 0) + ' %';
    bgName.textContent = b.img || t('ticket.bg_img_none');
    if (b.img) {
      bgThumb.src = data.media + b.img.split('/').map(encodeURIComponent).join('/');
      bgThumb.hidden = false;
    } else {
      bgThumb.removeAttribute('src');
      bgThumb.hidden = true;
    }
  }

  bgType.addEventListener('click', function (e) {
    var x = e.target.closest('button');
    if (!x) return;
    var b = bg();
    b.t = x.dataset.v;
    if (b.t === 'color' && !b.c1) b.c1 = '#fdf6e3';
    if (b.t === 'grad') {
      b.c1 = b.c1 || '#ffffff';
      b.c2 = b.c2 || '#dbeafe';
      b.dir = b.dir || 'h';
    }
    syncBg();
    changed();
  });
  bgDir.addEventListener('click', function (e) {
    var x = e.target.closest('button');
    if (!x) return;
    bg().dir = x.dataset.v;
    syncBg();
    changed();
  });
  bgC1.addEventListener('input', function () { bg().c1 = bgC1.value; changed(); });
  bgC2.addEventListener('input', function () { bg().c2 = bgC2.value; changed(); });
  bgFade.addEventListener('input', function () {
    bg().fade = parseInt(bgFade.value, 10) || 0;
    document.getElementById('tk-bg-fade-v').textContent = bg().fade + ' %';
    changed();
  });
  function setBgImg(name) {
    bg().t = 'img';
    bg().img = name;
    syncBg();
    changed();
  }
  document.getElementById('tk-bg-up').addEventListener('click', function () { bgFile.click(); });
  bgFile.addEventListener('change', function () {
    var f = bgFile.files && bgFile.files[0];
    bgFile.value = '';
    if (!f) return;
    bgName.textContent = t('banner.uploading');
    RZ.uploadMedia(f).then(function (r) { setBgImg(r.name); })
      .catch(function (err) { syncBg(); RZ.toast(err.message); });
  });
  document.getElementById('tk-bg-choose').addEventListener('click', function () {
    RZ.mediaMenu(this, bg().img, function (f) { setBgImg(f.name); });
  });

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
    changed(true);
  });
  file.addEventListener('input', function () { design.file = file.value; changed(); });

  gapSeg.addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    design.gap = b.dataset.v;
    syncOpts();
    changed();
  });
  accentOwn.addEventListener('input', function () {
    design.accent = accentOwn.value;
    syncOpts();
    changed(true);
  });
  ink.addEventListener('input', function () {
    design.ink = ink.value;
    syncOpts();
    changed(true);
  });
  inkAuto.addEventListener('click', function () {
    design.ink = '';
    syncOpts();
    changed(true);
  });

  // --- gotowe style (tickets_themes.go) ---------------------------------------------

  function sameBg(a, b) {
    a = a || {};
    b = b || {};
    return (a.t || '') === (b.t || '') && (a.c1 || '') === (b.c1 || '') &&
      (a.c2 || '') === (b.c2 || '') && (a.dir || '') === (b.dir || '');
  }

  // currentTheme - styl, którego kolory ma projekt ("" = własne)
  function currentTheme() {
    for (var i = 0; i < data.themes.length; i++) {
      var th = data.themes[i];
      if ((design.accent || '') === th.accent && (design.ink || '') === th.ink && sameBg(design.bg, th.bg)) {
        var own = design.items.some(function (it) { return it.color; });
        return own ? '' : th.key;
      }
    }
    return '';
  }

  themes.addEventListener('click', function (e) {
    var b = e.target.closest('.tkt');
    if (!b) return;
    var th = data.themes.filter(function (x) { return x.key === b.dataset.v; })[0];
    if (!th) return;
    design.accent = th.accent;
    design.ink = th.ink;
    design.bg = clone(th.bg || {});
    // własne kolory napisów ustępują kolorom stylu; krój zostaje
    design.items.forEach(function (it) { it.color = ''; });
    changed(true);
  });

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
