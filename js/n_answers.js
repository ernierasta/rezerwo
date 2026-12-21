// n_answers.js - tabela odpowiedzi formularza.
// Ten sam komponent co tabela rezerwacji (n_table.js); kolumny pochodzą z pól
// formularza, więc powstają dopiero po wczytaniu danych.
//
// Formularze z warunkami (formconds.go): serwer liczy dla każdego zgłoszenia,
// których pól gość nie widział (row.na) i które są wypełnione mimo ukrycia
// (row.out), patrz form_report.go. Stąd:
//   - "n/d" w komórkach zamiast pustych, kolumny pogrupowane w sekcje,
//   - filtr gałęzi (wartość pola, od którego coś zależy); kolumny, których
//     nikt z pokazanych nie widział, same się chowają,
//   - zestawienie liczone od tych, którzy pole widzieli, pola zależne
//     w grupach wg wyboru rodzica,
//   - CSV widoku: tylko pokazane wiersze i kolumny.

(function () {
  'use strict';

  var page = document.getElementById('ans-page');
  if (!page) return;

  var formID = page.dataset.formId;
  var api = '/api/forms/' + formID + '/answers';

  var el = {
    table: document.getElementById('ans-table'),
    search: document.getElementById('ans-search'),
    quick: document.getElementById('ans-quick'),
    cols: document.getElementById('ans-cols'),
    notif: document.getElementById('ans-notif'),
    bar: document.getElementById('ans-bar'),
    barInfo: document.getElementById('ans-bar-info'),
    sum: document.getElementById('ans-sum'),
    detail: document.getElementById('ans-detail'),
    pane: document.getElementById('ans-pane'),
    branch: document.getElementById('ans-branch'),
    view: document.getElementById('ans-view'),
    summary: document.getElementById('ans-summary'),
    csvView: document.getElementById('ans-csv-view'),
    copy: document.getElementById('ans-copy')
  };

  var data = {rows: [], columns: [], sections: [], moneyField: ''};
  var colByKey = {};
  var quick = 'all';
  var branch = null;            // {key, value} - filtr gałęzi
  var viewKey = 'rezerwo.answers.view.' + formID;
  var view = 'table';
  try { if (localStorage.getItem(viewKey) === 'summary') view = 'summary'; } catch (e) { /* prywatne okno */ }
  var table;
  var currentDetailID = null;   // id odpowiedzi pokazanej w panelu szczegółów
  var paneKey = 'rezerwo.pane';  // wspólne z raportem rezerwacji
  var paneOn = true;            // czy boczna kolumna ze szczegółami jest włączona
  try { paneOn = localStorage.getItem(paneKey) !== '0'; } catch (e) { /* prywatne okno */ }

  function dateS(unix) {
    if (!unix || unix <= 0) return '';
    var d = new Date(unix * 1000);
    return d.getDate() + '.' + (d.getMonth() + 1) + '.' + d.getFullYear();
  }

  function mailText(r) { return dateS(r.last_mail) + (r.mail_count ? ' (' + r.mail_count + ')' : ''); }

  function statusHTML(status) {
    if (!status) return '';
    var cls = status === 'payed' ? 'paid' : status === 'ordered' ? 'ord' : 'off';
    var label = RZ.t('status.' + status);
    return '<span class="st ' + cls + '">' + (label === 'status.' + status ? status : label) + '</span>';
  }

  // prep dokłada do wierszy zbiory pól "n/d" i "poza warunkiem".
  function prep(rows) {
    rows.forEach(function (r) {
      r._na = {};
      r._out = {};
      (r.na || []).forEach(function (k) { r._na[k] = true; });
      (r.out || []).forEach(function (k) { r._out[k] = true; });
      r.picks = r.picks || {};
    });
    return rows;
  }

  function sectionLabel(i) {
    return i >= 0 && data.sections[i] ? data.sections[i].label : '';
  }

  function columns() {
    var cols = [
      {key: 'name', label: RZ.t('res.person'), text: function (r) { return (r.name + ' ' + r.surname).trim(); },
        render: function (r) {
          var name = document.createTextNode((r.name + ' ' + r.surname).trim());
          if (!r.edits || !r.edits.length) return name;
          // zgłoszenie poprawione w panelu (form_answer_edit.go)
          var s = document.createElement('span');
          s.appendChild(name);
          var m = node('span', 'muted', ' ✎');
          m.title = RZ.t('answers.edited');
          s.appendChild(m);
          return s;
        }},
      {key: 'email', label: 'e-mail'},
      {key: 'status', label: RZ.t('res.status'), render: function (r) { return statusHTML(r.status); },
        text: function (r) { return r.status ? RZ.t('status.' + r.status) : ''; }},
      {key: 'created', label: RZ.t('form.created'), type: 'date', text: function (r) { return dateS(r.created); },
        render: function (r) { return dateS(r.created); }},
      {key: 'last_mail', label: 'mail', type: 'date', text: mailText, render: mailText}
    ];
    var base = RZ.t('answers.base');
    cols.forEach(function (c) { c.group = base; });
    // kolumny z pól formularza, pogrupowane w sekcje; imię, nazwisko
    // i e-mail są już w kolumnach zgłoszenia
    data.columns.forEach(function (c) {
      if (c.role) return;
      cols.push({
        key: 'v_' + c.key,
        field: c,
        label: c.label,
        group: sectionLabel(c.section) || ' ',
        text: function (r) { return r._na[c.key] ? '' : (r.values[c.key] || ''); },
        render: function (r) {
          if (r._na[c.key] && !r.values[c.key]) return document.createTextNode(RZ.t('answers.na'));
          var pp = r.people && r.people[c.key];
          if (!pp) return document.createTextNode(r.values[c.key] || '');
          // pole liczbowe z imionami osób (people_list.go)
          var span = document.createElement('span');
          span.appendChild(document.createTextNode((r.values[c.key] || '') + ' '));
          var sm = document.createElement('small');
          sm.className = 'muted';
          sm.textContent = '(' + pp.join(', ') + ')';
          span.appendChild(sm);
          return span;
        },
        cellClass: function (r) { return r._out[c.key] ? 'out' : r._na[c.key] ? 'na' : ''; },
        cellTitle: function (r) {
          return r._out[c.key] ? RZ.t('answers.out_title') : r._na[c.key] ? RZ.t('answers.na_title') : '';
        }
      });
    });
    return cols;
  }

  // autoHide chowa kolumnę pola, którego nie widział nikt z pokazanych wierszy.
  function autoHide(col, rows) {
    if (!col.field) return false;
    var k = col.field.key;
    return rows.every(function (r) { return r._na[k]; });
  }

  function branchFilter(row) {
    if (!branch) return true;
    return (row.picks[branch.key] || []).indexOf(branch.value) >= 0;
  }

  function rowFilter(row) {
    return quickFilter(row) && branchFilter(row);
  }

  function quickFilter(row) {
    switch (quick) {
      case 'payed': return row.status === 'payed';
      case 'unpaid': return row.status !== 'payed';
      default: return true;
    }
  }

  // buildBranches - filtr gałęzi: pola, od których zależy jakiś warunek albo
  // opcje innego pola; jedna wartość naraz.
  function buildBranches() {
    var used = {};
    data.columns.forEach(function (c) {
      if (c.cond) used[c.cond.field] = true;
      if (c.parent) used[c.parent] = true;
    });
    data.sections.forEach(function (sec) { if (sec.cond) used[sec.cond.field] = true; });
    var any = false;
    data.columns.forEach(function (c) {
      if (!used[c.key] || !c.options) return;
      var grp = document.createElement('optgroup');
      grp.label = c.label;
      var seen = {};
      c.options.forEach(function (o) {
        if (seen[o.value]) return;
        seen[o.value] = true;
        var opt = document.createElement('option');
        opt.value = JSON.stringify([c.key, o.value]);
        opt.textContent = c.label + ': ' + o.label;
        grp.appendChild(opt);
      });
      el.branch.appendChild(grp);
      any = true;
    });
    el.branch.hidden = !any;
  }

  function updateBar(rows) {
    if (!rows.length) { el.bar.hidden = true; return; }
    el.bar.hidden = false;
    var one = document.getElementById('ans-edit');
    one.hidden = rows.length !== 1;
    if (rows.length === 1) one.href = editURL(rows[0].id);
    var money = sumMoney(rows);
    el.barInfo.textContent = rows.length + (money ? ' · ' + money : '');
  }

  function sumMoney(rows) {
    if (!data.moneyField) return '';
    var total = 0;
    rows.forEach(function (r) {
      // pole "ilość × cena" zapisuje się jako "2 * 250 = 500" - liczy się kwota po "="
      var s = String(r.values[data.moneyField] || '');
      if (s.indexOf('=') >= 0) s = s.slice(s.lastIndexOf('=') + 1);
      var v = parseInt(s.replace(/[^\d-]/g, ''), 10);
      if (!isNaN(v)) total += v;
    });
    if (!total) return '';
    return String(total).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  }

  function updateSum(rows) {
    var money = sumMoney(rows);
    el.sum.textContent = RZ.tN('count.answer', rows.length) + (money ? ' · ' + money : '');
  }

  // showDetail - panel z tym, co gość wpisał (puste pola pominięte);
  // false = panel wyłączony, kliknięcie wiersza go zaznacza (n_table.js)
  function showDetail(row) {
    if (!paneOn || view !== 'table') return false;
    currentDetailID = row.id;
    el.detail.hidden = false;
    el.detail.innerHTML = '';

    var head = document.createElement('div');
    head.className = 'pane-h';

    var h = document.createElement('h4');
    h.textContent = (row.name + ' ' + row.surname).trim() || row.email;
    head.appendChild(h);

    var x = document.createElement('button');
    x.type = 'button';
    x.className = 'pane-x';
    x.textContent = '×';
    x.title = RZ.t('common.close');
    x.setAttribute('aria-label', RZ.t('common.close'));
    x.addEventListener('click', hideDetail);
    head.appendChild(x);
    el.detail.appendChild(head);

    function line(k, v) {
      var d = document.createElement('div');
      d.className = 'kv-row';
      d.innerHTML = '<span class="muted"></span><span></span>';
      d.children[0].textContent = k;
      d.children[1].textContent = v;
      el.detail.appendChild(d);
    }

    function filled(c) { return String(row.values[c.key] || '').trim() !== ''; }

    if (row.email) line('e-mail', row.email);

    // pola w sekcjach formularza, tylko wypełnione; sekcja bez nich znika
    var bySec = [];
    data.columns.forEach(function (c) {
      if (c.role) return;   // imię, nazwisko i e-mail są w nagłówku panelu
      var last = bySec[bySec.length - 1];
      if (!last || last.section !== c.section) {
        last = {section: c.section, cols: []};
        bySec.push(last);
      }
      last.cols.push(c);
    });
    bySec.forEach(function (g) {
      var label = sectionLabel(g.section);
      var shown = g.cols.filter(filled);
      if (!shown.length) return;
      if (label) {
        var h = document.createElement('h5');
        h.className = 'sec-h';
        h.textContent = label;
        el.detail.appendChild(h);
      }
      shown.forEach(function (c) {
        var pp = row.people && row.people[c.key];
        line(c.label, row.values[c.key] + (pp ? ' (' + pp.join(', ') + ')' : ''));
        if (row._out[c.key]) {
          var v = el.detail.lastChild.children[1];
          v.className = 'out';
          v.title = RZ.t('answers.out_title');
        }
      });
    });

    // poprawka przez administratora (form_answer_edit.go)
    var edit = document.createElement('a');
    edit.className = 'btn quiet sm';
    edit.href = editURL(row.id);
    edit.textContent = RZ.t('answers.edit');
    el.detail.appendChild(edit);
    editHistory(row);
  }

  function editURL(id) { return '/admin/forms/' + formID + '/answers/' + id + '/edit'; }

  // editHistory - kto i kiedy poprawił zgłoszenie w panelu i co zmienił
  function editHistory(row) {
    if (!row.edits || !row.edits.length) return;
    var box = node('div', 'history');
    box.appendChild(node('h5', '', RZ.t('answers.edits')));
    row.edits.forEach(function (e) {
      var d = new Date(e.date * 1000);
      var when = dateS(e.date) + ' ' + d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0');
      var h = node('div', 'kv-row');
      h.appendChild(node('span', 'muted', when));
      h.appendChild(node('span', '', e.admin));
      box.appendChild(h);
      (e.changes || []).forEach(function (c) {
        var r = node('div', 'kv-row answer');
        r.appendChild(node('span', 'muted', c.label));
        r.appendChild(node('span', '', (c.old || '–') + ' → ' + (c.new || '–')));
        box.appendChild(r);
      });
    });
    el.detail.appendChild(box);
  }

  function hideDetail() {
    currentDetailID = null;
    el.detail.hidden = true;
  }

  // refreshDetail odtwarza otwarty panel po zmianie danych (np. statusu), żeby
  // nie trzeba było klikać wiersza ponownie.
  function refreshDetail() {
    if (currentDetailID === null || !paneOn) return;
    var row = null;
    data.rows.forEach(function (r) { if (r.id === currentDetailID) row = r; });
    if (row) showDetail(row);
    else hideDetail();
  }

  // --- zestawienie ----------------------------------------------------------

  function num(s) {
    var v = parseFloat(String(s || '').replace(/\s/g, '').replace(',', '.'));
    return isNaN(v) ? 0 : v;
  }

  function fmtNum(v) {
    var s = (Math.round(v * 100) / 100).toFixed(v % 1 ? 2 : 0);
    return s.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  }

  function node(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  // optionRows liczy wybory opcji pola wśród wierszy, które je widziały.
  // Pole zależne: każda grupa "when" osobno - opcja liczy się w grupie, gdy
  // rodzic ma tę wartość (jak countOptions w form_stats.go).
  function optionRows(c, seen) {
    var dep = !!c.parent;
    var opts = [];
    var known = {};
    (c.options || []).forEach(function (o) {
      known[o.value] = true;
      if (!dep) {
        if (opts.some(function (x) { return x.value === o.value; })) return;
        opts.push({value: o.value, label: o.label, when: '', n: 0});
      } else {
        opts.push({value: o.value, label: o.label, when: o.when || '', n: 0});
      }
    });
    var other = {}, otherOrder = [];
    seen.forEach(function (r) {
      var picks = r.picks[c.key] || [];
      var parent = dep ? (r.picks[c.parent] || []) : [];
      picks.forEach(function (v) {
        if (!known[v]) {
          if (!other[v]) { other[v] = 0; otherOrder.push(v); }
          other[v]++;
          return;
        }
        opts.forEach(function (o) {
          if (o.value === v && (!o.when || parent.indexOf(o.when) >= 0)) o.n++;
        });
      });
    });
    otherOrder.forEach(function (v) { opts.push({value: v, label: v, when: '', n: other[v], other: true}); });
    return opts;
  }

  // optionList - opcje z liczbą i procentem od total; przy długiej liście
  // opcje bez wyborów w jednej linii (shortOpts).
  function optionList(opts, total) {
    var ul = node('ul');
    var so = shortOpts(opts);
    so.opts.forEach(function (o) {
      var li = node('li', o.other ? 'other' : '');
      var p = pct(o.n, total);
      li.appendChild(node('span', '', o.label));
      li.appendChild(node('b', 'num', String(o.n)));
      li.appendChild(node('small', 'num', p + '%'));
      var bar = node('i', 'bar');
      var fill = node('i');
      fill.style.width = Math.min(p, 100) + '%';
      bar.appendChild(fill);
      li.appendChild(bar);
      ul.appendChild(li);
    });
    if (so.zero.length) {
      var rest = node('li', 'zero');
      rest.appendChild(node('span', 'muted', so.zero.map(function (o) { return o.label; }).join(', ')));
      rest.appendChild(node('b', 'num muted', '0'));
      ul.appendChild(rest);
    }
    return ul;
  }

  // fieldSummary liczy zestawienie pola dla pokazanych wierszy; z wyniku
  // powstaje karta (summaryCard) i tekst do schowka (summaryText).
  //   {label, notes, groups: [{title, opts, total}]}  - pole z opcjami
  //   {label, notes, sum, money}                      - liczba, ilość × cena
  //   {label, notes, filled}                          - pozostałe pola
  function fieldSummary(c, rows) {
    if (c.role) return null;
    var seen = rows.filter(function (r) { return !r._na[c.key]; });
    if (!seen.length) return null;
    var seenNote = seen.length < rows.length ? RZ.t('answers.seen', [seen.length, rows.length]) : '';
    var filled = seen.filter(function (r) { return String(r.values[c.key] || '').trim() !== ''; });
    var s = {label: c.label, notes: seenNote};

    if (c.options) {
      var opts = optionRows(c, seen);
      if (!c.parent) {
        s.groups = [{title: '', opts: opts, total: seen.length}];
        return s;
      }
      // grupy wg wyboru rodzica, etykiety z opcji rodzica
      var parent = colByKey[c.parent];
      var plabel = {};
      ((parent && parent.options) || []).forEach(function (o) { if (!plabel[o.value]) plabel[o.value] = o.label; });
      var groups = [], byWhen = {}, common = [];
      opts.forEach(function (o) {
        if (!o.when) { common.push(o); return; }
        if (!byWhen[o.when]) {
          byWhen[o.when] = {when: o.when, opts: []};
          groups.push(byWhen[o.when]);
        }
        byWhen[o.when].opts.push(o);
      });
      s.groups = [];
      groups.forEach(function (g) {
        // podstawa procentów: ci, którzy widzieli pole i wybrali tę wartość rodzica
        var base = seen.filter(function (r) { return (r.picks[c.parent] || []).indexOf(g.when) >= 0; }).length;
        if (!base) return;
        s.groups.push({title: (plabel[g.when] || g.when) + ' (' + base + ')', opts: g.opts, total: base});
      });
      if (common.some(function (o) { return o.n; })) {
        s.groups.push({title: groups.length ? RZ.t('answers.common_opts') : '', opts: common, total: seen.length});
      }
      return s;
    }

    s.notes = RZ.t('answers.filled', [filled.length, seen.length]) + (seenNote ? ' · ' + seenNote : '');
    if (c.type === 'number' || c.type === 'multiplierField') {
      var sum = 0, money = 0;
      filled.forEach(function (r) {
        var v = String(r.values[c.key]);
        if (c.type === 'multiplierField') {
          // "2 * 250 = 500": ilość przed "*", kwota po "="
          sum += num(v.split('*')[0]);
          if (v.indexOf('=') >= 0) money += num(v.slice(v.lastIndexOf('=') + 1));
        } else {
          sum += num(v);
        }
      });
      s.sum = sum;
      s.money = money;
      return s;
    }
    s.filled = filled.length;
    return s;
  }

  // shortOpts - przy długiej liście (np. klasy 1A-9B) opcje bez wyborów
  // zwijają się do jednej linii: {opts, zero}.
  function shortOpts(opts) {
    var zero = opts.filter(function (o) { return !o.n; });
    if (opts.length > 8 && zero.length) return {opts: opts.filter(function (o) { return o.n; }), zero: zero};
    return {opts: opts, zero: []};
  }

  function pct(n, total) { return total ? Math.round(n * 100 / total) : 0; }

  function summaryCard(c, rows) {
    var s = fieldSummary(c, rows);
    if (!s) return null;
    var card = node('div', 'card');
    card.appendChild(node('div', 'lbl', s.label));
    if (s.groups) {
      if (s.notes) card.appendChild(node('div', 'seen', s.notes));
      s.groups.forEach(function (g) {
        if (g.title) card.appendChild(node('div', 'opt-grp', g.title));
        card.appendChild(optionList(g.opts, g.total));
      });
      return card;
    }
    if (s.sum !== undefined) {
      card.appendChild(node('div', 'big num', RZ.t('answers.sum') + ': ' + fmtNum(s.sum)));
      if (s.money) card.appendChild(node('div', 'seen', RZ.t('answers.money') + ': ' + fmtNum(s.money)));
    } else {
      card.appendChild(node('div', 'big num', String(s.filled)));
    }
    card.appendChild(node('div', 'seen', s.notes));
    return card;
  }

  // --- zestawienie jako tekst do wklejenia (WhatsApp) -------------------------
  // *pogrubienie*, _kursywa_; znaczniki muszą przylegać do tekstu, a gwiazdka
  // czy podkreślnik w etykiecie rozbiłyby formatowanie, więc wypadają.

  function wa(s) { return String(s || '').replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim(); }
  function bold(s) { s = wa(s); return s ? '*' + s + '*' : ''; }
  function ital(s) { s = wa(s); return s ? '_' + s + '_' : ''; }

  // short - bez długiego objaśnienia w nawiasie na końcu pytania („Nagroda
  // do loterii (Przyjmiemy każdą…)”; krótkie „(Kč)” zostaje) i bez kropki
  // na końcu zdania (skrót jak „itp.” ją zachowuje).
  function short(s) {
    s = wa(s);
    var t = s.replace(/:$/, '').replace(/\)\.$/, ')');
    var i = t.indexOf(' (');
    if (/\)$/.test(t) && i > 0 && t.length - i > 16) t = t.slice(0, i);
    t = t.replace(/([^\s.]{4,})\.$/, '$1');
    return t || s;
  }

  // viewNote - jakie filtry obejmuje zestawienie (szybki filtr, gałąź, szukanie).
  function viewNote() {
    var parts = [];
    var q = el.quick.querySelector('button.on');
    if (quick !== 'all' && q) parts.push(q.textContent);
    if (branch) parts.push(el.branch.options[el.branch.selectedIndex].textContent);
    if (el.search.value.trim()) parts.push('„' + el.search.value.trim() + '”');
    return parts.join(' · ');
  }

  function summaryText(rows) {
    var out = [];
    var d = new Date();
    out.push('📋 ' + bold(page.dataset.formName) + ' ' + ital(d.getDate() + '.' + (d.getMonth() + 1) + '.' + d.getFullYear()));
    var money = sumMoney(rows);
    out.push(RZ.tN('count.answer', rows.length).replace(/^(\d+)/, '*$1*') + (money ? ' · ' + RZ.t('answers.money') + ' *' + money + '*' : ''));
    var note = viewNote();
    if (note) out.push(ital(note));
    if (!rows.length) out.push('', RZ.t('answers.empty_view'));

    var lastSec = null, pendingHead = null;
    data.columns.forEach(function (c) {
      if (c.section !== lastSec) {
        lastSec = c.section;
        var label = sectionLabel(c.section);
        pendingHead = label ? '━━ ' + bold(label.toUpperCase()) + ' ━━' : null;
      }
      var s = fieldSummary(c, rows);
      if (!s) return;
      if (pendingHead) {
        out.push('', pendingHead);
        pendingHead = null;
      }
      out.push('');
      if (s.groups) {
        out.push('▸ ' + bold(short(s.label)) + (s.notes ? ' ' + ital(s.notes) : ''));
        s.groups.forEach(function (g) {
          if (g.title) out.push(ital(g.title));
          var so = shortOpts(g.opts);
          so.opts.forEach(function (o) {
            out.push('• ' + short(o.label) + ': ' + (o.n ? '*' + o.n + '*' : '0') + ' (' + pct(o.n, g.total) + '%)');
          });
          if (so.zero.length) out.push('• ' + ital(so.zero.map(function (o) { return o.label; }).join(', ') + ': 0'));
        });
        return;
      }
      if (s.sum !== undefined) {
        out.push('▸ ' + bold(short(s.label)) + ': ' + RZ.t('answers.sum') + ' *' + fmtNum(s.sum) + '*' +
          (s.money ? ', ' + RZ.t('answers.money') + ' *' + fmtNum(s.money) + '*' : ''));
        out.push(ital(s.notes));
        return;
      }
      out.push('▸ ' + bold(short(s.label)) + ': ' + ital(s.notes));
    });
    return out.join('\n');
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    // http bez TLS (serwer testowy w sieci) - stary sposób przez textarea
    return new Promise(function (resolve, reject) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { /* niżej */ }
      ta.remove();
      if (ok) resolve(); else reject(new Error('clipboard'));
    });
  }

  function copySummary() {
    copyText(summaryText(table.visibleRows()))
      .then(function () { RZ.toast(RZ.t('answers.copied')); })
      .catch(function () { RZ.toast(RZ.t('answers.copy_error')); });
  }

  function renderSummary(rows) {
    el.summary.innerHTML = '';
    if (!rows.length) {
      el.summary.appendChild(node('p', 'muted', RZ.t('answers.empty_view')));
      return;
    }
    var lastSec = null;
    var pendingHead = null;
    data.columns.forEach(function (c) {
      if (c.section !== lastSec) {
        lastSec = c.section;
        var label = sectionLabel(c.section);
        pendingHead = label ? node('h4', '', label) : null;
      }
      var card = summaryCard(c, rows);
      if (!card) return;
      if (pendingHead) {
        el.summary.appendChild(pendingHead);
        pendingHead = null;
      }
      el.summary.appendChild(card);
    });
  }

  function setView(v) {
    view = v;
    try { localStorage.setItem(viewKey, v); } catch (e) { /* ignorujemy */ }
    el.view.querySelectorAll('button').forEach(function (b) { b.classList.toggle('on', b.dataset.view === v); });
    el.table.hidden = v !== 'table';
    el.summary.hidden = v !== 'summary';
    el.copy.hidden = v !== 'summary';
    if (v === 'summary') {
      hideDetail();
      renderSummary(table.visibleRows());
    }
  }

  function onRender(rows) {
    updateSum(rows);
    if (view === 'summary') renderSummary(rows);
  }

  // csvViewURL - CSV z tym, co widać: wiersze po filtrach, kolumny pól
  // narysowane w tabeli (bez ukrytych i schowanych), ukryte pola jako "n/d".
  function csvViewURL() {
    var rowIDs = table.visibleRows().map(function (r) { return r.id; });
    var keys = table.shownColumns().filter(function (c) { return c.field; }).map(function (c) { return c.field.key; });
    return '/api/forms/' + formID + '/answers.csv?na=1' +
      '&ids=' + encodeURIComponent(rowIDs.join(',') || '0') +
      '&cols=' + encodeURIComponent(keys.join(',') || '-');
  }

  function ids() {
    return table.selected().map(function (r) { return r.id; });
  }

  function changeStatus(status) {
    if (!ids().length) return;
    RZ.postJSON(api + '/status', {ids: ids(), status: status})
      .then(function (resp) {
        data.rows = prep(resp.rows || []);
        table.setRows(data.rows);
        table.clearSelection();
        refreshDetail();
        RZ.toast(RZ.t('common.saved'));
      })
      .catch(function (e) { RZ.toast(RZ.t('common.save_error') + ': ' + e.message); });
  }

  function removeSelected() {
    var list = ids();
    if (!list.length) return;
    if (!confirm(RZ.t('answers.delete_confirm', list.length))) return;
    RZ.postJSON(api, {ids: list}, 'DELETE')
      .then(function (resp) {
        data.rows = prep(resp.rows || []);
        table.setRows(data.rows);
        table.clearSelection();
        refreshDetail();
        RZ.toast(RZ.t('common.saved'));
      })
      .catch(function (e) { RZ.toast(RZ.t('common.save_error') + ': ' + e.message); });
  }

  function sendMail() {
    if (!ids().length) return;
    var notifID = Number(el.notif.value);
    if (!notifID) { RZ.toast(RZ.t('res.mail_no_template')); return; }
    if (!confirm(RZ.t('res.mail_confirm').replace('%d', ids().length))) return;
    postMail(notifID);
  }

  function postMail(notifID) {
    RZ.postJSON(api + '/mail', {ids: ids(), notification_id: notifID})
      .then(mailSent)
      .catch(function (e) {
        if (e.body && e.body.failed) mailPartial(e.body);
        RZ.toast(RZ.t('compose.send_failed') + ': ' + e.message);
      });
  }

  function mailRows(resp) {
    data.rows = prep(resp.rows || []);
    table.setRows(data.rows);
  }

  function mailSent(resp) {
    mailRows(resp);
    table.clearSelection();
    refreshDetail();
    RZ.toast(resp.msg);
  }

  // część maili nie wyszła: zaznaczone zostają tylko te zgłoszenia
  function mailPartial(resp) {
    mailRows(resp);
    table.keepSelected(function (r) { return resp.failed.indexOf(r.id) >= 0; });
    refreshDetail();
  }

  // okna maila (n_compose.js): poprawka na raz i nowy mail katalogu
  var compose = {
    api: api + '/mail',
    kind: 'forms',
    formID: Number(formID),
    ids: ids,
    count: function () { return ids().length; },
    sent: mailSent,
    partial: function (err) { mailPartial(err.body); },
    added: function (id, name) {
      var o = document.createElement('option');
      o.value = String(id);
      o.textContent = name;
      el.notif.appendChild(o);
      el.notif.value = String(id);
    },
    sendSaved: function () { postMail(Number(el.notif.value)); }
  };

  function composeOnce() {
    if (!compose.count()) { RZ.toast(RZ.t('compose.no_recipients')); return; }
    var notifID = Number(el.notif.value);
    if (!notifID) { RZ.toast(RZ.t('compose.pick_first')); el.notif.focus(); return; }
    RZCompose.once(compose, notifID);
  }

  function wire() {
    el.search.addEventListener('input', function () { table.setSearch(el.search.value); });
    el.quick.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-quick]');
      if (!b) return;
      quick = b.dataset.quick;
      el.quick.querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x === b); });
      table.setRowFilter(rowFilter);
    });
    el.branch.addEventListener('change', function () {
      var v = el.branch.value;
      branch = null;
      if (v) {
        var kv = JSON.parse(v);
        branch = {key: kv[0], value: kv[1]};
      }
      table.setRowFilter(rowFilter);
    });
    el.view.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-view]');
      if (b) setView(b.dataset.view);
    });
    el.copy.addEventListener('click', copySummary);
    el.csvView.addEventListener('click', function (e) {
      e.preventDefault();
      location.href = csvViewURL();
    });
    document.getElementById('ans-payed').addEventListener('click', function () { changeStatus('payed'); });
    document.getElementById('ans-ordered').addEventListener('click', function () { changeStatus('ordered'); });
    document.getElementById('ans-mail').addEventListener('click', sendMail);
    document.getElementById('ans-mail-once').addEventListener('click', composeOnce);
    var newMail = document.getElementById('ans-mail-new');   // tylko zarządzający organizacją
    if (newMail) newMail.addEventListener('click', function () { RZCompose.create(compose); });
    document.getElementById('ans-delete').addEventListener('click', removeSelected);
    document.getElementById('ans-none').addEventListener('click', function () { table.clearSelection(); });
    if (el.pane) {
      el.pane.checked = paneOn;
      el.pane.addEventListener('change', function () {
        paneOn = el.pane.checked;
        try { localStorage.setItem(paneKey, paneOn ? '1' : '0'); } catch (e) { /* ignorujemy */ }
        if (!paneOn) hideDetail();
        else refreshDetail();
      });
    }
    table.chooser(el.cols);
  }

  RZ.loadLocale(document.documentElement.lang || 'pl')
    .then(function () { return fetch(api).then(function (r) { return r.json(); }); })
    .then(function (d) {
      data.rows = prep(d.rows || []);
      data.columns = d.columns || [];
      data.sections = d.sections || [];
      data.columns.forEach(function (c) { colByKey[c.key] = c; });
      data.moneyField = d.money_field || '';
      (d.notifications || []).forEach(function (n) {
        var o = document.createElement('option');
        o.value = n.id;
        o.textContent = n.name;
        el.notif.appendChild(o);
      });
      var cols = columns();
      table = NTable.create(el.table, {
        columns: cols,
        rows: data.rows,
        storageKey: 'rezerwo.answers.' + formID,
        rowFilter: rowFilter,
        autoHide: autoHide,
        onSelect: updateBar,
        onRowClick: showDetail,
        onRender: onRender
      });
      buildBranches();
      wire();
      setView(view);
      // powrót z poprawki zgłoszenia: #a<id> otwiera je w panelu szczegółów
      var m = /^#a(\d+)$/.exec(location.hash);
      if (m) {
        data.rows.forEach(function (r) { if (r.id === Number(m[1])) showDetail(r); });
        history.replaceState(null, '', location.pathname + location.search);
      }
    })
    .catch(function (e) { el.table.textContent = RZ.t('common.save_error') + ': ' + e.message; });
})();
