// n_fields.js - designer pól formularza (tmpl/n_fields.html, forms_fields.go).
//
// Model to lista pól w formacie formBuildera (tak jak w formtemplates.content)
// plus pola pomocnicze z podkreślnikiem, których nie zapisujemy:
//   _id    numer pola w tej sesji
//   _orig  nazwa pola w bazie (do zmian nazw bez utraty odpowiedzi)
//   _new   pole jeszcze niezapisane - nazwa idzie za etykietą
//   _w     szerokość 1-12 (col-md-N), _nr - zacznij nowy wiersz
// Przy zapisie szerokości zamieniają się z powrotem na klasy row-N col-md-N.
// Warunki (show_if, depends_on, when przy opcjach - formconds.go) odwołują
// się do nazw pól i wartości opcji; zmiana nazwy czy opcji poprawia odwołania.

(function () {
  'use strict';

  var root = document.getElementById('fd');
  if (!root) return;

  var t = RZ.t;
  var formID = root.dataset.formId;
  var isAddons = root.dataset.addons === '1';
  var currency = root.dataset.currency || 'CZK';
  var canvas = document.getElementById('fd-canvas');
  var props = document.getElementById('fd-props');
  var btnSave = document.getElementById('fd-save');
  var btnUndo = document.getElementById('fd-undo');
  var btnRedo = document.getElementById('fd-redo');
  var stateEl = document.getElementById('fd-state');
  var draftKey = 'rezerwo.fields.' + formID;
  var panelMode = root.dataset.panelMode || 'text';
  var SUMMABLE = ['number', 'multiplierField', 'select', 'radio-group', 'checkbox-group'];

  var ROLE = {name: 'name-REQUIRED', surname: 'surname-REQUIRED', email: 'email-REQUIRED'};
  // formularz zamówienia (orderform.go): dane osoby to pola systemowe; e-mail,
  // imię i nazwisko są zawsze (LOCKED), telefon i uwagi można usunąć
  var LOCKED = ['email', 'name', 'surname'];
  if (isAddons) { ROLE.phone = 'phone-ROLE'; ROLE.notes = 'notes-ROLE'; }
  var PERSEAT = '-perseat';
  var MULTI = '-multi'; // gość dokłada kolejne wpisy "+" (MULTISUFFIX w addons.go)
  function hasSuffix(f, suf) { return !!(f.name && f.name.slice(-suf.length) === suf); }
  function baseName(name) {
    if (name.slice(-PERSEAT.length) === PERSEAT) return name.slice(0, -PERSEAT.length);
    if (name.slice(-MULTI.length) === MULTI) return name.slice(0, -MULTI.length);
    return name;
  }
  var INPUTS = ['text', 'textarea', 'number', 'date', 'select', 'radio-group', 'checkbox-group', 'multiplierField', 'vipField'];
  // VIP - pole "Bilety VIP" formularza zamówienia (vip.go): liczba biletów
  // i nazwa firmy, najwyżej jedno w formularzu
  var VIP = 'vipField';
  // podsumowanie braków (people_summary.go), SUMLIMIT jak w Go
  var PEOPLESUM = 'peoplesum';
  var SUMLIMIT = 6;
  // pola, które gość może dokładać przyciskiem "+" (multiOK w addons.go)
  var MULTI_OK = ['text', 'textarea', 'select'];
  var CHOICE = ['select', 'radio-group', 'checkbox-group'];
  var PLAIN = ['text', 'textarea', 'number', 'date'];
  // linia oddzielacza i podkreślenie nagłówka (lineLook w formdef.go)
  var LINES = ['solid', 'dashed', 'dotted', 'double', 'thick'];
  var LINE_COLORS = ['#2c3440', '#8a94a3', '#b23b3b', '#c7832b', '#2e7d4f', '#2463a6', '#7a4fa8'];
  var WIDTHS = [[12, '1'], [9, '¾'], [8, '⅔'], [6, '½'], [4, '⅓'], [3, '¼']];

  var fields = [];
  var moneyId = 0;
  var sel = 0;
  var uid = 0;
  var counts = (window.FD_DATA && FD_DATA.counts) || {};
  var stats = (window.FD_DATA && FD_DATA.stats) || {};
  var savedSig = '';
  var undoStack = [], redoStack = [], current = null, lastKey = '', lastTime = 0;
  var dragSrc = null;
  var trying = false, tryConds = null;
  var msel = [], anchor = 0, ptrDown = false; // edycja zbiorcza: zaznaczone pola
  var btnTry = document.getElementById('fd-try');

  // --- pomocnicze --------------------------------------------------------

  function esc(s) {
    return String(s === undefined || s === null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function isInput(type) { return INPUTS.indexOf(type) >= 0; }
  function byId(id) { for (var i = 0; i < fields.length; i++) if (fields[i]._id === id) return fields[i]; return null; }
  function indexOfId(id) { for (var i = 0; i < fields.length; i++) if (fields[i]._id === id) return i; return -1; }
  function roleOf(f) {
    for (var k in ROLE) if (f.name === ROLE[k]) return k;
    return '';
  }
  // locked - pole formularza zamówienia, którego nie da się usunąć
  function locked(f) { return isAddons && LOCKED.indexOf(roleOf(f)) >= 0; }
  function isReserved(name) { for (var k in ROLE) if (name === ROLE[k]) return true; return false; }
  // inPanel - czy pole trafi do panelu informacyjnego (fieldInPanel w
  // form_stats.go): w trybie automatycznym domyślnie pola z liczbami i opcjami,
  // w pozostałych tylko te z włączonym przełącznikiem.
  function inPanel(f) {
    if (!isInput(f.type) || roleOf(f)) return false;
    if (f.panel !== undefined) return !!f.panel;
    return panelMode === 'auto' && SUMMABLE.indexOf(f.type) >= 0;
  }

  // atField - stan pola pokazany przy polu zamiast w panelu (panel_place,
  // AttachFieldStats w form_stats.go)
  function atField(f) {
    return !isAddons && (panelMode === 'auto' || panelMode === 'fields') && inPanel(f) && f.panel_place === 'field';
  }

  // optStat - liczba przy opcji (pole ze stanem przy polu), albo ''
  function optStat(f, label, inSelect) {
    if (!atField(f) || (f.panel_only && f.panel_only !== label)) return '';
    var s = stats[f._orig] || {};
    var n = (s.o && s.o[label]) || 0;
    var g = Number(f.panel_goal) || 0;
    var txt = n + (g ? ' / ' + g : '');
    if (inSelect) return ' (' + esc(txt) + ')';
    return ' <small class="opt-stat' + (g && n >= g ? ' done' : '') + '">' + esc(txt) + '</small>';
  }

  // statHTML - wiersz stanu pod polem bez opcji (szablon "ffstat")
  function statHTML(f) {
    if (!atField(f) || CHOICE.indexOf(f.type) >= 0) return '';
    var v = (stats[f._orig] || {}).v || '0';
    var g = Number(f.panel_goal) || 0;
    var done = g > 0 && parseFloat(v) >= g;
    var p = g ? Math.min(100, Math.floor(parseFloat(v) * 100 / g)) : 0;
    return '<div class="ff-stat' + (done ? ' done' : '') + '"><span>' + esc(g ? t('gform.stat_goal', [v, g]) : t('gform.stat', v)) + '</span>' +
      (g ? '<i class="ip-bar' + (done ? ' done' : '') + '"><i style="width:' + p + '%"></i></i>' : '') + '</div>';
  }

  function answersOf(f) { return f._orig ? (counts[f._orig] || 0) : 0; }

  // --- warunki: pola warunkowe i zależne opcje (formconds.go) --------------

  function isChoice(f) { return CHOICE.indexOf(f.type) >= 0; }
  function optValue(o) { return o.value || plain(o.label); }
  function byName(name) {
    for (var i = 0; i < fields.length; i++) if (fields[i].name === name && isInput(fields[i].type)) return fields[i];
    return null;
  }

  // parentsFor - pola wyboru nad polem i: od nich może zależeć
  function parentsFor(i) {
    return fields.slice(0, i).filter(function (p) { return isChoice(p) && p.name; });
  }

  // sectionOf - nagłówek, pod którym stoi pole i (albo null)
  function sectionOf(i) {
    for (var j = i - 1; j >= 0; j--) if (fields[j].type === 'header') return fields[j];
    return null;
  }

  // effCond - warunek pola: własny albo sekcji (FieldConds w formconds.go)
  function effCond(f) {
    if (roleOf(f)) return null;
    if (f.show_if) return f.show_if;
    if (f.type === 'header') return null;
    var h = sectionOf(indexOfId(f._id));
    return (h && h.show_if) || null;
  }

  function depOf(f) { return isChoice(f) && f.depends_on ? f.depends_on : ''; }

  // condProblem - opis błędu warunku pola albo '' (checkConds w formconds.go)
  function condProblem(f) {
    if (isAddons) return '';
    var ok = parentsFor(indexOfId(f._id)).map(function (p) { return p.name; });
    if (f.show_if && !roleOf(f)) {
      if (ok.indexOf(f.show_if.field) < 0) return t('fields.cond_bad');
      if (!(f.show_if.values || []).length) return t('fields.cond_novalues');
    }
    if (depOf(f) && ok.indexOf(f.depends_on) < 0) return t('fields.cond_bad');
    return '';
  }

  function condText(c) {
    var p = byName(c.field);
    var labels = (c.values || []).map(function (v) {
      var o = p && (p.values || []).filter(function (x) { return optValue(x) === v; })[0];
      return o ? o.label : v;
    });
    return (p ? plain(p.label) : c.field) + ': ' + labels.join(', ');
  }

  // renameRefs - pole zmieniło nazwę z old na nu
  function renameRefs(old, nu) {
    if (!old || old === nu) return;
    fields.forEach(function (x) {
      if (x.show_if && x.show_if.field === old) x.show_if.field = nu;
      if (x.depends_on === old) x.depends_on = nu;
      if (x.sum_fields) x.sum_fields = x.sum_fields.map(function (n) { return n === old ? nu : n; });
    });
  }

  // renameValue - opcja pola parent zmieniła wartość z old na nu
  function renameValue(parent, old, nu) {
    fields.forEach(function (x) {
      if (x.show_if && x.show_if.field === parent) {
        x.show_if.values = x.show_if.values.map(function (v) { return v === old ? nu : v; });
      }
      if (x.depends_on === parent) (x.values || []).forEach(function (o) { if (o.when === old) o.when = nu; });
    });
  }

  // dropRefs - pole name znika: warunki od niego też
  function dropRefs(name) {
    fields.forEach(function (x) {
      if (x.show_if && x.show_if.field === name) delete x.show_if;
      if (x.depends_on === name) delete x.depends_on;
    });
  }

  // cleanHTML zostawia w etykiecie to samo co serwer (CleanLabel w formdef.go):
  // pogrubienie, kursywę, podkreślenie, nowy wiersz i link.
  var ALLOWED = ['b', 'strong', 'i', 'em', 'u', 'br', 'a'];
  function cleanHTML(html) {
    html = html || '';
    // stare akapity mają HTML zapisany jako encje (&lt;b&gt;) - jak w CleanLabel
    if (html.indexOf('<') < 0 && html.indexOf('&lt;') >= 0) {
      var ta = document.createElement('textarea');
      ta.innerHTML = html;
      html = ta.value;
    }
    var tpl = document.createElement('template');
    tpl.innerHTML = html;
    (function walk(node) {
      Array.prototype.slice.call(node.childNodes).forEach(function (ch) {
        if (ch.nodeType === 3) return;
        if (ch.nodeType !== 1) { ch.remove(); return; }
        var tag = ch.tagName.toLowerCase();
        if (tag === 'script' || tag === 'style') { ch.remove(); return; }
        walk(ch);
        if (ALLOWED.indexOf(tag) < 0) {
          if ((tag === 'div' || tag === 'p') && ch.previousSibling) ch.parentNode.insertBefore(document.createElement('br'), ch);
          while (ch.firstChild) ch.parentNode.insertBefore(ch.firstChild, ch);
          ch.remove();
          return;
        }
        Array.prototype.slice.call(ch.attributes).forEach(function (a) {
          if (!(tag === 'a' && a.name === 'href')) ch.removeAttribute(a.name);
        });
        if (tag === 'a' && !/^(https?:|mailto:|tel:)/i.test(ch.getAttribute('href') || '')) ch.removeAttribute('href');
      });
    })(tpl.content);
    return tpl.innerHTML.replace(/&nbsp;/g, ' ').replace(/(\s|<br\s*\/?>)+$/i, '').trim();
  }

  // isBold - cały tekst etykiety pogrubiony (każdy kawałek tekstu w <b>/<strong>)
  function isBold(html) {
    var tpl = document.createElement('template');
    tpl.innerHTML = cleanHTML(html);
    var any = false, all = true;
    (function walk(node, bold) {
      Array.prototype.forEach.call(node.childNodes, function (ch) {
        if (ch.nodeType === 3) {
          if (ch.nodeValue.trim()) { any = true; if (!bold) all = false; }
        } else if (ch.nodeType === 1) {
          var tag = ch.tagName.toLowerCase();
          walk(ch, bold || tag === 'b' || tag === 'strong');
        }
      });
    })(tpl.content, false);
    return any && all;
  }

  // setBold - pogrubia całą etykietę albo zdejmuje z niej każde pogrubienie
  function setBold(html, on) {
    var tpl = document.createElement('template');
    tpl.innerHTML = cleanHTML(html);
    Array.prototype.slice.call(tpl.content.querySelectorAll('b, strong')).forEach(function (el) {
      while (el.firstChild) el.parentNode.insertBefore(el.firstChild, el);
      el.remove();
    });
    var inner = tpl.innerHTML;
    return on && inner.trim() ? '<b>' + inner + '</b>' : inner;
  }

  function plain(html) {
    var d = document.createElement('div');
    d.innerHTML = html || '';
    return (d.textContent || '').trim();
  }

  function slug(s) {
    s = plain(s).toLowerCase().replace(/ł/g, 'l');
    if (s.normalize) s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    s = s.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (s.length > 30) s = s.slice(0, 30).replace(/-+$/, '');
    return s;
  }

  function nameTaken(name, exceptId) {
    return fields.some(function (f) { return f._id !== exceptId && f.name === name; });
  }

  function uniqueName(base, exceptId) {
    base = base || 'pole';
    var n = base, i = 2;
    while (nameTaken(n, exceptId) || (counts[n] && !fields.some(function (f) { return f._orig === n; }))) {
      n = base + '-' + i++;
    }
    return n;
  }

  function currencySign(c) { return {CZK: 'Kč', EUR: '€', PLN: 'zł'}[c] || c; }

  // --- model: wczytanie i zapis ------------------------------------------

  var rowRe = /\brow-(\S+)/, colRe = /\bcol-(?:md-|sm-|lg-)?(\d{1,2})\b/;

  // load czyta definicję; pola z tym samym row-N stają obok siebie tak jak
  // w formRender (w miejscu pierwszego z nich).
  function load(content, money) {
    var groups = [], pos = {};
    (content || []).forEach(function (raw) {
      var f = JSON.parse(JSON.stringify(raw));
      f._id = ++uid;
      f._orig = f.name || '';
      var cls = f.className || '';
      var m = colRe.exec(cls);
      f._w = isInput(f.type) && m ? Math.min(12, Math.max(1, +m[1])) : 12;
      var row = isInput(f.type) ? (rowRe.exec(cls) || [])[1] : '';
      if (row && pos[row] !== undefined) {
        groups[pos[row]].push(f);
        return;
      }
      if (row) pos[row] = groups.length;
      groups.push([f]);
    });
    // _nr tylko tam, gdzie bez niego wiersz skleiłby się z poprzednim -
    // inaczej pole zapisane osobno nie dałoby się postawić obok innego
    fields = [];
    var prevSum = 12;
    groups.forEach(function (g) {
      var sum = 0;
      g.forEach(function (f, i) {
        var w = isInput(f.type) ? f._w : 12;
        f._nr = i === 0 && isInput(f.type) && prevSum + w <= 12;
        sum += w;
        fields.push(f);
      });
      prevSum = isInput(g[0].type) ? sum : 12;
    });
    moneyId = 0;
    fields.forEach(function (f) { if (money && f.name === money) moneyId = f._id; });
  }

  // layoutRows dzieli listę na wiersze: pola obok siebie, dopóki mieszczą
  // się w 12 kolumnach i żadne nie każe zacząć nowego wiersza.
  function layoutRows() {
    var rows = [], cur = null, sum = 0;
    fields.forEach(function (f) {
      var inp = isInput(f.type), w = inp ? (f._w || 12) : 12;
      if (!cur || !inp || f._nr || sum + w > 12) {
        cur = {fields: [], inp: inp};
        rows.push(cur);
        sum = 0;
      }
      cur.fields.push(f);
      sum += w;
      if (!inp) cur = null;
    });
    return rows;
  }

  function serialize() {
    var out = [], k = 0;
    layoutRows().forEach(function (r) {
      var multi = r.inp && (r.fields.length > 1 || (r.fields[0]._w || 12) < 12);
      if (multi) k++;
      r.fields.forEach(function (f) {
        var o = {};
        Object.keys(f).forEach(function (key) { if (key.charAt(0) !== '_') o[key] = f[key]; });
        if (isInput(f.type)) {
          var cls = (o.className || '').split(/\s+/).filter(function (c) {
            return c && !/^row-/.test(c) && !/^col-/.test(c);
          });
          var formControl = CHOICE.indexOf(f.type) < 0 || f.type === 'select';
          if (formControl && cls.indexOf('form-control') < 0) cls.unshift('form-control');
          if (multi) cls.push('row-' + k, 'col-md-' + (f._w || 12));
          if (cls.length) o.className = cls.join(' ');
          else delete o.className;
        }
        out.push(o);
      });
    });
    return out;
  }

  function moneyName() {
    var f = byId(moneyId);
    return f ? f.name : '';
  }

  function renames() {
    var r = {};
    fields.forEach(function (f) {
      if (f._orig && f.name && f._orig !== f.name) r[f._orig] = f.name;
    });
    return r;
  }

  function signature() {
    return JSON.stringify({c: serialize(), m: moneyName()});
  }

  // --- historia (cofnij / ponów) -----------------------------------------

  function snapshot() {
    return JSON.stringify({fields: fields, moneyId: moneyId, sel: sel});
  }

  function restore(s) {
    var o = JSON.parse(s);
    fields = o.fields;
    moneyId = o.moneyId;
    sel = byId(o.sel) ? o.sel : 0;
    msel = msel.filter(byId);
    if (msel.length < 2) msel = [];
    root.classList.toggle('fd-multi', isMulti());
  }

  // commit zapisuje stan do historii. Kolejne zmiany tego samego ustawienia
  // w krótkim czasie (pisanie w polu) to jeden krok cofania.
  function commit(key) {
    var now = Date.now();
    var coalesce = key && key === lastKey && now - lastTime < 1200;
    lastKey = key || '';
    lastTime = now;
    if (!coalesce && current !== null) {
      undoStack.push(current);
      if (undoStack.length > 150) undoStack.shift();
      redoStack = [];
    }
    current = snapshot();
    afterChange();
  }

  function undo() {
    if (!undoStack.length) return;
    redoStack.push(current);
    current = undoStack.pop();
    restore(current);
    lastKey = '';
    render();
    renderProps();
    afterChange();
  }

  function redo() {
    if (!redoStack.length) return;
    undoStack.push(current);
    current = redoStack.pop();
    restore(current);
    lastKey = '';
    render();
    renderProps();
    afterChange();
  }

  function isDirty() { return signature() !== savedSig; }

  function afterChange() {
    btnUndo.disabled = !undoStack.length;
    btnRedo.disabled = !redoStack.length;
    var dirty = isDirty();
    root.classList.toggle('dirty', dirty);
    stateEl.textContent = dirty ? t('fields.unsaved') : '';
    try {
      if (dirty) localStorage.setItem(draftKey, JSON.stringify({base: savedSig, snap: snapshot()}));
      else localStorage.removeItem(draftKey);
    } catch (e) { /* prywatne okno */ }
  }

  // --- nowe pola ---------------------------------------------------------

  function newField(kind) {
    var f;
    var base = {required: false, access: false};
    function mk(o) { return Object.assign({}, base, o); }

    if (kind.indexOf('role:') === 0) {
      var role = kind.slice(5);
      var existing = fields.filter(function (x) { return x.name === ROLE[role]; })[0];
      if (existing) {
        select(existing._id);
        RZ.toast(t('fields.role_exists', t('fields.role.' + role)));
        return null;
      }
      if (!ROLE[role]) return null;
      f = mk({type: 'text', subtype: role === 'email' ? 'email' : 'text', required: true,
        label: t('fields.role.' + role), className: 'form-control', name: ROLE[role], maxlength: 60});
      f._w = role === 'email' ? 12 : 6;
      if (role === 'phone') { f.subtype = 'tel'; f.required = false; f.maxlength = 30; }
      if (role === 'notes') { f = mk({type: 'textarea', subtype: 'textarea', label: t('fields.role.notes'), className: 'form-control', name: ROLE.notes, rows: 3}); f._w = 12; }
    } else {
      switch (kind) {
        case 'tel':
          f = mk({type: 'text', subtype: 'tel', label: t('fields.type.tel'), className: 'form-control', maxlength: 30});
          break;
        case 'text':
          f = mk({type: 'text', subtype: 'text', label: t('fields.new.text'), className: 'form-control'});
          break;
        case 'textarea':
          f = mk({type: 'textarea', subtype: 'textarea', label: t('fields.new.textarea'), className: 'form-control', rows: 3});
          break;
        case 'number':
          f = mk({type: 'number', subtype: 'number', label: t('fields.new.number'), className: 'form-control', min: 0});
          break;
        case 'date':
          f = mk({type: 'date', label: t('fields.new.date'), className: 'form-control'});
          break;
        case 'select':
        case 'radio-group':
        case 'checkbox-group':
          f = mk({type: kind, label: t('fields.new.choice'), values: [
            {label: t('fields.new.option', 1), value: t('fields.new.option', 1), selected: false},
            {label: t('fields.new.option', 2), value: t('fields.new.option', 2), selected: false}
          ]});
          if (kind === 'select') { f.className = 'form-control'; f.multiple = false; }
          else { f.inline = false; f.other = false; }
          if (kind === 'checkbox-group') f.toggle = false;
          break;
        case 'multiplierField':
          f = mk({type: 'multiplierField', label: t('fields.new.multiplier'), className: 'form-control',
            multipl: '100', pre: '(', post: ' ' + currencySign(currency) + ')'});
          break;
        case VIP:
          var vipHas = fields.filter(function (x) { return x.type === VIP; })[0];
          if (vipHas) {
            select(vipHas._id);
            RZ.toast(t('fields.vip_exists'));
            return null;
          }
          f = mk({type: VIP, label: t('fields.new.vip'), className: 'form-control', vip_label: t('fields.new.vip_company')});
          break;
        case 'header':
          f = {type: 'header', subtype: 'h2', label: t('fields.new.header'), access: false};
          break;
        case 'paragraph':
          f = {type: 'paragraph', subtype: 'p', label: t('fields.new.paragraph'), access: false};
          break;
        case 'divider':
          f = {type: 'divider', line: 'solid', access: false};
          break;
        case PEOPLESUM:
          f = {type: PEOPLESUM, label: t('fields.new.peoplesum'), access: false};
          break;
        default:
          return null;
      }
      f._w = 12;
    }
    f._id = ++uid;
    f._orig = '';
    f._new = true;
    f._nr = false;
    if (isInput(f.type) && !f.name) f.name = uniqueName(slug(f.label) || f.type, f._id);
    return f;
  }

  function addField(kind, index, newRow) {
    if (trying) setTrying(false);
    var f = newField(kind);
    if (!f) return;
    if (index === undefined) {
      var i = indexOfId(sel);
      index = i >= 0 ? i + 1 : fields.length;
    }
    fields.splice(index, 0, f);
    if (newRow) ownRow(index);
    sel = f._id;
    msel = [];
    commit();
    render();
    renderProps();
    var ed = props.querySelector('.fd-rich');
    if (ed) {
      ed.focus();
      document.execCommand('selectAll', false, null);
    }
    var item = canvas.querySelector('[data-id="' + f._id + '"]');
    if (item) item.scrollIntoView({block: 'nearest', behavior: 'smooth'});
  }

  // --- podgląd (te same klasy co tmpl/n_formfield.html) -------------------

  // fieldHTML - pole jak u gościa. live: tryb próby - pole z szerokością,
  // nazwą, warunkami i wartościami opcji jak w szablonie, do n_formconds.js
  function fieldHTML(f, live) {
    var h = fieldBody(f, live);
    return live ? h.replace(/ tabindex="-1"/g, '') : h;
  }

  // lineOf - styl linii pola jak u gościa (lineLook w formdef.go)
  function lineOf(f) {
    var l = f.line || '';
    if (LINES.indexOf(l) < 0 && !(l === 'none' && f.type === 'header')) l = '';
    return !l && f.type === 'divider' ? 'solid' : l;
  }
  function lineColor(f) {
    return /^#[0-9a-fA-F]{6}$/.test(f.line_color || '') && lineOf(f) !== 'none' ? f.line_color : '';
  }
  function lineCls(f) { var l = lineOf(f); return l ? ' ln-' + l : ''; }
  function lineStyle(f) { var c = lineColor(f); return c ? ' style="--lc: ' + c + '"' : ''; }

  // lineHTML - ustawienia linii: styl i kolor ('' = domyślne, nie trafia do definicji)
  function lineHTML(f) {
    var head = f.type === 'header';
    var vals = head ? [''].concat(LINES, ['none']) : LINES;
    var cur = head ? (f.line || '') : lineOf(f);
    var h = row(t(head ? 'fields.underline_style' : 'fields.line_style'), '<div class="seg fd-lines" data-pseg="line">' + vals.map(function (v) {
      var sample = v && v !== 'none' ? '<i class="fd-ln ln-' + v + '"></i>' : '';
      return '<button type="button" data-v="' + v + '"' + (cur === v ? ' class="on"' : '') + ' title="' + esc(t('fields.line_' + (v || 'default'))) + '">' +
        sample + '<span>' + esc(t('fields.line_' + (v || 'default'))) + '</span></button>';
    }).join('') + '</div>', head ? t('fields.underline_hint') : '');
    if (lineOf(f) === 'none') return h;
    var c = lineColor(f);
    h += row(t('fields.line_color'), '<div class="fd-colors">' +
      '<button type="button" class="fd-sw def' + (c ? '' : ' on') + '" data-lcolor="" title="' + esc(t('fields.line_color_default')) + '"></button>' +
      LINE_COLORS.map(function (x) {
        return '<button type="button" class="fd-sw' + (c.toLowerCase() === x ? ' on' : '') + '" data-lcolor="' + x + '" style="background:' + x + '" title="' + x + '"></button>';
      }).join('') +
      '<input type="color" class="fd-swpick" data-lcolor-pick value="' + (c || '#8a94a3') + '" title="' + esc(t('fields.line_color_own')) + '"></div>');
    return h;
  }

  function fieldBody(f, live) {
    var req = f.required ? '<i class="req">*</i>' : '';
    var desc = f.description ? '<small class="ff-d">' + esc(f.description) + '</small>' : '';
    var label = cleanHTML(f.label) || '<span class="muted">' + esc(t('fields.no_label')) + '</span>';
    var h = '';
    var attrs = '', cls = '', dep = depOf(f);
    if (live) {
      var c = effCond(f);
      cls = ' w' + (isInput(f.type) ? (f._w || 12) : 12);
      if (isInput(f.type)) attrs += ' data-name="' + esc(f.name) + '" data-type="' + esc(f.type) + '"';
      if (c) attrs += ' data-show="' + esc(JSON.stringify({field: c.field, values: c.values || []})) + '"';
      if (dep) attrs += ' data-dep="' + esc(dep) + '"';
    }
    function when(o) { return live && dep ? ' data-when="' + esc(o.when || '') + '"' : ''; }

    switch (f.type) {
      case 'header':
        var lvl = f.subtype === 'h3' ? 'h3' : (f.subtype === 'h4' || f.subtype === 'h5' || f.subtype === 'h6') ? 'h4' : 'h2';
        return '<div class="ff ff-header' + cls + lineCls(f) + '"' + attrs + lineStyle(f) + '><' + lvl + '>' + label + '</' + lvl + '></div>';
      case 'divider':
        return '<div class="ff ff-divider' + cls + lineCls(f) + '"' + attrs + lineStyle(f) + '><hr></div>';
      case 'paragraph':
        return '<div class="ff ff-paragraph' + cls + '"' + attrs + '><p>' + label + '</p></div>';
      case PEOPLESUM:
        return '<div class="ff ff-psum' + cls + '"' + attrs + '>' + psumHTML(f) + '</div>';
      case 'radio-group':
      case 'checkbox-group':
        var it = f.type === 'radio-group' ? 'radio' : 'checkbox';
        var nm = live ? ' name="try-' + f._id + '"' : '';
        h = '<fieldset class="ff ff-group' + cls + '"' + attrs + '><legend class="ff-l">' + label + req + '</legend>' + desc +
          '<div class="opts' + (f.inline ? ' inline' : '') + '">';
        (f.values || []).forEach(function (o) {
          h += '<label class="opt"' + when(o) + '><input type="' + it + '" tabindex="-1"' + nm + ' value="' + esc(optValue(o)) + '"' + (o.selected ? ' checked' : '') + '><span>' + esc(o.label) + '</span>' + optStat(f, o.label) + '</label>';
        });
        if (f.other) h += '<label class="opt other"><input type="' + it + '" tabindex="-1"' + nm + ' value=""><span>' + esc(t('gform.other')) + '</span><input class="inp other-text" disabled tabindex="-1"></label>';
        return h + '</div></fieldset>';
    }

    h = '<div class="ff ff-' + esc(f.type) + cls + (moneyId === f._id ? ' money' : '') + '"' + attrs + '><label class="ff-l">' + label + req + '</label>';
    switch (f.type) {
      case 'textarea':
        h += '<textarea class="inp" rows="' + esc(f.rows || 3) + '" tabindex="-1" placeholder="' + esc(f.placeholder || '') + '"></textarea>';
        break;
      case 'select':
        if (f.multiple && !live) {
          // podgląd zwiniętej listy z ptaszkami (RZ.multiSelect u gościa)
          var picked = (f.values || []).filter(function (o) { return o.selected; }).map(function (o) { return o.label; });
          h += '<div class="msel"><span class="inp msel-btn"><span class="msel-txt' + (picked.length ? '' : ' ph') + '">' +
            esc(picked.length ? picked.join(', ') : t('field.select_hint')) + '</span></span></div>';
          break;
        }
        h += '<select class="inp" tabindex="-1"' + (f.multiple ? ' multiple' : '') + '>';
        if (!f.multiple) h += '<option value="">' + esc(t('field.select_hint')) + '</option>';
        (f.values || []).forEach(function (o) {
          h += '<option value="' + esc(optValue(o)) + '"' + when(o) + (o.selected && !f.multiple ? ' selected' : '') + '>' + esc(o.label) + optStat(f, o.label, true) + '</option>';
        });
        h += '</select>';
        break;
      case 'number':
        h += '<input class="inp num" type="number" tabindex="-1" value="' + esc(f.value || '') + '" placeholder="' + esc(f.placeholder || '') + '">';
        break;
      case 'date':
        h += '<input class="inp" type="text" tabindex="-1" placeholder="' + esc(t('gform.date_ph')) + '">';
        break;
      case VIP:
        h += '<input class="inp num" type="number" tabindex="-1" value="1" min="0">' + desc +
          '<div class="vip-company"><label class="ff-l">' + esc(f.vip_label || t('fields.new.vip_company')) + '<i class="req">*</i></label>' +
          '<input class="inp" type="text" tabindex="-1">' + (f.vip_desc ? '<small class="ff-d">' + esc(f.vip_desc) + '</small>' : '') + '</div>';
        return h + '</div>';
      case 'multiplierField':
        h += '<div class="mult"><input class="inp num" type="number" tabindex="-1" value="1"><span class="mult-x">× ' + esc(f.multipl) +
          '</span><output class="mult-res">' + esc(f.pre || '') + '<b>' + esc(Number(f.multipl) || 0) + '</b>' + esc(f.post || '') + '</output></div>';
        break;
      default:
        h += '<input class="inp" type="' + esc(f.subtype || 'text') + '" tabindex="-1" placeholder="' + esc(f.placeholder || '') + '">';
    }
    return h + statHTML(f) + desc + '</div>';
  }

  // pole formularza zamówienia, które może być obowiązkowe od liczby miejsc:
  // nie e-mail/imię/nazwisko (zawsze obowiązkowe) i nie dopłata
  function reqFromOk(f) {
    return isAddons && isInput(f.type) && !locked(f) && f.type !== 'multiplierField' && f.type !== VIP;
  }

  function badges(f) {
    var b = [];
    var role = roleOf(f);
    if (role) b.push('<b class="role">' + esc(t('fields.role.' + role)) + '</b>');
    if (moneyId === f._id) b.push('<b class="money">' + esc(t('fields.role.money')) + '</b>');
    if (!isAddons && (panelMode === 'auto' || panelMode === 'fields') && inPanel(f)) {
      b.push('<b class="panel">' + esc(t(atField(f) ? 'fields.panel_badge_field' : 'fields.panel_badge')) + (f.panel_goal ? ' / ' + esc(f.panel_goal) : '') + '</b>');
    }
    if (isAddons && hasSuffix(f, PERSEAT)) b.push('<b>' + esc(t('fields.perseat_badge')) + '</b>');
    if (reqFromOk(f) && !f.required && f.required_from > 0) b.push('<b>' + esc(t('fields.required_from_badge', f.required_from)) + '</b>');
    if (isAddons && hasSuffix(f, MULTI) && f.type !== 'multiplierField') b.push('<b>' + esc(t('fields.multi_badge')) + '</b>');
    if (f.type === PEOPLESUM && f.sum_place === 'panel') b.push('<b class="panel">' + esc(t('fields.psum_place_badge')) + '</b>');
    if (!isAddons && f.people_list && peopleType(f)) b.push('<b class="mgr">✓ ' + esc(t('fields.people_list_badge')) + '</b>');
    if (!isAddons && f.mgr_people && f.type === 'checkbox-group') b.push('<b class="mgr">' + esc(t('fields.mgr_people_badge')) + '</b>');
    if (!isAddons && f.mgr_hidden && !f.mgr_people && !role) b.push('<b class="mgr">' + esc(t('fields.mgr_hidden_badge')) + '</b>');
    var pr = condProblem(f);
    if (pr) {
      b.push('<b class="bad">⚠ ' + esc(pr) + '</b>');
    } else if (!isAddons) {
      if (f.show_if && !roleOf(f)) b.push('<b class="cond" title="' + esc(condText(f.show_if)) + '">⤷ ' + esc(condText(f.show_if)) + '</b>');
      var dp = depOf(f) && byName(f.depends_on);
      if (dp) b.push('<b class="cond">↳ ' + esc(t('fields.dep_badge', plain(dp.label))) + '</b>');
    }
    var n = answersOf(f);
    if (n) b.push('<b class="cnt">' + esc(t('fields.answers_badge', n)) + '</b>');
    return b.length ? '<span class="fd-badges">' + b.join('') + '</span>' : '';
  }

  function render() {
    var scroll = canvas.parentNode.scrollTop;
    if (!fields.length) {
      canvas.innerHTML = '<div class="fd-empty"><p>' + esc(t('fields.empty')) + '</p>' +
        (isAddons ? '' : '<button class="btn" data-add="preset-person">' + esc(t('fields.add_person')) + '</button>') + '</div>';
      return;
    }
    if (trying) {
      renderTry();
      return;
    }
    var h = '<div class="gform-form">';
    layoutRows().forEach(function (r) {
      h += '<div class="ff-row">';
      r.fields.forEach(function (f) {
        var w = isInput(f.type) ? (f._w || 12) : 12;
        var cond = !isAddons && effCond(f) ? ' cond' : '';
        h += '<div class="fd-item w' + w + cond + (isSel(f) ? ' sel' : '') + '" data-id="' + f._id + '" draggable="true" tabindex="0">' +
          '<div class="fd-tools">' +
          '<button type="button" data-act="up" title="' + esc(t('fields.move_up')) + ' (Alt+↑)">↑</button>' +
          '<button type="button" data-act="down" title="' + esc(t('fields.move_down')) + ' (Alt+↓)">↓</button>' +
          '<button type="button" data-act="dup" title="' + esc(t('fields.duplicate')) + '">⧉</button>' +
          (locked(f) ? '' : '<button type="button" data-act="del" title="' + esc(t('common.delete')) + '">✕</button>') +
          '</div>' + badges(f) + '<div class="fd-inert">' + fieldHTML(f) + '</div></div>';
      });
      h += '</div>';
    });
    if (!isAddons) h += '<div class="gform-foot fd-foot"><button class="btn big" type="button" tabindex="-1">' + esc(t('gform.submit')) + '</button></div>';
    h += '</div>';
    canvas.innerHTML = h;
    canvas.parentNode.scrollTop = scroll;
  }

  // renderTry - tryb próby: formularz jak u gościa, warunki działają
  function renderTry() {
    var h = '<div class="gform-form fd-try">';
    layoutRows().forEach(function (r) {
      h += '<div class="ff-row">';
      r.fields.forEach(function (f) { h += fieldHTML(f, true); });
      h += '</div>';
    });
    canvas.innerHTML = h + '</div>';
    RZ.multiSelect(canvas);
    tryConds = RZ.formConds(canvas.querySelector('.gform-form'));
  }

  function setTrying(on) {
    if (!btnTry) return;
    trying = on;
    btnTry.setAttribute('aria-pressed', on ? 'true' : 'false');
    root.classList.toggle('trying', on);
    if (on) { sel = 0; msel = []; root.classList.remove('fd-multi'); }
    render();
    renderProps();
  }

  function select(id) {
    if (trying && id) setTrying(false);
    sel = id;
    msel = [];
    if (id) anchor = id;
    markSel();
    renderProps();
  }

  // --- panel ustawień ----------------------------------------------------

  function row(label, control, hint) {
    return '<div class="f fd-f"><label>' + esc(label) + '</label>' + control +
      (hint ? '<small>' + esc(hint) + '</small>' : '') + '</div>';
  }

  function inp(prop, value, attrs) {
    return '<input class="inp" data-prop="' + prop + '" value="' + esc(value) + '" ' + (attrs || '') + '>';
  }

  function check(prop, checked, label, attrs) {
    return '<label class="check fd-check"><input type="checkbox" data-prop="' + prop + '"' + (checked ? ' checked' : '') + ' ' + (attrs || '') + '><span>' + esc(label) + '</span></label>';
  }

  function richEditor(value) {
    return '<div class="fd-richbar" role="toolbar">' +
      '<button type="button" data-cmd="bold" title="' + esc(t('fields.bold')) + '"><b>B</b></button>' +
      '<button type="button" data-cmd="italic" title="' + esc(t('fields.italic')) + '"><i>I</i></button>' +
      '<button type="button" data-cmd="underline" title="' + esc(t('fields.underline')) + '"><u>U</u></button>' +
      '<button type="button" data-cmd="link" title="' + esc(t('fields.link')) + '">🔗</button>' +
      '<button type="button" data-cmd="removeFormat" title="' + esc(t('fields.clear_format')) + '">⌫</button>' +
      '</div><div class="fd-rich inp" contenteditable="true" data-rich="label" role="textbox" aria-multiline="true">' + cleanHTML(value) + '</div>' +
      '<div class="fd-linkrow" hidden><input class="inp" placeholder="https://…" data-linkurl><button type="button" class="btn sm" data-linkok>OK</button></div>';
  }

  function overviewHTML() {
    var have = {};
    fields.forEach(function (f) { var r = roleOf(f); if (r) have[r] = true; });
    var inputs = fields.filter(function (f) { return isInput(f.type); }).length;
    var h = '<h4>' + esc(isAddons ? t('fields.title_addons') : t('fields.overview')) + '</h4>';
    h += '<p class="muted">' + esc(t('fields.overview_count', inputs)) + '</p>';
    if (!isAddons) {
      h += '<ul class="fd-checklist">';
      ['name', 'surname', 'email'].forEach(function (r) {
        h += '<li class="' + (have[r] ? 'ok' : '') + '"><span>' + (have[r] ? '✓' : '–') + '</span>' + esc(t('fields.role.' + r)) +
          (have[r] ? '' : ' <button class="link" data-add="role:' + r + '">' + esc(t('fields.add')) + '</button>') + '</li>';
      });
      h += '<li class="' + (moneyId ? 'ok' : '') + '"><span>' + (moneyId ? '✓' : '–') + '</span>' + esc(t('fields.role.money')) +
        (moneyId ? ': ' + esc(plain(byId(moneyId).label)) : '') + '</li></ul>';
      h += '<p class="muted small">' + esc(have.surname ? t('fields.roles_hint') : t('fields.anon_hint')) + '</p>';
    } else {
      h += '<ul class="fd-checklist">';
      ['email', 'name', 'surname', 'phone', 'notes'].forEach(function (r) {
        h += '<li class="' + (have[r] ? 'ok' : '') + '"><span>' + (have[r] ? '✓' : '–') + '</span>' + esc(t('fields.role.' + r)) +
          (have[r] ? '' : ' <button class="link" data-add="role:' + r + '">' + esc(t('fields.add')) + '</button>') + '</li>';
      });
      h += '</ul><p class="muted small">' + esc(t('fields.addons_hint')) + '</p>';
    }
    h += bulkStartHTML();
    h += '<h5>' + esc(t('fields.shortcuts')) + '</h5><p class="muted small">' + esc(t('fields.shortcuts_text')) + '</p>';
    return h;
  }

  function renderProps() {
    if (trying) {
      props.innerHTML = '<h4>' + esc(t('fields.try_title')) + '</h4><p class="muted">' + esc(t('fields.try_hint')) + '</p>' +
        '<button class="btn quiet sm" data-try-end>' + esc(t('fields.try_end')) + '</button>';
      return;
    }
    if (isMulti()) {
      props.innerHTML = bulkHTML();
      props.querySelectorAll('[data-indet]').forEach(function (x) { x.indeterminate = true; });
      return;
    }
    var f = byId(sel);
    if (!f) {
      props.innerHTML = overviewHTML();
      return;
    }
    var type = f.type;
    var h = '<div class="fd-ph"><h4>' + esc(t('fields.type.' + (type === 'text' && f.subtype === 'tel' ? 'tel' : type))) + '</h4>' +
      '<button class="link" data-deselect>' + esc(t('common.close')) + '</button></div>' + selectSameHTML(f);

    // zamiana rodzaju w obrębie zgodnej grupy (opcje / zwykłe pola)
    var group = CHOICE.indexOf(type) >= 0 ? CHOICE : (PLAIN.indexOf(type) >= 0 && !roleOf(f) ? PLAIN : null);
    if (group && !isAddons) {
      var o = '';
      group.forEach(function (g) { o += '<option value="' + g + '"' + (g === type ? ' selected' : '') + '>' + esc(t('fields.type.' + g)) + '</option>'; });
      h += row(t('fields.kind'), '<select class="inp" data-convert>' + o + '</select>');
    }

    var labelName = type === 'header' ? t('fields.header_text') : type === 'paragraph' ? t('fields.paragraph_text') :
      type === PEOPLESUM ? t('fields.psum_title') : t('fields.label');
    if (type !== 'divider') h += row(labelName, richEditor(f.label || ''));
    if (type === 'divider') h += lineHTML(f);

    if (type === PEOPLESUM) h += psumPropsHTML(f);

    if (type === 'header') {
      var lv = f.subtype === 'h3' ? 'h3' : (f.subtype === 'h4' || f.subtype === 'h5') ? 'h4' : 'h2';
      h += row(t('fields.header_size'), '<div class="seg" data-seg="subtype">' +
        [['h2', t('fields.size_l')], ['h3', t('fields.size_m')], ['h4', t('fields.size_s')]].map(function (x) {
          return '<button type="button" data-v="' + x[0] + '"' + (lv === x[0] ? ' class="on"' : '') + '>' + esc(x[1]) + '</button>';
        }).join('') + '</div>');
      h += lineHTML(f);
    }

    if (isInput(type)) {
      h += row(t('fields.description'), inp('description', f.description || ''), t('fields.description_hint'));
      var role = roleOf(f);
      var reqFixed = role && (!isAddons || locked(f));
      if (type === VIP) {
        // VIP: liczba biletów nieobowiązkowa, firma obowiązkowa przy liczbie > 0
        h += '<p class="muted small">' + esc(t('fields.vip_hint')) + '</p>';
        h += row(t('fields.vip_label'), inp('vip_label', f.vip_label || '', 'maxlength="120"'));
        h += row(t('fields.vip_desc'), inp('vip_desc', f.vip_desc || '', 'maxlength="300"'));
      } else
      h += check('required', f.required || !!reqFixed, t('fields.required'), reqFixed ? 'disabled' : '');
      if (reqFromOk(f)) {
        // formularz zamówienia: obowiązkowe dopiero od N miejsc i własny
        // komunikat pustego pola (orderform.go, orderReq)
        if (!f.required) {
          h += row(t('fields.required_from'), inp('required_from', f.required_from || '', 'type="number" min="2" step="1" inputmode="numeric"'), t('fields.required_from_hint'));
        }
        h += row(t('fields.required_msg'), inp('required_msg', f.required_msg || '', 'maxlength="200" placeholder="' + esc(t('fields.required_msg_ph')) + '"'), t('fields.required_msg_hint'));
      }

      if (type === 'text' && !isAddons) {
        var ro = '<option value="">' + esc(t('fields.role.none')) + '</option>';
        ['name', 'surname', 'email'].forEach(function (r) {
          ro += '<option value="' + r + '"' + (role === r ? ' selected' : '') + '>' + esc(t('fields.role.' + r)) + '</option>';
        });
        h += row(t('fields.role_label'), '<select class="inp" data-role>' + ro + '</select>', t('fields.role_hint'));
        if (!role || role !== 'email') {
          h += row(t('fields.text_kind'), '<div class="seg" data-seg="subtype">' +
            [['text', t('fields.type.text')], ['email', t('fields.role.email')], ['tel', t('fields.type.tel')]].map(function (x) {
              return '<button type="button" data-v="' + x[0] + '"' + ((f.subtype || 'text') === x[0] ? ' class="on"' : '') + '>' + esc(x[1]) + '</button>';
            }).join('') + '</div>');
        }
      }

      if (type === 'text' || type === 'textarea' || type === 'number') {
        h += row(t('fields.placeholder'), inp('placeholder', f.placeholder || ''), t('fields.placeholder_hint'));
      }
      if (type === 'text' || type === 'textarea') {
        h += row(t('fields.maxlength'), inp('maxlength', f.maxlength || '', 'type="number" min="1" inputmode="numeric"'));
      }
      if (type === 'textarea') {
        h += row(t('fields.rows'), inp('rows', f.rows || 3, 'type="number" min="1" max="30"'));
      }
      if (type === 'number' || type === 'date') {
        var it = type === 'date' ? 'type="date"' : 'type="number"';
        h += '<div class="fd-grid3">' +
          row(t('fields.min'), inp('min', f.min === undefined ? '' : f.min, it)) +
          row(t('fields.max'), inp('max', f.max === undefined ? '' : f.max, it)) +
          (type === 'number' ? row(t('fields.step'), inp('step', f.step || '', 'type="number" min="0" step="any"')) : '') +
          '</div>';
        if (type === 'number') h += row(t('fields.default_value'), inp('value', f.value || '', 'type="number"'));
      }

      if (CHOICE.indexOf(type) >= 0) h += optionsHTML(f);
      if (type === 'radio-group' || type === 'checkbox-group') {
        h += check('inline', f.inline, t('fields.inline'));
        if (!isAddons) h += check('other', f.other, t('fields.other')); // zamówienie: bez "inne"
      }
      if (type === 'select') h += check('multiple', f.multiple, t('fields.multiple'));

      if (type === 'multiplierField') {
        h += '<div class="fd-box">' +
          row(t('fields.price'), inp('multipl', f.multipl || '', 'type="number" min="0" step="any" inputmode="decimal"'), t('fields.price_hint')) +
          '<div class="fd-grid2">' + row(t('fields.before'), inp('pre', f.pre || '')) + row(t('fields.after'), inp('post', f.post || '')) + '</div>' +
          '<div class="fd-cur">' + ['Kč', '€', 'zł'].map(function (c) {
            return '<button type="button" class="btn quiet sm" data-currency="' + c + '">' + c + '</button>';
          }).join('') + '</div>' +
          '<p class="fd-example muted">' + esc(t('fields.example')) + ' 2 × ' + esc(f.multipl || 0) + ' → ' +
          esc(f.pre || '') + '<b>' + esc(2 * (Number(f.multipl) || 0)) + '</b>' + esc(f.post || '') + '</p></div>';
      }

      if ((type === 'number' || type === 'multiplierField') && !isAddons) {
        h += check('_money', moneyId === f._id, t('fields.is_money'));
        h += '<small class="fd-under muted">' + esc(t('fields.is_money_hint')) + '</small>';
      }

      if (isAddons && type !== 'multiplierField' && type !== VIP && !role) {
        h += check('_perseat', hasSuffix(f, PERSEAT), t('fields.perseat'));
        h += '<small class="fd-under muted">' + esc(t('fields.perseat_hint')) + '</small>';
        if (MULTI_OK.indexOf(type) >= 0 || hasSuffix(f, MULTI)) {
          h += check('_multi', hasSuffix(f, MULTI), t('fields.multi'));
          h += '<small class="fd-under muted">' + esc(t('fields.multi_hint')) + '</small>';
        }
        if (hasSuffix(f, MULTI)) {
          h += check('multi_empty', !!f.multi_empty, t('fields.multi_empty'));
          h += '<small class="fd-under muted">' + esc(t('fields.multi_empty_hint')) + '</small>';
          h += row(t('fields.multi_btn'), inp('multi_btn', f.multi_btn || '', 'maxlength="60" placeholder="' + esc(t('addons.multi_add')) + '"'), t('fields.multi_btn_hint'));
        }
      }

      if (!isAddons) h += panelHTML(f);
      if (!isAddons && peopleType(f)) h += peopleListHTML(f);
      if (!isAddons) h += mgrHTML(f);

      // szerokość i wiersz
      h += row(t('fields.width'), '<div class="seg fd-widths" data-width>' + WIDTHS.map(function (w) {
        return '<button type="button" data-v="' + w[0] + '"' + ((f._w || 12) === w[0] ? ' class="on"' : '') + ' title="' + esc(t('fields.width_' + w[0])) + '">' + w[1] + '</button>';
      }).join('') + '</div>', t('fields.width_hint'));
      if ((f._w || 12) < 12) h += check('_nr', f._nr, t('fields.new_row'));

      // zaawansowane: klucz pola
      var n = answersOf(f);
      h += '<details class="fd-adv"' + (f._keyOpen ? ' open' : '') + '><summary>' + esc(t('fields.advanced')) + '</summary>' +
        row(t('fields.key'), inp('_name', f.name, 'spellcheck="false" autocomplete="off"' + (role ? ' disabled' : '')),
          role ? t('fields.key_role') : t('fields.key_hint')) +
        '<p class="fd-snip" data-fn="Field"><code>{{.Field "' + esc(f.name) + '"}}</code> <button class="link" data-copy="{{.Field &quot;' + esc(f.name) + '&quot;}}">' + esc(t('fields.copy')) + '</button></p>' +
        (type === 'multiplierField' ? '<p class="fd-snip" data-fn="MTotal"><code>{{.MTotal "' + esc(f.name) + '"}}</code> <button class="link" data-copy="{{.MTotal &quot;' + esc(f.name) + '&quot;}}">' + esc(t('fields.copy')) + '</button></p>' : '') +
        (n ? '<p class="muted small">' + esc(t('fields.key_answers', n)) + '</p>' : '') +
        '<small class="fd-keyerr miss" hidden></small></details>';
    }

    h += condHTML(f);

    h += '<div class="fd-actions"><button class="btn quiet sm" data-act-sel="dup">' + esc(t('fields.duplicate')) + '</button>' +
      (locked(f) ? '<small class="muted">' + esc(t('fields.sys_locked')) + '</small>' :
        '<button class="btn danger sm" data-act-sel="del">' + esc(t('fields.delete_field')) + '</button>') + '</div>';
    props.innerHTML = h;
  }

  // mgrHTML - zachowanie pola na stronie "Dopisz osoby" menedżera
  // (form_fill.go): pole ukryte albo funkcja, przy której dopisuje się osoby
  function mgrHTML(f) {
    var h = '<div class="fd-box fd-mgr"><h5>' + esc(t('fields.mgr_title')) + '</h5>';
    if (roleOf(f)) return h + '<small class="muted">' + esc(t('fields.mgr_role')) + '</small></div>';
    if (f.type === 'checkbox-group') {
      h += check('mgr_people', f.mgr_people, t('fields.mgr_people'));
      h += '<small class="fd-under muted">' + esc(t('fields.mgr_people_hint')) + '</small>';
    }
    if (!f.mgr_people) {
      h += check('mgr_hidden', f.mgr_hidden, t('fields.mgr_hidden'));
      h += '<small class="fd-under muted">' + esc(t('fields.mgr_hidden_hint')) + '</small>';
    }
    return h + '</div>';
  }

  // --- podsumowanie braków (people_summary.go) -----------------------------


  // psumCands - pola, które podsumowanie może objąć: lista zapisanych z celem
  function psumCands() {
    return fields.filter(function (x) { return peopleType(x) && x.people_list && Number(x.panel_goal) > 0 && x.name; });
  }

  // psumScope - pola, które podsumowanie f może objąć: cały formularz albo
  // jego część (sum_scope "section", od nagłówka do nagłówka)
  function psumScope(f) {
    var sec = 0, mine = -1, inSec = {};
    fields.forEach(function (x) {
      if (x.type === 'header') sec++;
      if (x === f) mine = sec;
      inSec[x._id] = sec;
    });
    return psumCands().filter(function (x) { return f.sum_scope !== 'section' || inSec[x._id] === mine; });
  }

  // psumFields - pola objęte podsumowaniem f (wybrane z psumScope)
  function psumFields(f) {
    return psumScope(f).filter(function (x) {
      return !f.sum_fields || !f.sum_fields.length || f.sum_fields.indexOf(x.name) >= 0;
    });
  }

  // psumShort - krótka nazwa funkcji jak shortLabel w people_summary.go
  function psumShort(label) {
    var m = /^\s*<(b|strong)>([\s\S]*?)<\/(?:b|strong)>/i.exec(label || '');
    if (m) {
      var b = plain(m[2]).replace(/^[\s–:,-]+|[\s–:,-]+$/g, '');
      if (b) return b;
    }
    var s = plain(label);
    [' – ', ' - ', ' — '].forEach(function (sep) { var i = s.indexOf(sep); if (i > 0) s = s.slice(0, i); });
    return s.trim();
  }

  // psumLevel - poziom szczegółów jak sumLevel w people_summary.go
  function psumLevel(f, miss) {
    if (['full', 'mid', 'short'].indexOf(f.sum_detail) >= 0) return f.sum_detail;
    var l = Number(f.sum_limit) > 0 ? Number(f.sum_limit) : SUMLIMIT;
    return miss <= l ? 'full' : miss <= 3 * l ? 'mid' : 'short';
  }

  // psumHTML - podgląd podsumowania z dzisiejszym stanem odpowiedzi (bez
  // imion - te widać dopiero na stronie formularza); układ jak BuildPeopleSum
  // i szablon "psum" w tmpl/n_formfield.html
  function psumHTML(f) {
    var title = cleanHTML(f.label);
    var head = '<p class="psum-h">' + (title ? '<span class="psum-t">' + title + '</span>' : '');
    var cover = {};
    psumFields(f).forEach(function (x) { cover[x._id] = true; });
    if (!Object.keys(cover).length) {
      return '<div class="psum">' + head + '</p><p class="muted small">' + esc(t('fields.psum_none')) + '</p></div>';
    }
    var groups = [], done = [], miss = 0, sect = '', filled = 0, total = 0;
    var onlySec = f.sum_scope === 'section';
    fields.forEach(function (x) {
      if (x.type === 'header') { sect = psumShort(x.label); return; }
      if (!cover[x._id]) return;
      var goal = Number(x.panel_goal);
      var s = stats[x._orig] || {};
      var fl = psumShort(x.label);
      var multi = x.type !== 'number' && (x.values || []).length > 1;
      var items = x.type === 'number' ? [{label: fl, n: Math.floor(parseFloat(s.v) || 0)}] :
        (x.values || []).map(function (o) { return {label: multi ? o.label : fl, n: (s.o && s.o[o.label]) || 0}; });
      var gl = multi ? (sect && !onlySec ? sect + ' · ' + fl : fl) : sect;
      items.forEach(function (it) {
        filled += Math.min(it.n, goal);
        total += goal;
        if (it.n >= goal) { done.push(it.label); return; }
        it.goal = goal;
        it.miss = goal - it.n;
        var g = groups[groups.length - 1];
        if (!g || g.label !== gl) { g = {label: gl, miss: 0, items: []}; groups.push(g); }
        g.items.push(it);
        g.miss += it.miss;
        miss += it.miss;
      });
    });
    var lvl = miss ? psumLevel(f, miss) : '';
    var many = groups.length > 1;
    var fold = !!f.sum_fold;
    var allL = (f.sum_all_label || '').trim() || t('gform.sum_all');
    var h = (fold ? '<p class="psum-h">' : head) +
      (miss ? '<b class="psum-miss">' + esc(t('gform.sum_missing', miss)) + '</b>' : '<b class="psum-all">✓ ' + esc(allL) + '</b>') + '</p>';
    groups.forEach(function (g) {
      h += '<div class="psum-grp">' + (many && g.label ? '<p class="psum-g">' + esc(g.label) + '</p>' : '');
      if (lvl === 'full') {
        g.items.forEach(function (it) {
          var li = '';
          for (var i = 0; i < it.n; i++) li += '<li>…</li>';
          for (var k = 0; k < it.miss; k++) li += '<li class="fpl-slot">' + esc(t('gform.people_free')) + '</li>';
          h += '<div class="psum-row"><p class="psum-fn"><span>' + esc(it.label) + '</span> <b>' + it.n + ' / ' + it.goal + '</b></p><ul class="fpl-ul">' + li + '</ul></div>';
        });
      } else if (lvl === 'mid') {
        h += '<ul class="psum-list">' + g.items.map(function (it) {
          return '<li><span class="psum-fn">' + esc(it.label) + '</span><i class="psum-bar"><i style="width:' + Math.floor(it.n * 100 / it.goal) + '%"></i></i>' +
            '<span class="psum-n">' + it.n + ' / ' + it.goal + '</span><b class="psum-k">−' + it.miss + '</b></li>';
        }).join('') + '</ul>';
      } else {
        h += '<p class="psum-chips">' + g.items.map(function (it) {
          return '<span class="psum-chip">' + esc(it.label) + ' <b>' + it.miss + '</b></span>';
        }).join('') + '</p>';
      }
      h += '</div>';
    });
    if (!f.sum_hide_done && done.length) {
      var dl = (f.sum_done_label || '').trim();
      h += '<p class="psum-done">✓ ' + esc(dl ? dl + ': ' + (done.length <= 8 ? done.join(', ') : done.length) :
        done.length <= 8 ? t('gform.sum_done') + ': ' + done.join(', ') : t('gform.sum_done_n', done.length)) + '</p>';
    }
    var box = '<div class="psum psum-' + (lvl || 'ok') + (fold ? ' psum-fold' : '') + '">';
    if (!fold) return box + h + '</div>';
    // zwinięte (sum_fold) jak szablon "psum": wiersz obsadzono / łącznie
    return box + '<details class="psum-det"><summary class="psum-line">' + (title ? '<span class="psum-t">' + title + '</span>' : '') +
      '<span class="psum-cnts"><b class="psum-cnt' + (filled === total ? ' ok' : '') + '">' + esc(t('gform.sum_count', [filled, total])) + '</b></span>' +
      '<i class="psum-arr" aria-hidden="true"></i></summary><div class="psum-body">' + h + '</div></details></div>';
  }

  // psumPropsHTML - ustawienia podsumowania: pola, szczegóły, obsadzone
  function psumPropsHTML(f) {
    var c = psumCands();
    var h = '<p class="muted small">' + esc(t('fields.psum_hint')) + '</p>';
    if (!c.length) return h + '<p class="fd-under muted">' + esc(t('fields.psum_none')) + '</p>';
    h += row(t('fields.psum_place'), '<div class="seg" data-pseg="sum_place">' + [['', 'form'], ['panel', 'panel']].map(function (v) {
      return '<button type="button" data-v="' + v[0] + '"' + ((f.sum_place === 'panel' ? 'panel' : 'form') === v[1] ? ' class="on"' : '') + '>' + esc(t('fields.psum_place_' + v[1])) + '</button>';
    }).join('') + '</div>', t('fields.psum_place_hint'));
    var sc = f.sum_scope === 'section' ? 'section' : 'all';
    h += row(t('fields.psum_scope'), '<div class="seg" data-pseg="sum_scope">' + [['', 'all'], ['section', 'section']].map(function (v) {
      return '<button type="button" data-v="' + v[0] + '"' + (sc === v[1] ? ' class="on"' : '') + '>' + esc(t('fields.psum_scope_' + v[1])) + '</button>';
    }).join('') + '</div>', t('fields.psum_scope_hint'));
    var mine = psumFields(f).map(function (x) { return x.name; });
    c = psumScope(f);
    if (!c.length) return h + '<p class="fd-under muted">' + esc(t('fields.psum_none_section')) + '</p>';
    h += row(t('fields.psum_fields'), '<div class="fd-checks">' + c.map(function (x) {
      return '<label class="check fd-check"><input type="checkbox" data-sumfield value="' + esc(x.name) + '"' + (mine.indexOf(x.name) >= 0 ? ' checked' : '') + '><span>' +
        esc(psumShort(x.label) || x.name) + ' <small class="muted">(' + esc(t('fields.psum_goal', x.panel_goal)) + ')</small></span></label>';
    }).join('') + '</div>', t('fields.psum_fields_hint'));
    var d = ['full', 'mid', 'short'].indexOf(f.sum_detail) >= 0 ? f.sum_detail : 'auto';
    h += row(t('fields.psum_detail'), '<div class="seg" data-seg="sum_detail">' + ['auto', 'full', 'mid', 'short'].map(function (v) {
      return '<button type="button" data-v="' + v + '"' + (d === v ? ' class="on"' : '') + '>' + esc(t('fields.psum_detail_' + v)) + '</button>';
    }).join('') + '</div>', t('fields.psum_detail_hint_' + d));
    if (d === 'auto') {
      h += row(t('fields.psum_limit'), inp('sum_limit', f.sum_limit || '', 'type="number" min="1" max="200" step="1" inputmode="numeric" placeholder="' + SUMLIMIT + '"'),
        t('fields.psum_limit_hint', [Number(f.sum_limit) > 0 ? Number(f.sum_limit) : SUMLIMIT, 3 * (Number(f.sum_limit) > 0 ? Number(f.sum_limit) : SUMLIMIT)]));
    }
    h += check('sum_fold', f.sum_fold, t('fields.psum_fold')) + '<small class="fd-under muted">' + esc(t('fields.psum_fold_hint')) + '</small>';
    h += row(t('fields.psum_all_label'), inp('sum_all_label', f.sum_all_label || '', 'maxlength="80" placeholder="' + esc(t('gform.sum_all')) + '"'),
      t('fields.psum_all_label_hint'));
    h += check('sum_hide_done', f.sum_hide_done, t('fields.psum_hide_done'));
    if (!f.sum_hide_done) {
      h += row(t('fields.psum_done_label'), inp('sum_done_label', f.sum_done_label || '', 'maxlength="80" placeholder="' + esc(t('gform.sum_done')) + '"'),
        t('fields.psum_done_label_hint'));
    }
    return h;
  }

  // peopleType - pole, które może mieć listę zapisanych: pole wyboru (osoby
  // pod opcjami) albo liczba (gość podaje imiona zadeklarowanych osób)
  function peopleType(f) { return f.type === 'checkbox-group' || f.type === 'number'; }

  // peopleListHTML - lista zapisanych pod opcjami na stronie gościa
  // (people_list.go)
  function peopleListHTML(f) {
    return '<div class="fd-box fd-plist"><h5>' + esc(t('fields.people_title')) + '</h5>' +
      check('people_list', f.people_list, t('fields.people_list')) +
      '<small class="fd-under muted">' + esc(t(f.type === 'number' ? 'fields.people_list_hint_number' : 'fields.people_list_hint')) + '</small>' +
      (f.people_list ? check('people_slots', f.people_slots, t('fields.people_slots')) +
        '<small class="fd-under muted">' + esc(t(f.panel_goal > 0 ? 'fields.people_slots_hint' : 'fields.people_slots_nogoal')) + '</small>' : '') +
      '</div>';
  }

  // --- edycja zbiorcza --------------------------------------------------
  //
  // Kilka zaznaczonych pól (Ctrl+klik, Shift+klik, „zaznacz wszystkie pola
  // tego rodzaju”) - panel pokazuje ustawienia, które mają sens dla nich
  // razem. Każde ustawienie trafia tylko do pól, których dotyczy (BULK.ok);
  // różne wartości w zaznaczonych polach widać jako „różne” / stan pośredni.

  function typeKey(f) { return f.type === 'text' && f.subtype === 'tel' ? 'tel' : f.type; }
  function isMulti() { return msel.length > 1; }
  function isSel(f) { return isMulti() ? msel.indexOf(f._id) >= 0 : f._id === sel; }
  function bulkFields() { return fields.filter(function (f) { return msel.indexOf(f._id) >= 0; }); }
  function sameType(type) { return fields.filter(function (f) { return typeKey(f) === type; }); }

  function noRole(f) { return isInput(f.type) && !roleOf(f); }
  function isType() {
    var ts = Array.prototype.slice.call(arguments);
    return function (f) { return ts.indexOf(f.type) >= 0; };
  }

  // BULK - ustawienia edycji zbiorczej: ok(f) - czy dotyczy pola,
  // get(f) - wartość do porównania, set(f, v) - zmiana
  var BULK = {
    required: {ok: noRole, get: function (f) { return !!f.required; }, set: function (f, v) { f.required = v; }},
    tkind: {ok: function (f) { return f.type === 'text' && roleOf(f) !== 'email'; },
      get: function (f) { return f.subtype || 'text'; }, set: function (f, v) { f.subtype = v; }},
    hsize: {ok: isType('header'),
      get: function (f) { return f.subtype === 'h3' ? 'h3' : (f.subtype === 'h4' || f.subtype === 'h5' || f.subtype === 'h6') ? 'h4' : 'h2'; },
      set: function (f, v) { f.subtype = v; }},
    bold: {ok: function (f) { return f.type !== 'divider' && !!plain(f.label); },
      get: function (f) { return isBold(f.label); }, set: function (f, v) { f.label = setBold(f.label, v); }},
    line: {ok: isType('header', 'divider'), get: function (f) { return f.type === 'header' ? (f.line || '') : lineOf(f); },
      set: function (f, v) { if (v) f.line = v; else delete f.line; }},
    line_color: {ok: function (f) { return BULK.line.ok(f) && lineOf(f) !== 'none'; }, get: lineColor,
      set: function (f, v) { if (v) f.line_color = v; else delete f.line_color; }},
    placeholder: {ok: isType('text', 'textarea', 'number')},
    maxlength: {ok: isType('text', 'textarea'), num: true},
    rows: {ok: isType('textarea'), num: true},
    min: {ok: isType('number')},
    max: {ok: isType('number')},
    step: {ok: isType('number')},
    inline: {ok: isType('radio-group', 'checkbox-group'), get: function (f) { return !!f.inline; }, set: function (f, v) { f.inline = v; }},
    other: {ok: isType('radio-group', 'checkbox-group'), get: function (f) { return !!f.other; }, set: function (f, v) { f.other = v; }},
    multiple: {ok: isType('select'), get: function (f) { return !!f.multiple; }, set: function (f, v) {
      f.multiple = v;
      if (!v) {
        var seen = false;
        (f.values || []).forEach(function (o) { if (o.selected) { if (seen) o.selected = false; seen = true; } });
      }
    }},
    multipl: {ok: isType('multiplierField')},
    pre: {ok: isType('multiplierField')},
    post: {ok: isType('multiplierField')},
    _panel: {ok: noRole, get: inPanel, set: function (f, v) { f.panel = v; }},
    panel_place: {ok: function (f) { return noRole(f) && inPanel(f); },
      get: function (f) { return f.panel_place === 'field' ? 'field' : 'panel'; },
      set: function (f, v) { if (v === 'field') f.panel_place = 'field'; else delete f.panel_place; }},
    panel_goal: {ok: function (f) { return noRole(f) && inPanel(f); }, num: true},
    people_list: {ok: peopleType, flag: true},
    people_slots: {ok: function (f) { return peopleType(f) && !!f.people_list; }, flag: true},
    mgr_people: {ok: isType('checkbox-group'), flag: true},
    mgr_hidden: {ok: function (f) { return noRole(f) && !f.mgr_people; }, flag: true},
    _w: {ok: function (f) { return isInput(f.type); }, get: function (f) { return f._w || 12; }, set: function (f, v) { f._w = +v; }},
    _nr: {ok: function (f) { return isInput(f.type) && (f._w || 12) < 12; }, get: function (f) { return !!f._nr; }, set: function (f, v) { f._nr = v; }}
  };

  function bulkDef(prop) {
    var d = BULK[prop];
    if (!d.get) d.get = d.flag ? function (f) { return !!f[prop]; } : function (f) { return f[prop] === undefined ? '' : String(f[prop]); };
    if (!d.set) {
      d.set = d.flag ? function (f, v) {
        if (v) f[prop] = true; else delete f[prop];
        if (prop === 'mgr_people' && v) delete f.mgr_hidden;
      } : function (f, v) {
        if (v === '') delete f[prop]; else f[prop] = d.num ? Number(v) : v;
      };
    }
    return d;
  }

  // bulkScope - zaznaczone pola, których dotyczy ustawienie, i ich wartość
  // (mixed - różne)
  function bulkScope(prop) {
    var d = bulkDef(prop);
    var list = bulkFields().filter(d.ok);
    var vals = list.map(d.get);
    var mixed = vals.some(function (v) { return v !== vals[0]; });
    return {list: list, value: mixed ? null : vals[0], mixed: mixed};
  }

  // bulkNote - „(3 z 5)”, gdy ustawienie dotyczy tylko części zaznaczonych
  function bulkNote(s) {
    var n = msel.length;
    return s.list.length < n ? ' (' + t('fields.bulk_of', [s.list.length, n]) + ')' : '';
  }

  function bulkCheck(prop, label) {
    var s = bulkScope(prop);
    if (!s.list.length) return '';
    return '<label class="check fd-check"><input type="checkbox" data-bulk="' + prop + '"' + (s.value === true ? ' checked' : '') +
      (s.mixed ? ' data-indet' : '') + '><span>' + esc(label + bulkNote(s)) + '</span></label>';
  }

  function bulkSeg(prop, label, opts, hint) {
    var s = bulkScope(prop);
    if (!s.list.length) return '';
    return row(label + bulkNote(s), '<div class="seg' + (prop === 'line' ? ' fd-lines' : prop === '_w' ? ' fd-widths' : '') + '" data-bulk-seg="' + prop + '">' + opts.map(function (o) {
      return '<button type="button" data-v="' + esc(o[0]) + '"' + (s.value === String(o[0]) || s.value === o[0] ? ' class="on"' : '') +
        (o[2] ? ' title="' + esc(o[2]) + '"' : '') + '>' + o[1] + '</button>';
    }).join('') + '</div>', s.mixed ? t('fields.bulk_mixed_hint') : (hint || ''));
  }

  function bulkInp(prop, label, attrs) {
    var s = bulkScope(prop);
    if (!s.list.length) return '';
    return row(label + bulkNote(s), '<input class="inp" data-bulk-inp="' + prop + '" value="' + esc(s.mixed ? '' : s.value) + '"' +
      (s.mixed ? ' placeholder="' + esc(t('fields.bulk_mixed')) + '"' : '') + ' ' + (attrs || '') + '>');
  }

  // bulkCondHTML - „Kiedy pokazać” dla wszystkich zaznaczonych (bez pól
  // z rolą); warunek może zależeć tylko od pola nad wszystkimi
  function bulkCondHTML(list) {
    var cf = list.filter(function (f) { return !roleOf(f); });
    if (isAddons || !cf.length) return '';
    var first = Math.min.apply(null, cf.map(function (f) { return indexOfId(f._id); }));
    var ps = parentsFor(first);
    var curs = cf.map(function (f) { return f.show_if ? f.show_if.field : ''; });
    var mixed = curs.some(function (c) { return c !== curs[0]; });
    if (!ps.length && !curs.some(Boolean)) return '';
    var cur = mixed ? null : curs[0];
    // bez własnego warunku pole idzie za sekcją (jak w condHTML): opcja ''
    // nazywa się tak, jak zadziała dla wszystkich zaznaczonych naraz
    var secs = cf.map(function (f) {
      var s = f.type === 'header' ? null : sectionOf(indexOfId(f._id));
      return s && s.show_if ? s : null;
    });
    var inSec = secs.filter(Boolean).length;
    var none = inSec === cf.length ? 'fields.cond_section' : inSec ? 'fields.bulk_cond_none' : 'fields.cond_always';
    var o = (mixed ? '<option value="-" selected>' + esc(t('fields.bulk_mixed')) + '</option>' : '') +
      '<option value=""' + (cur === '' ? ' selected' : '') + '>' + esc(t(none)) + '</option>';
    var sameSec = inSec === cf.length && secs.every(function (s) { return s === secs[0]; }) ? secs[0] : null;
    var parent = null;
    ps.forEach(function (p) {
      if (p.name === cur) parent = p;
      o += '<option value="' + esc(p.name) + '"' + (cur === p.name ? ' selected' : '') + '>' + esc(t('fields.cond_when', plain(p.label) || p.name)) + '</option>';
    });
    if (cur && !parent) {
      // wspólny warunek od pola niżej niż pierwsze zaznaczone (albo
      // nieistniejącego) - pokazujemy go, a nie pierwszą opcję listy
      var cp = byName(cur);
      if (cp && isChoice(cp)) parent = cp;
      o += '<option value="' + esc(cur) + '" selected>' + (cp ? '' : '⚠ ') + esc(cp ? t('fields.cond_when', plain(cp.label) || cur) : cur) + '</option>';
    }
    var h = '<div class="fd-box fd-cond"><h5>' + esc(t('fields.cond_title')) + (cf.length < msel.length ? ' (' + esc(t('fields.bulk_of', [cf.length, msel.length])) + ')' : '') + '</h5>' +
      row(t('fields.cond_show'), '<select class="inp" data-bulk-cond>' + o + '</select>');
    if (parent) {
      h += '<div class="fd-condvals">' + (parent.values || []).map(function (x) {
        var v = optValue(x);
        var n = cf.filter(function (f) { return (f.show_if.values || []).indexOf(v) >= 0; }).length;
        return '<label class="check fd-check"><input type="checkbox" data-bulk-condval value="' + esc(v) + '"' + (n === cf.length ? ' checked' : '') +
          (n && n < cf.length ? ' data-indet' : '') + '><span>' + esc(x.label) + '</span></label>';
      }).join('') + '</div>';
    }
    if (sameSec) {
      h += '<p class="muted small">' + esc(t('fields.cond_in_section', [plain(sameSec.label), condText(sameSec.show_if)])) + '</p>';
    } else if (inSec) {
      h += '<p class="muted small">' + esc(t('fields.bulk_cond_sections', [inSec, cf.length])) + '</p>';
    }
    return h + '<small class="muted">' + esc(t('fields.bulk_cond_hint')) + '</small></div>';
  }

  function bulkHTML() {
    var list = bulkFields();
    var types = {};
    list.forEach(function (f) { var k = typeKey(f); types[k] = (types[k] || 0) + 1; });
    var tkeys = Object.keys(types);
    var h = '<div class="fd-ph"><h4>' + esc(t('fields.bulk_title', list.length)) + '</h4>' +
      '<button class="link" data-deselect>' + esc(t('fields.bulk_clear')) + '</button></div>';
    // rodzaje wśród zaznaczonych - klik zawęża zaznaczenie do jednego
    h += '<div class="fd-bulk-types">' + tkeys.map(function (k) {
      return tkeys.length > 1
        ? '<button type="button" class="chip" data-bulk-only="' + k + '" title="' + esc(t('fields.bulk_only')) + '">' + esc(t('fields.type.' + k)) + ' <b>' + types[k] + '</b></button>'
        : '<span class="chip">' + esc(t('fields.type.' + k)) + ' <b>' + types[k] + '</b></span>';
    }).join('') + '</div>';
    if (tkeys.length > 1) h += '<small class="muted">' + esc(t('fields.bulk_only_hint')) + '</small>';

    // zamiana rodzaju: wszystkie w tej samej grupie, bez ról
    var group = null;
    if (!isAddons && !list.some(roleOf)) {
      [CHOICE, PLAIN].forEach(function (g) {
        if (list.every(function (f) { return g.indexOf(f.type) >= 0 && typeKey(f) !== 'tel'; })) group = g;
      });
    }
    if (group) {
      var one = tkeys.length === 1 ? list[0].type : '';
      h += row(t('fields.kind'), '<select class="inp" data-bulk-convert>' + (one ? '' : '<option value="" selected>' + esc(t('fields.bulk_mixed')) + '</option>') +
        group.map(function (g) {
          return '<option value="' + g + '"' + (g === one ? ' selected' : '') + '>' + esc(t('fields.type.' + g)) + '</option>';
        }).join('') + '</select>');
    }

    h += bulkCheck('required', t('fields.required'));
    h += bulkSeg('tkind', t('fields.text_kind'), [['text', esc(t('fields.type.text'))], ['email', esc(t('fields.role.email'))], ['tel', esc(t('fields.type.tel'))]]);
    h += bulkSeg('hsize', t('fields.header_size'), [['h2', esc(t('fields.size_l'))], ['h3', esc(t('fields.size_m'))], ['h4', esc(t('fields.size_s'))]]);
    h += bulkCheck('bold', t('fields.bulk_bold'));
    var ls = bulkScope('line');
    if (ls.list.length) {
      var allHead = ls.list.every(isType('header'));
      var lvals = allHead ? [''].concat(LINES, ['none']) : LINES;
      h += bulkSeg('line', t(allHead ? 'fields.underline_style' : 'fields.line_style'), lvals.map(function (v) {
        return [v, (v && v !== 'none' ? '<i class="fd-ln ln-' + v + '"></i>' : '') + '<span>' + esc(t('fields.line_' + (v || 'default'))) + '</span>', t('fields.line_' + (v || 'default'))];
      }));
      var cs = bulkScope('line_color');
      if (cs.list.length) {
        var c = cs.mixed ? null : cs.value;
        h += row(t('fields.line_color') + bulkNote(cs), '<div class="fd-colors">' +
          '<button type="button" class="fd-sw def' + (c === '' ? ' on' : '') + '" data-bulk-lcolor="" title="' + esc(t('fields.line_color_default')) + '"></button>' +
          LINE_COLORS.map(function (x) {
            return '<button type="button" class="fd-sw' + (c && c.toLowerCase() === x ? ' on' : '') + '" data-bulk-lcolor="' + x + '" style="background:' + x + '" title="' + x + '"></button>';
          }).join('') + '</div>');
      }
    }
    h += bulkInp('placeholder', t('fields.placeholder'));
    h += bulkInp('maxlength', t('fields.maxlength'), 'type="number" min="1" inputmode="numeric"');
    h += bulkInp('rows', t('fields.rows'), 'type="number" min="1" max="30"');
    if (bulkScope('min').list.length) {
      h += '<div class="fd-grid3">' + bulkInp('min', t('fields.min'), 'type="number"') + bulkInp('max', t('fields.max'), 'type="number"') +
        bulkInp('step', t('fields.step'), 'type="number" min="0" step="any"') + '</div>';
    }
    h += bulkCheck('inline', t('fields.inline'));
    h += bulkCheck('other', t('fields.other'));
    h += bulkCheck('multiple', t('fields.multiple'));
    if (bulkScope('multipl').list.length) {
      h += '<div class="fd-box">' + bulkInp('multipl', t('fields.price'), 'type="number" min="0" step="any" inputmode="decimal"') +
        '<div class="fd-grid2">' + bulkInp('pre', t('fields.before')) + bulkInp('post', t('fields.after')) + '</div>' +
        '<div class="fd-cur">' + ['Kč', '€', 'zł'].map(function (c) {
          return '<button type="button" class="btn quiet sm" data-bulk-currency="' + c + '">' + c + '</button>';
        }).join('') + '</div></div>';
    }

    if (!isAddons && bulkScope('_panel').list.length) {
      h += '<div class="fd-box fd-panel"><h5>' + esc(t('fields.panel_title')) + '</h5>' + bulkCheck('_panel', t('fields.panel_show')) +
        bulkSeg('panel_place', t('fields.panel_place'), ['panel', 'field'].map(function (v) { return [v, esc(t('fields.panel_place_' + v))]; })) +
        bulkInp('panel_goal', t('fields.panel_goal'), 'type="number" min="0" inputmode="numeric"') +
        '<small class="muted">' + esc(t('fields.panel_hint_' + panelMode)) + '</small></div>';
    }
    if (!isAddons && bulkScope('people_list').list.length) {
      h += '<div class="fd-box fd-plist"><h5>' + esc(t('fields.people_title')) + '</h5>' +
        bulkCheck('people_list', t('fields.people_list')) + bulkCheck('people_slots', t('fields.people_slots')) + '</div>';
    }
    if (!isAddons && (bulkScope('mgr_people').list.length || bulkScope('mgr_hidden').list.length)) {
      h += '<div class="fd-box fd-mgr"><h5>' + esc(t('fields.mgr_title')) + '</h5>' +
        bulkCheck('mgr_people', t('fields.mgr_people')) + bulkCheck('mgr_hidden', t('fields.mgr_hidden')) + '</div>';
    }

    h += bulkSeg('_w', t('fields.width'), WIDTHS.map(function (w) { return [w[0], w[1], t('fields.width_' + w[0])]; }), t('fields.width_hint'));
    h += bulkCheck('_nr', t('fields.new_row'));

    h += bulkCondHTML(list);

    h += '<div class="fd-actions"><button class="btn danger sm" data-bulk-del>' + esc(t('fields.bulk_delete', list.length)) + '</button></div>';
    return h;
  }

  // setMulti - zaznacza pola ids; jedno pole to zwykłe zaznaczenie
  function setMulti(ids) {
    ids = fields.filter(function (f) { return ids.indexOf(f._id) >= 0; }).map(function (f) { return f._id; });
    if (ids.length < 2) { select(ids[0] || 0); return; }
    if (trying) setTrying(false);
    msel = ids;
    sel = 0;
    markSel();
    renderProps();
  }

  function markSel() {
    root.classList.toggle('fd-multi', isMulti());
    canvas.querySelectorAll('.fd-item').forEach(function (el) {
      var f = byId(+el.dataset.id);
      el.classList.toggle('sel', !!f && isSel(f));
    });
  }

  function applyBulk(prop, v, key) {
    var d = bulkDef(prop);
    bulkFields().filter(d.ok).forEach(function (f) { d.set(f, v); });
    changed(key || '', !key);
  }

  function bulkDelete() {
    var list = bulkFields().filter(function (f) { return !locked(f); });
    if (!list.length) { RZ.toast(t('fields.sys_locked')); return; }
    var n = list.reduce(function (s, f) { return s + answersOf(f); }, 0);
    var doDelete = function () {
      list.forEach(function (f) {
        fields.splice(indexOfId(f._id), 1);
        if (isInput(f.type) && f.name) dropRefs(f.name);
        if (moneyId === f._id) moneyId = 0;
      });
      msel = [];
      sel = 0;
      changed('', true);
      RZ.toast(t('fields.bulk_deleted', list.length), {label: t('fields.undo'), action: undo});
    };
    dialog(t('fields.bulk_delete_title', list.length), '<p>' + esc(n ? t('fields.bulk_delete_answers', n) : t('fields.bulk_delete_text')) + '</p>',
      t('fields.bulk_delete', list.length), doDelete, true);
  }

  function bulkInput(el) {
    if (el.matches('[data-bulk-inp]')) {
      applyBulk(el.dataset.bulkInp, el.value, 'bulk:' + el.dataset.bulkInp);
      el.placeholder = '';
    }
  }

  function bulkChange(el) {
    if (el.matches('[data-bulk]')) { applyBulk(el.dataset.bulk, el.checked); return; }
    if (el.matches('[data-bulk-convert]')) {
      if (!el.value) return;
      bulkFields().forEach(function (f) { convert(f, el.value); });
      changed('', true);
      return;
    }
    if (el.matches('[data-bulk-cond]')) {
      if (el.value === '-') return;
      bulkFields().forEach(function (f) {
        if (roleOf(f)) return;
        if (!el.value) delete f.show_if;
        else if (!f.show_if || f.show_if.field !== el.value) f.show_if = {field: el.value, values: []};
      });
      changed('', true);
      return;
    }
    if (el.matches('[data-bulk-condval]')) {
      bulkFields().forEach(function (f) {
        if (roleOf(f) || !f.show_if) return;
        var vs = (f.show_if.values || []).filter(function (v) { return v !== el.value; });
        if (el.checked) vs.push(el.value);
        f.show_if.values = vs;
      });
      changed('', true);
    }
  }

  function bulkClick(b) {
    if (b.closest('[data-bulk-seg]')) { applyBulk(b.closest('[data-bulk-seg]').dataset.bulkSeg, b.dataset.v); return; }
    if (b.matches('[data-bulk-lcolor]')) { applyBulk('line_color', b.dataset.bulkLcolor); return; }
    if (b.matches('[data-bulk-currency]')) {
      bulkFields().filter(isType('multiplierField')).forEach(function (f) {
        f.pre = '(';
        f.post = ' ' + b.dataset.bulkCurrency + ')';
      });
      changed('', true);
      return;
    }
    if (b.matches('[data-bulk-only]')) {
      setMulti(bulkFields().filter(function (f) { return typeKey(f) === b.dataset.bulkOnly; }).map(function (f) { return f._id; }));
      return;
    }
    if (b.matches('[data-bulk-del]')) bulkDelete();
  }

  // selectSameHTML - skrót do edycji zbiorczej przy pojedynczym polu
  function selectSameHTML(f) {
    var n = sameType(typeKey(f)).length;
    if (n < 2) return '';
    return '<p class="fd-same"><button type="button" class="link" data-select-type="' + typeKey(f) + '">' +
      esc(t('fields.bulk_select_same', [t('fields.type.' + typeKey(f)), n])) + '</button></p>';
  }

  // bulkStartHTML - w przeglądzie: zaznacz wszystkie pola danego rodzaju
  function bulkStartHTML() {
    var types = {}, order = [];
    fields.forEach(function (f) {
      var k = typeKey(f);
      if (!types[k]) order.push(k);
      types[k] = (types[k] || 0) + 1;
    });
    order = order.filter(function (k) { return types[k] > 1; });
    if (!order.length) return '';
    return '<h5>' + esc(t('fields.bulk_start')) + '</h5><div class="fd-bulk-types">' + order.map(function (k) {
      return '<button type="button" class="chip" data-select-type="' + k + '">' + esc(t('fields.type.' + k)) + ' <b>' + types[k] + '</b></button>';
    }).join('') + '</div><p class="muted small">' + esc(t('fields.bulk_start_hint')) + '</p>';
  }

  function panelHTML(f) {
    var on = inPanel(f);
    var h = '<div class="fd-box fd-panel"><h5>' + esc(t('fields.panel_title')) + '</h5>' +
      check('_panel', on, t('fields.panel_show'));
    if (on) {
      var place = f.panel_place === 'field' ? 'field' : 'panel';
      h += row(t('fields.panel_place'), '<div class="seg" data-place>' + ['panel', 'field'].map(function (v) {
        return '<button type="button" data-v="' + v + '"' + (place === v ? ' class="on"' : '') + '>' + esc(t('fields.panel_place_' + v)) + '</button>';
      }).join('') + '</div>', t('fields.panel_place_hint'));
      h += '<p class="fd-place-all muted">' + esc(t('fields.panel_place_all')) + ' ' +
        '<button type="button" class="link" data-place-all="panel">' + esc(t('fields.panel_place_panel')) + '</button> · ' +
        '<button type="button" class="link" data-place-all="field">' + esc(t('fields.panel_place_field')) + '</button></p>';
      h += row(t('fields.panel_goal'), inp('panel_goal', f.panel_goal || '', 'type="number" min="0" inputmode="numeric"'), t('fields.panel_goal_hint'));
      if (CHOICE.indexOf(f.type) >= 0) {
        var o = '<option value="">' + esc(t('fields.panel_all')) + '</option>';
        (f.values || []).forEach(function (v) {
          o += '<option value="' + esc(v.label) + '"' + (f.panel_only === v.label ? ' selected' : '') + '>' + esc(v.label) + '</option>';
        });
        h += row(t('fields.panel_only'), '<select class="inp" data-panel-only>' + o + '</select>', t('fields.panel_only_hint'));
      }
    }
    // wygląd zestawienia opcji: w panelu i w "Σ" własnego tekstu (optStyle
    // w form_stats.go); przy polu i przy "licz tylko opcję" nie ma czego układać
    var text = panelMode === 'text';
    if (CHOICE.indexOf(f.type) >= 0 && !f.panel_only && (text || (on && f.panel_place !== 'field'))) {
      if (text) h += '<p class="fd-place-all muted">' + esc(t('fields.panel_look_text')) + '</p>';
      h += lookHTML(f);
    }
    h += '<small class="muted">' + esc(t('fields.panel_hint_' + panelMode)) + '</small></div>';
    return h;
  }

  // lookHTML - przełączniki wyglądu zestawienia; pierwsza wartość ('') to
  // ustawienie domyślne, nie trafia do definicji pola
  function lookHTML(f) {
    function seg(prop, vals, labels) {
      var cur = f[prop] || '';
      return '<div class="seg" data-pseg="' + prop + '">' + vals.map(function (v, i) {
        return '<button type="button" data-v="' + v + '"' + (cur === v ? ' class="on"' : '') + '>' + esc(t('fields.' + prop + '_' + labels[i])) + '</button>';
      }).join('') + '</div>';
    }
    var h = row(t('fields.panel_layout'), seg('panel_layout', ['', 'list', 'chips', 'total'], ['auto', 'list', 'chips', 'total']), t('fields.panel_layout_hint'));
    if (f.panel_layout === 'total') return h;
    h += row(t('fields.panel_other'), seg('panel_other', ['', 'each', 'hide'], ['group', 'each', 'hide']), t('fields.panel_other_hint'));
    h += row(t('fields.panel_zero'), seg('panel_zero', ['', 'hide'], ['show', 'hide']));
    h += row(t('fields.panel_sort'), seg('panel_sort', ['', 'count', 'name'], ['form', 'count', 'name']));
    return h;
  }

  // condHTML - "Kiedy pokazać": zawsze / jak sekcja / gdy pole wyboru wyżej
  // ma jedną z zaznaczonych opcji
  function condHTML(f) {
    if (isAddons) return '';
    var head = f.type === 'header';
    var h = '<div class="fd-box fd-cond"><h5>' + esc(t(head ? 'fields.cond_title_section' : 'fields.cond_title')) + '</h5>';
    if (roleOf(f)) return h + '<small class="muted">' + esc(t('fields.cond_role')) + '</small></div>';
    var i = indexOfId(f._id);
    var ps = parentsFor(i);
    var sec = head ? null : sectionOf(i);
    var secCond = sec && sec.show_if;
    if (!ps.length && !f.show_if) {
      return h + (secCond ? '<p class="muted small">' + esc(t('fields.cond_in_section', [plain(sec.label), condText(secCond)])) + '</p>' : '') +
        '<small class="muted">' + esc(t('fields.cond_none')) + '</small></div>';
    }
    var cur = f.show_if ? f.show_if.field : '';
    var o = '<option value="">' + esc(t(secCond ? 'fields.cond_section' : 'fields.cond_always')) + '</option>';
    ps.forEach(function (p) {
      o += '<option value="' + esc(p.name) + '"' + (cur === p.name ? ' selected' : '') + '>' + esc(t('fields.cond_when', plain(p.label) || p.name)) + '</option>';
    });
    var parent = null;
    ps.forEach(function (p) { if (p.name === cur) parent = p; });
    if (cur && !parent) o += '<option value="' + esc(cur) + '" selected>⚠ ' + esc(cur) + '</option>';
    h += row(t('fields.cond_show'), '<select class="inp" data-cond-field>' + o + '</select>');
    if (parent) {
      var vals = f.show_if.values || [];
      h += '<div class="fd-condvals">' + (parent.values || []).map(function (x) {
        var v = optValue(x);
        return '<label class="check fd-check"><input type="checkbox" data-cond-val value="' + esc(v) + '"' + (vals.indexOf(v) >= 0 ? ' checked' : '') + '><span>' + esc(x.label) + '</span></label>';
      }).join('') + '</div>';
      if (!vals.length) h += '<small class="miss">' + esc(t('fields.cond_novalues')) + '</small>';
    } else if (cur) {
      h += '<small class="miss">' + esc(t('fields.cond_bad')) + '</small>';
    }
    if (secCond) {
      h += '<p class="muted small">' + esc(t('fields.cond_in_section', [plain(sec.label), condText(secCond)])) +
        (f.show_if ? ' ' + esc(t('fields.cond_own')) : '') + '</p>';
    }
    if (head) h += '<small class="muted">' + esc(t('fields.cond_section_hint')) + '</small>';
    return h + '</div>';
  }

  // depHTML - wybór pola, od którego zależą opcje
  function depHTML(f) {
    if (isAddons) return '';
    var ps = parentsFor(indexOfId(f._id));
    if (!ps.length && !f.depends_on) return '';
    var o = '<option value="">' + esc(t('fields.dep_none')) + '</option>', found = false;
    ps.forEach(function (p) {
      if (p.name === f.depends_on) found = true;
      o += '<option value="' + esc(p.name) + '"' + (p.name === f.depends_on ? ' selected' : '') + '>' + esc(plain(p.label) || p.name) + '</option>';
    });
    if (f.depends_on && !found) o += '<option value="' + esc(f.depends_on) + '" selected>⚠ ' + esc(f.depends_on) + '</option>';
    return row(t('fields.dep_label'), '<select class="inp" data-depsel>' + o + '</select>', f.depends_on ? '' : t('fields.dep_hint'));
  }

  function optRowHTML(o, i, single) {
    return '<div class="fd-opt" data-i="' + i + '">' +
      '<input type="' + (single ? 'radio' : 'checkbox') + '" name="fd-optsel" data-opt-sel' + (o.selected ? ' checked' : '') + ' title="' + esc(t('fields.option_default')) + '">' +
      '<input class="inp" data-opt-label value="' + esc(o.label) + '" aria-label="' + esc(t('fields.option')) + ' ' + (i + 1) + '">' +
      '<button type="button" data-opt-up title="' + esc(t('fields.move_up')) + '">↑</button>' +
      '<button type="button" data-opt-del title="' + esc(t('common.delete')) + '">✕</button></div>';
  }

  // optGroups - grupy opcji pola zależnego: po jednej na opcję rodzica,
  // opcje z nieistniejącą już wartością rodzica i na końcu "przy każdym"
  function optGroups(f) {
    var p = depOf(f) && byName(f.depends_on);
    if (!p || !isChoice(p)) return null;
    var groups = (p.values || []).map(function (o) { return {when: optValue(o), label: o.label}; });
    var known = groups.map(function (g) { return g.when; });
    (f.values || []).forEach(function (o) {
      var w = o.when || '';
      if (w && known.indexOf(w) < 0) {
        known.push(w);
        groups.push({when: w, label: t('fields.dep_orphan', w), orphan: true});
      }
    });
    groups.push({when: '', label: t('fields.dep_always')});
    return groups;
  }

  function optionsHTML(f) {
    var single = f.type !== 'checkbox-group' && !(f.type === 'select' && f.multiple);
    var h = depHTML(f);
    var groups = optGroups(f);
    if (groups) {
      h += '<div class="f fd-f"><label>' + esc(t('fields.options')) + '</label>';
      groups.forEach(function (g) {
        h += '<div class="fd-optgroup' + (g.orphan ? ' orphan' : '') + '"><h6>' + esc(g.label) + '</h6><div class="fd-opts">';
        (f.values || []).forEach(function (o, i) { if ((o.when || '') === g.when) h += optRowHTML(o, i, single); });
        h += '</div><div class="fd-optbar"><button type="button" class="link" data-opt-add data-when="' + esc(g.when) + '">+ ' + esc(t('fields.option_add')) + '</button>' +
          '<button type="button" class="link" data-opt-paste data-when="' + esc(g.when) + '">' + esc(t('fields.option_paste')) + '</button></div></div>';
      });
      h += (single ? '<div class="fd-optbar"><button type="button" class="link" data-opt-nodefault>' + esc(t('fields.option_nodefault')) + '</button></div>' : '') +
        '<small>' + esc(t('fields.dep_hint')) + '</small></div>';
      return h;
    }
    h += '<div class="f fd-f"><label>' + esc(t('fields.options')) + '</label><div class="fd-opts">';
    (f.values || []).forEach(function (o, i) { h += optRowHTML(o, i, single); });
    h += '</div><div class="fd-optbar"><button type="button" class="link" data-opt-add>+ ' + esc(t('fields.option_add')) + '</button>' +
      '<button type="button" class="link" data-opt-paste>' + esc(t('fields.option_paste')) + '</button>' +
      (single ? '<button type="button" class="link" data-opt-nodefault>' + esc(t('fields.option_nodefault')) + '</button>' : '') +
      '</div><small>' + esc(t('fields.option_hint')) + '</small></div>';
    return h;
  }

  // --- zmiany ustawień ---------------------------------------------------

  function changed(key, rerenderProps) {
    msel = msel.filter(byId);
    if (msel.length < 2) msel = [];
    root.classList.toggle('fd-multi', isMulti());
    commit(key);
    render();
    if (rerenderProps) renderProps();
  }

  function setLabel(f, html) {
    f.label = html;
    if (f._new && !f._nameEdited && isInput(f.type) && !roleOf(f)) {
      var suffix = !isAddons ? '' : hasSuffix(f, PERSEAT) ? PERSEAT : hasSuffix(f, MULTI) ? MULTI : '';
      var old = f.name;
      f.name = uniqueName((slug(html) || f.type) + suffix, f._id);
      renameRefs(old, f.name);
      var k = props.querySelector('[data-prop="_name"]');
      if (k) k.value = f.name;
    }
  }

  function setRole(f, role) {
    var old = roleOf(f), oldName = f.name;
    if (role === old) return;
    if (role) {
      // inne pole z tą rolą wraca do zwykłego
      fields.forEach(function (x) {
        if (x !== f && x.name === ROLE[role]) {
          x.name = uniqueName(slug(x.label) || 'pole', x._id);
          renameRefs(ROLE[role], x.name);
        }
      });
      f.name = ROLE[role];
      delete f.show_if;
      f.required = true;
      if (role === 'email') f.subtype = 'email';
      else if (f.subtype === 'email') f.subtype = 'text';
      if (!plain(f.label) || f.label === t('fields.new.text')) f.label = t('fields.role.' + role);
    } else {
      f.name = uniqueName(slug(f.label) || 'pole', f._id);
    }
    renameRefs(oldName, f.name);
  }

  function setKey(f, value, errEl) {
    value = value.trim();
    var ok = /^[\p{L}0-9_.-]{1,80}$/u.test(value);
    var msg = '';
    if (!ok) msg = t('fields.key_bad');
    else if (nameTaken(value, f._id)) msg = t('fields.key_taken');
    else if (isReserved(value)) msg = t('fields.key_role_reserved');
    if (errEl) { errEl.textContent = msg; errEl.hidden = !msg; }
    if (msg) return false;
    renameRefs(f.name, value);
    f.name = value;
    f._nameEdited = true;
    return true;
  }

  function convert(f, type) {
    if (type === f.type) return;
    var from = f.type;
    f.type = type;
    if (CHOICE.indexOf(type) >= 0) {
      delete f.subtype;
      if (type === 'select') {
        f.className = 'form-control';
        f.multiple = false;
        delete f.inline; delete f.other; delete f.toggle;
      } else {
        delete f.multiple;
        if (from === 'select') delete f.className;
        f.inline = !!f.inline;
        f.other = !!f.other;
        if (type === 'checkbox-group') f.toggle = false; else delete f.toggle;
      }
      if (type !== 'checkbox-group') {
        var seen = false;
        (f.values || []).forEach(function (o) { if (o.selected) { if (seen) o.selected = false; seen = true; } });
      }
    } else {
      delete f.depends_on;
      f.subtype = type === 'date' ? undefined : type;
      if (f.subtype === undefined) delete f.subtype;
      if (type !== 'number') { delete f.min; delete f.max; delete f.step; }
      if (type !== 'textarea') delete f.rows;
      if (type === 'textarea' && !f.rows) f.rows = 3;
      if (type !== 'number' && moneyId === f._id) moneyId = 0;
    }
  }

  props.addEventListener('input', function (e) {
    if (isMulti()) { bulkInput(e.target); return; }
    var f = byId(sel);
    if (!f) return;
    var el = e.target;

    if (el.matches('[data-lcolor-pick]')) {
      f.line_color = el.value;
      props.querySelectorAll('.fd-sw.on').forEach(function (x) { x.classList.remove('on'); });
      changed('lcolor:' + f._id);
      return;
    }
    if (el.matches('.fd-rich')) {
      setLabel(f, cleanHTML(el.innerHTML));
      changed('label:' + f._id);
      return;
    }
    if (el.matches('[data-opt-label]')) {
      var i = +el.closest('.fd-opt').dataset.i;
      var o = f.values[i];
      if (!o.value || o.value === o.label) {
        renameValue(f.name, optValue(o), el.value);
        o.value = el.value;
      }
      o.label = el.value;
      changed('opt:' + f._id + ':' + i);
      return;
    }
    var prop = el.dataset.prop;
    if (!prop || el.type === 'checkbox') return;
    if (prop === '_name') {
      if (setKey(f, el.value, props.querySelector('.fd-keyerr'))) {
        props.querySelectorAll('.fd-snip').forEach(function (p) {
          var fn = p.dataset.fn;
          var snip = '{{.' + fn + ' "' + f.name + '"}}';
          p.querySelector('code').textContent = snip;
          p.querySelector('[data-copy]').dataset.copy = snip;
        });
        changed('key:' + f._id);
      }
      return;
    }
    if (el.value === '') delete f[prop];
    else f[prop] = el.type === 'number' && prop !== 'multipl' && prop !== 'value' && prop !== 'min' && prop !== 'max' && prop !== 'step' ? Number(el.value) : el.value;
    changed(prop + ':' + f._id);
    if (prop === 'multipl' || prop === 'pre' || prop === 'post') updateExample(f);
  });

  function updateExample(f) {
    var ex = props.querySelector('.fd-example');
    if (!ex) return;
    ex.innerHTML = esc(t('fields.example')) + ' 2 × ' + esc(f.multipl || 0) + ' → ' + esc(f.pre || '') +
      '<b>' + esc(2 * (Number(f.multipl) || 0)) + '</b>' + esc(f.post || '');
  }

  props.addEventListener('change', function (e) {
    if (isMulti()) { bulkChange(e.target); return; }
    var f = byId(sel);
    if (!f) return;
    var el = e.target;

    if (el.matches('[data-convert]')) { convert(f, el.value); changed('', true); return; }
    if (el.matches('[data-cond-field]')) {
      if (el.value) f.show_if = {field: el.value, values: []}; else delete f.show_if;
      changed('', true);
      return;
    }
    if (el.matches('[data-cond-val]')) {
      f.show_if.values = Array.prototype.filter.call(props.querySelectorAll('[data-cond-val]'), function (c) { return c.checked; })
        .map(function (c) { return c.value; });
      changed('', true);
      return;
    }
    if (el.matches('[data-sumfield]')) {
      var picked = Array.prototype.filter.call(props.querySelectorAll('[data-sumfield]'), function (c) { return c.checked; })
        .map(function (c) { return c.value; });
      // wszystkie zaznaczone = bez listy (obejmie też pola dodane później)
      if (picked.length && picked.length < props.querySelectorAll('[data-sumfield]').length) f.sum_fields = picked;
      else delete f.sum_fields;
      changed('', true);
      return;
    }
    if (el.matches('[data-depsel]')) {
      if (el.value) f.depends_on = el.value; else delete f.depends_on;
      changed('', true);
      return;
    }
    if (el.matches('[data-role]')) { setRole(f, el.value); changed('', true); return; }
    if (el.matches('[data-panel-only]')) {
      if (el.value) f.panel_only = el.value; else delete f.panel_only;
      changed('', true);
      return;
    }
    if (el.matches('[data-opt-sel]')) {
      var i = +el.closest('.fd-opt').dataset.i;
      if (el.type === 'radio') f.values.forEach(function (o, j) { o.selected = j === i; });
      else f.values[i].selected = el.checked;
      changed('');
      return;
    }
    var prop = el.dataset.prop;
    if (!prop || el.type !== 'checkbox') return;
    switch (prop) {
      case '_money':
        moneyId = el.checked ? f._id : (moneyId === f._id ? 0 : moneyId);
        break;
      case '_perseat':
      case '_multi':
        // jedno albo drugie: "na każde miejsce" i "gość dokłada" się wykluczają
        var base = baseName(f.name);
        var suf = prop === '_perseat' ? PERSEAT : MULTI;
        f.name = el.checked ? uniqueName(base + suf, f._id) : uniqueName(base, f._id);
        if (!hasSuffix(f, MULTI)) { delete f.multi_empty; delete f.multi_btn; }
        break;
      case 'multi_empty':
        if (el.checked) f.multi_empty = true; else delete f.multi_empty;
        break;
      case '_nr':
        f._nr = el.checked;
        break;
      case '_panel':
        f.panel = el.checked;
        break;
      case 'sum_hide_done':
      case 'sum_fold':
      case 'people_list':
      case 'people_slots':
      case 'mgr_people':
      case 'mgr_hidden':
        if (el.checked) f[prop] = true; else delete f[prop];
        if (prop === 'mgr_people' && el.checked) delete f.mgr_hidden;
        changed('', true);
        return;
      case 'multiple':
        f.multiple = el.checked;
        if (!el.checked) {
          var seen = false;
          (f.values || []).forEach(function (o) { if (o.selected) { if (seen) o.selected = false; seen = true; } });
        }
        break;
      default:
        f[prop] = el.checked;
    }
    changed('', true);
  });

  var savedRange = null;
  props.addEventListener('mousedown', function (e) {
    // przyciski paska etykiety nie mogą zabierać zaznaczenia z edytora
    if (e.target.closest('.fd-richbar button')) e.preventDefault();
  });

  props.addEventListener('paste', function (e) {
    if (!e.target.closest('.fd-rich')) return;
    // wklejamy sam tekst - formatowanie z Worda czy strony www zostaje za drzwiami
    e.preventDefault();
    var text = (e.clipboardData || window.clipboardData).getData('text/plain');
    document.execCommand('insertText', false, text.replace(/\s*\n\s*/g, ' '));
  });

  props.addEventListener('keydown', function (e) {
    if (e.target.matches('.fd-rich') && e.key === 'Enter' && !e.shiftKey) {
      // Enter to nowy wiersz w etykiecie (<br>), nie nowy <div>
      e.preventDefault();
      document.execCommand('insertLineBreak');
    }
    if (e.target.matches('[data-opt-label]') && e.key === 'Enter') {
      e.preventDefault();
      var oi = +e.target.closest('.fd-opt').dataset.i;
      var of = byId(sel);
      addOption(of, oi + 1, depOf(of) ? (of.values[oi].when || '') : undefined);
    }
    if (e.target.matches('[data-linkurl]') && e.key === 'Enter') {
      e.preventDefault();
      applyLink();
    }
  });

  function applyLink() {
    var row = props.querySelector('.fd-linkrow');
    var url = row.querySelector('input').value.trim();
    row.hidden = true;
    var ed = props.querySelector('.fd-rich');
    ed.focus();
    if (savedRange) {
      var s = window.getSelection();
      s.removeAllRanges();
      s.addRange(savedRange);
    }
    if (url) {
      if (!/^(https?:|mailto:|tel:)/i.test(url)) url = (url.indexOf('@') > 0 ? 'mailto:' : 'https://') + url;
      document.execCommand('createLink', false, url);
    } else {
      document.execCommand('unlink');
    }
    setLabel(byId(sel), cleanHTML(ed.innerHTML));
    changed('');
  }

  // addOption dodaje opcję na pozycji at (domyślnie na końcu); when - grupa
  // pola zależnego, nowa opcja staje na końcu tej grupy
  function addOption(f, at, when) {
    var n = (f.values || []).length + 1;
    var label = t('fields.new.option', n);
    f.values = f.values || [];
    if (at === undefined) {
      at = f.values.length;
      if (when !== undefined) {
        f.values.forEach(function (o, i) { if ((o.when || '') === when) at = i + 1; });
      }
    }
    var o = {label: label, value: label, selected: false};
    if (when) o.when = when;
    f.values.splice(at, 0, o);
    changed('', true);
    var el = props.querySelector('.fd-opt[data-i="' + at + '"] [data-opt-label]');
    if (el) { el.focus(); el.select(); }
  }

  props.addEventListener('click', function (e) {
    var f = byId(sel);
    var b = e.target.closest('button, [data-deselect]');
    if (!b) return;

    if (b.matches('[data-add]')) { addField(b.dataset.add); return; }
    if (b.matches('[data-deselect]')) { select(0); return; }
    if (b.matches('[data-try-end]')) { setTrying(false); return; }
    if (b.matches('[data-select-type]')) {
      setMulti(sameType(b.dataset.selectType).map(function (x) { return x._id; }));
      return;
    }
    if (isMulti()) { bulkClick(b); return; }
    if (!f) return;

    if (b.matches('[data-cmd]')) {
      var ed = props.querySelector('.fd-rich');
      if (b.dataset.cmd === 'link') {
        var s = window.getSelection();
        savedRange = s.rangeCount ? s.getRangeAt(0).cloneRange() : null;
        var row = props.querySelector('.fd-linkrow');
        row.hidden = false;
        var a = s.anchorNode && s.anchorNode.parentElement && s.anchorNode.parentElement.closest('a');
        row.querySelector('input').value = a ? a.getAttribute('href') : '';
        row.querySelector('input').focus();
        return;
      }
      ed.focus();
      document.execCommand(b.dataset.cmd, false, null);
      if (b.dataset.cmd === 'removeFormat') document.execCommand('unlink');
      setLabel(f, cleanHTML(ed.innerHTML));
      changed('');
      return;
    }
    if (b.matches('[data-linkok]')) { applyLink(); return; }

    if (b.closest('[data-seg]')) {
      f[b.closest('[data-seg]').dataset.seg] = b.dataset.v;
      changed('', true);
      return;
    }
    if (b.matches('[data-lcolor]')) {
      if (b.dataset.lcolor) f.line_color = b.dataset.lcolor; else delete f.line_color;
      changed('', true);
      return;
    }
    if (b.closest('[data-pseg]')) {
      var key = b.closest('[data-pseg]').dataset.pseg;
      if (b.dataset.v) f[key] = b.dataset.v; else delete f[key];
      changed('', true);
      return;
    }
    if (b.closest('[data-place]')) {
      if (b.dataset.v === 'field') f.panel_place = 'field'; else delete f.panel_place;
      changed('', true);
      return;
    }
    if (b.matches('[data-place-all]')) {
      // wszystkie pola ze stanem naraz - admin szybko porówna oba układy
      fields.forEach(function (x) {
        if (!inPanel(x)) return;
        if (b.dataset.placeAll === 'field') x.panel_place = 'field'; else delete x.panel_place;
      });
      changed('', true);
      return;
    }
    if (b.closest('[data-width]')) {
      f._w = +b.dataset.v;
      changed('', true);
      return;
    }
    if (b.matches('[data-currency]')) {
      f.pre = '(';
      f.post = ' ' + b.dataset.currency + ')';
      changed('', true);
      return;
    }
    if (b.matches('[data-opt-add]')) { addOption(f, undefined, b.dataset.when); return; }
    if (b.matches('[data-opt-nodefault]')) {
      (f.values || []).forEach(function (o) { o.selected = false; });
      changed('', true);
      return;
    }
    if (b.matches('[data-opt-del]')) {
      var gone = f.values.splice(+b.closest('.fd-opt').dataset.i, 1)[0];
      var v = optValue(gone);
      if (!f.values.some(function (o) { return optValue(o) === v; })) {
        // warunki innych pól na tę opcję
        fields.forEach(function (x) {
          if (x.show_if && x.show_if.field === f.name) x.show_if.values = x.show_if.values.filter(function (y) { return y !== v; });
        });
      }
      changed('', true);
      return;
    }
    if (b.matches('[data-opt-up]')) {
      // w polu zależnym w obrębie grupy
      var i = +b.closest('.fd-opt').dataset.i;
      var grp = depOf(f) ? (f.values[i].when || '') : null;
      var j = i - 1;
      while (j >= 0 && grp !== null && (f.values[j].when || '') !== grp) j--;
      if (j >= 0) {
        var tmp = f.values[j];
        f.values[j] = f.values[i];
        f.values[i] = tmp;
        changed('', true);
      }
      return;
    }
    if (b.matches('[data-opt-paste]')) {
      dialog(t('fields.option_paste'), '<p class="muted">' + esc(t('fields.option_paste_hint')) + '</p><textarea class="inp" rows="8" id="fd-paste"></textarea>',
        t('fields.option_paste_ok'), function () {
          var lines = document.getElementById('fd-paste').value.split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
          var when = b.dataset.when;
          f.values = f.values || [];
          var at = f.values.length;
          if (when !== undefined) f.values.forEach(function (o, k) { if ((o.when || '') === when) at = k + 1; });
          lines.forEach(function (l, k) {
            var o = {label: l, value: l, selected: false};
            if (when) o.when = when;
            f.values.splice(at + k, 0, o);
          });
          changed('', true);
        });
      setTimeout(function () { document.getElementById('fd-paste').focus(); }, 30);
      return;
    }
    if (b.matches('[data-copy]')) {
      if (navigator.clipboard) navigator.clipboard.writeText(b.dataset.copy);
      RZ.toast(t('fields.copied'));
      return;
    }
    if (b.matches('[data-act-sel]')) { act(b.dataset.actSel, f._id); }
  });

  props.addEventListener('toggle', function (e) {
    if (e.target.matches('.fd-adv')) {
      var f = byId(sel);
      if (f) f._keyOpen = e.target.open;
    }
  }, true);

  // --- akcje na polach ---------------------------------------------------

  function act(what, id) {
    var i = indexOfId(id);
    if (i < 0) return;
    var f = fields[i];
    switch (what) {
      case 'up':
        if (i > 0) { fields.splice(i, 1); fields.splice(i - 1, 0, f); changed(''); }
        break;
      case 'down':
        if (i < fields.length - 1) { fields.splice(i, 1); fields.splice(i + 1, 0, f); changed(''); }
        break;
      case 'dup':
        var c = JSON.parse(JSON.stringify(f));
        c._id = ++uid;
        c._orig = '';
        c._new = true;
        c._nameEdited = false;
        c._nr = false;
        if (isInput(c.type)) {
          if (roleOf(c)) {
            c.name = uniqueName(slug(c.label) || 'pole', c._id);
            c.required = false;
          } else {
            c.name = uniqueName(f.name.replace(/-\d+$/, ''), c._id);
          }
        }
        fields.splice(i + 1, 0, c);
        sel = c._id;
        msel = [];
        changed('', true);
        break;
      case 'del':
        if (locked(f)) { RZ.toast(t('fields.sys_locked')); break; }
        var n = answersOf(f);
        var doDelete = function () {
          fields.splice(i, 1);
          if (isInput(f.type) && f.name) dropRefs(f.name);
          if (moneyId === f._id) moneyId = 0;
          if (sel === f._id) sel = 0;
          changed('', true);
          RZ.toast(t('fields.deleted', plain(f.label) || t('fields.type.' + f.type)), {label: t('fields.undo'), action: undo});
        };
        if (n) {
          dialog(t('fields.delete_title'), '<p>' + esc(t('fields.delete_answers', plain(f.label), n)) + '</p>', t('fields.delete_field'), doDelete, true);
        } else {
          doDelete();
        }
        break;
    }
    if (what === 'up' || what === 'down') {
      var item = canvas.querySelector('[data-id="' + id + '"]');
      if (item) item.focus({preventScroll: false});
    }
  }

  canvas.addEventListener('click', function (e) {
    if (trying) return;
    var add = e.target.closest('[data-add]');
    if (add) {
      if (add.dataset.add === 'preset-person') {
        ['role:name', 'role:surname', 'role:email'].forEach(function (k) {
          var f = newField(k);
          if (f) fields.push(f);
        });
        sel = 0;
        changed('', true);
      }
      return;
    }
    var tool = e.target.closest('[data-act]');
    var item = e.target.closest('.fd-item');
    if (!item) {
      if (e.target === canvas || e.target.closest('.gform-form') === e.target) select(0);
      return;
    }
    var id = +item.dataset.id;
    if (tool) { act(tool.dataset.act, id); return; }
    if (e.ctrlKey || e.metaKey) {
      // Ctrl+klik: dodaj / usuń pole z zaznaczenia
      var ids = isMulti() ? msel.slice() : (sel ? [sel] : []);
      var at = ids.indexOf(id);
      if (at >= 0) ids.splice(at, 1); else ids.push(id);
      anchor = id;
      setMulti(ids);
      return;
    }
    if (e.shiftKey && anchor && byId(anchor)) {
      // Shift+klik: wszystkie pola od ostatnio klikniętego do tego
      var a = indexOfId(anchor), z = indexOfId(id);
      setMulti(fields.slice(Math.min(a, z), Math.max(a, z) + 1).map(function (x) { return x._id; }));
      return;
    }
    select(id);
  });

  canvas.addEventListener('mousedown', function (e) {
    ptrDown = true;
    if (e.shiftKey && e.target.closest('.fd-item')) e.preventDefault(); // bez zaznaczania tekstu
  });
  document.addEventListener('mouseup', function () { setTimeout(function () { ptrDown = false; }, 0); });

  canvas.addEventListener('change', function () {
    if (trying && tryConds) { tryConds.apply(); RZ.multiSync(canvas); }
  });

  canvas.addEventListener('dblclick', function (e) {
    if (!e.target.closest('.fd-item')) return;
    var ed = props.querySelector('.fd-rich');
    if (ed) ed.focus();
  });

  // --- przeciąganie ------------------------------------------------------

  document.getElementById('fd-pal').addEventListener('click', function (e) {
    var b = e.target.closest('[data-add]');
    if (b) addField(b.dataset.add);
  });

  document.getElementById('fd-pal').addEventListener('dragstart', function (e) {
    var b = e.target.closest('[data-add]');
    if (!b) return;
    dragSrc = {add: b.dataset.add};
    e.dataTransfer.effectAllowed = 'copy';
    e.dataTransfer.setData('text/plain', b.dataset.add);
  });

  canvas.addEventListener('dragstart', function (e) {
    var item = e.target.closest('.fd-item');
    if (!item) return;
    dragSrc = {move: +item.dataset.id};
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', item.dataset.id);
    setTimeout(function () { item.classList.add('dragging'); }, 0);
  });

  function clearDrop() {
    canvas.querySelectorAll('.drop-before, .drop-after').forEach(function (el) {
      el.classList.remove('drop-before', 'drop-after', 'horiz');
    });
    canvas.classList.remove('drop-end');
  }

  // ownRow stawia pole fields[i] w osobnym wierszu: nie dokleja się do
  // poprzedniego i następne pole też się do niego nie dokleja
  function ownRow(i) {
    fields[i]._nr = true;
    var nx = fields[i + 1];
    if (nx && isInput(nx.type)) nx._nr = true;
  }

  // ROWZONE - pas przy górnej/dolnej krawędzi wiersza z polami obok siebie,
  // gdzie upuszczenie wstawia pole jako nowy wiersz nad/pod nim
  var ROWZONE = 14;

  function dropTarget(e) {
    var items = Array.prototype.slice.call(canvas.querySelectorAll('.fd-item'));
    if (!items.length) return {index: 0, el: null};
    var best = null, bestD = Infinity;
    items.forEach(function (it) {
      var r = it.getBoundingClientRect();
      var dx = e.clientX < r.left ? r.left - e.clientX : e.clientX > r.right ? e.clientX - r.right : 0;
      var dy = e.clientY < r.top ? r.top - e.clientY : e.clientY > r.bottom ? e.clientY - r.bottom : 0;
      var d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; best = {el: it, r: r}; }
    });
    var horiz = best.el.parentNode.children.length > 1 || !best.el.classList.contains('w12');
    var before = horiz ? e.clientX < best.r.left + best.r.width / 2 : e.clientY < best.r.top + best.r.height / 2;
    var idx = indexOfId(+best.el.dataset.id);
    if (horiz) {
      var row = best.el.parentNode, rr = row.getBoundingClientRect();
      var up = e.clientY < rr.top + ROWZONE, down = e.clientY > rr.bottom - ROWZONE;
      if (up || down) {
        var edge = row.children[up ? 0 : row.children.length - 1];
        var ei = indexOfId(+edge.dataset.id);
        return {index: up ? ei : ei + 1, el: row, before: up, row: true};
      }
    }
    return {index: before ? idx : idx + 1, el: best.el, before: before, horiz: horiz};
  }

  canvas.addEventListener('dragover', function (e) {
    if (!dragSrc || trying) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = dragSrc.add ? 'copy' : 'move';
    clearDrop();
    var tg = dropTarget(e);
    if (tg.el) {
      tg.el.classList.add(tg.before ? 'drop-before' : 'drop-after');
      if (tg.horiz) tg.el.classList.add('horiz');
    }
  });

  canvas.addEventListener('dragleave', function (e) {
    if (!canvas.contains(e.relatedTarget)) clearDrop();
  });

  canvas.addEventListener('drop', function (e) {
    if (!dragSrc || trying) return;
    e.preventDefault();
    var tg = dropTarget(e);
    clearDrop();
    if (dragSrc.add) {
      addField(dragSrc.add, tg.index, tg.row);
    } else {
      var from = indexOfId(dragSrc.move);
      if (from >= 0) {
        var f = fields[from];
        var to = tg.index > from ? tg.index - 1 : tg.index;
        if (to !== from || tg.horiz || tg.row) {
          // upuszczone obok innego pola - staje w jego wierszu; przed polem
          // zaczynającym wiersz przejmuje jego „nowy wiersz”
          var tf = tg.el && byId(+tg.el.dataset.id);
          if (tg.horiz) {
            f._nr = !!(tg.before && tf && tf !== f && tf._nr);
            if (f._nr) tf._nr = false;
          }
          fields.splice(from, 1);
          fields.splice(to, 0, f);
          if (tg.row) ownRow(to);
          sel = f._id;
          changed('', true);
        }
      }
    }
    dragSrc = null;
  });

  document.addEventListener('dragend', function () {
    dragSrc = null;
    clearDrop();
    canvas.querySelectorAll('.dragging').forEach(function (el) { el.classList.remove('dragging'); });
  });

  // --- okno dialogowe ----------------------------------------------------

  var dlg = document.getElementById('fd-dlg');
  var dlgOK = null;
  function dialog(title, body, okLabel, onOK, danger) {
    dlg.querySelector('#fd-dlg-title').textContent = title;
    dlg.querySelector('.fd-dlg-body').innerHTML = body;
    var ok = document.getElementById('fd-dlg-ok');
    ok.textContent = okLabel;
    ok.className = danger ? 'btn danger' : 'btn';
    dlgOK = onOK;
    dlg.hidden = false;
    if (!body.match(/<textarea|<input/)) ok.focus();
  }
  function closeDialog() { dlg.hidden = true; dlgOK = null; }
  document.getElementById('fd-dlg-ok').addEventListener('click', function () {
    var fn = dlgOK;
    closeDialog();
    if (fn) fn();
  });
  document.getElementById('fd-dlg-cancel').addEventListener('click', closeDialog);
  dlg.addEventListener('click', function (e) { if (e.target === dlg) closeDialog(); });

  // --- zapis -------------------------------------------------------------

  function save() {
    if (btnSave.disabled) return;
    var bad = fields.filter(function (f) { return isInput(f.type) && !f.name; })[0];
    if (bad) { select(bad._id); RZ.toast(t('fields.key_bad')); return; }
    var badc = fields.filter(function (f) { return condProblem(f); })[0];
    if (badc) { select(badc._id); RZ.toast(condProblem(badc)); return; }

    btnSave.disabled = true;
    stateEl.textContent = t('common.loading');
    var selIdx = indexOfId(sel);
    var mIdx = msel.map(indexOfId);
    RZ.postJSON('/api/forms/' + formID + '/fields', {content: serialize(), moneyfield: moneyName(), renames: renames()})
      .then(function (resp) {
        counts = resp.counts || {};
        load(resp.content, resp.moneyfield);
        sel = selIdx >= 0 && fields[selIdx] ? fields[selIdx]._id : 0;
        msel = mIdx.filter(function (i) { return i >= 0 && fields[i]; }).map(function (i) { return fields[i]._id; });
        if (msel.length < 2) msel = [];
        savedSig = signature();
        undoStack = [];
        redoStack = [];
        current = snapshot();
        render();
        renderProps();
        afterChange();
        stateEl.textContent = t('common.saved');
        document.getElementById('fd-draft').hidden = true;
        RZ.toast(t('common.saved'));
      })
      .catch(function (err) {
        stateEl.textContent = '';
        RZ.toast(t('common.save_error') + ': ' + err.message);
      })
      .finally(function () { btnSave.disabled = false; });
  }

  btnSave.addEventListener('click', save);
  if (btnTry) btnTry.addEventListener('click', function () { setTrying(!trying); });
  btnUndo.addEventListener('click', undo);
  btnRedo.addEventListener('click', redo);

  root.querySelectorAll('[data-view]').forEach(function (b) {
    b.addEventListener('click', function () {
      root.querySelectorAll('[data-view]').forEach(function (x) { x.classList.toggle('on', x === b); });
      canvas.classList.toggle('phone', b.dataset.view === 'phone');
      try { localStorage.setItem('rezerwo.fields.view', b.dataset.view); } catch (e) { /* nic */ }
    });
  });

  function editing(el) {
    return el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  }

  document.addEventListener('keydown', function (e) {
    var mod = e.ctrlKey || e.metaKey;
    if (!dlg.hidden) {
      if (e.key === 'Escape') closeDialog();
      return;
    }
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); save(); return; }
    if (mod && !editing(document.activeElement)) {
      if (e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return; }
      if ((e.key.toLowerCase() === 'z' && e.shiftKey) || e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
    }
    if (editing(document.activeElement)) return;
    if (isMulti()) {
      if (e.key === 'Delete') { e.preventDefault(); bulkDelete(); }
      else if (e.key === 'Escape') select(0);
      return;
    }
    if (mod && e.key.toLowerCase() === 'a' && document.activeElement && document.activeElement.closest && document.activeElement.closest('#fd-canvas')) {
      e.preventDefault();
      setMulti(fields.map(function (x) { return x._id; }));
      return;
    }
    if (!sel) return;
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      act(e.key === 'ArrowUp' ? 'up' : 'down', sel);
    } else if (e.key === 'Delete') {
      e.preventDefault();
      act('del', sel);
    } else if (e.key === 'Escape') {
      select(0);
    } else if (e.key === 'Enter' && document.activeElement && document.activeElement.classList.contains('fd-item')) {
      select(+document.activeElement.dataset.id);
    }
  });

  canvas.addEventListener('focusin', function (e) {
    var item = e.target.closest('.fd-item');
    if (item && !ptrDown && !isMulti() && +item.dataset.id !== sel && e.target === item) select(+item.dataset.id);
  });

  window.addEventListener('beforeunload', function (e) {
    if (isDirty()) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  // --- start -------------------------------------------------------------

  RZ.loadLocale(document.documentElement.lang || 'pl').then(function () {
    load(FD_DATA.content, FD_DATA.moneyfield);
    savedSig = signature();

    // niezapisane zmiany sprzed wyjścia ze strony
    var draft = null;
    try { draft = JSON.parse(localStorage.getItem(draftKey) || 'null'); } catch (e) { draft = null; }
    if (draft && draft.base === savedSig && draft.snap) {
      restore(draft.snap);
      uid = fields.reduce(function (m, f) { return Math.max(m, f._id); }, uid);
      var bar = document.getElementById('fd-draft');
      bar.hidden = false;
      document.getElementById('fd-draft-discard').addEventListener('click', function () {
        try { localStorage.removeItem(draftKey); } catch (e) { /* nic */ }
        load(FD_DATA.content, FD_DATA.moneyfield);
        sel = 0;
        current = snapshot();
        undoStack = [];
        redoStack = [];
        bar.hidden = true;
        render();
        renderProps();
        afterChange();
      });
    } else if (draft) {
      try { localStorage.removeItem(draftKey); } catch (e) { /* nic */ }
    }

    try {
      if (localStorage.getItem('rezerwo.fields.view') === 'phone') root.querySelector('[data-view="phone"]').click();
    } catch (e) { /* nic */ }

    current = snapshot();
    render();
    renderProps();
    afterChange();
  });
})();
