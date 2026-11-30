// n_order.js - krok zamówienia: odliczanie blokady miejsc i anulowanie.
// Miejsca są już zapisane ze statusem "marked"; ticker.go kasuje je po czasie,
// więc gość widzi, ile czasu zostało.

(function () {
  'use strict';

  var page = document.getElementById('order-step');
  if (!page) return;

  var minutes = Number(page.dataset.minutes || 5);
  var deadline = Date.now() + minutes * 60 * 1000;
  var out = document.getElementById('countdown');
  var timer;

  function tick() {
    var left = deadline - Date.now();
    if (left <= 0) {
      clearInterval(timer);
      out.textContent = RZ.t('order.expired');
      return;
    }
    var m = Math.floor(left / 60000);
    var s = Math.floor((left % 60000) / 1000);
    out.textContent = m + ':' + (s < 10 ? '0' : '') + s;
  }

  RZ.ready.then(function () {
    tick();
    timer = setInterval(tick, 1000);
  });

  // Podsumowanie kosztów: miejsca + po jednym wierszu na każdą wpisaną
  // dopłatę. Gość widzi pełny rachunek w trakcie wypełniania formularza,
  // a "Razem" na górze zawsze z walutą.
  var summary = document.getElementById('summary');
  if (summary) {
    var seatsTotal = Number(summary.dataset.seatsTotal || 0);
    var currency = summary.dataset.currency || '';
    var totalOut = document.getElementById('order-total');
    var totalField = document.querySelector('input[name="total-price"]');

    function money(n) {
      var s = String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
      return currency ? s + ' ' + currency : s;
    }

    // ceny miejsc od najdroższej - bilety VIP zdejmują najdroższe (pickVipSeats)
    var seatPrices = (document.querySelector('input[name="prices"]').value || '').split(',')
      .map(Number).filter(function (n) { return !isNaN(n); }).sort(function (a, b) { return b - a; });

    function recount() {
      var extra = 0;
      summary.querySelectorAll('.vip-line').forEach(function (line) {
        var input = document.getElementById(line.dataset.input);
        var n = Math.min(Math.max(Math.floor(Number(input && input.value) || 0), 0), seatPrices.length);
        line.hidden = n <= 0;
        if (n <= 0) return;
        var free = seatPrices.slice(0, n).reduce(function (a, b) { return a + b; }, 0);
        extra -= free;
        line.querySelector('.qty').textContent = RZ.t('order.qty', n);
        line.querySelectorAll('.num')[1].textContent = '−' + money(free);
      });
      summary.querySelectorAll('.addon-line').forEach(function (line) {
        var input = document.getElementById(line.dataset.input);
        var amount = input ? (Number(input.value) || 0) : 0;
        var price = Number(line.dataset.price) || 0;
        if (amount <= 0) {
          line.hidden = true;
          return;
        }
        line.hidden = false;
        var sum = amount * price;
        extra += sum;
        line.querySelector('.qty').textContent = RZ.t('order.qty', amount);
        line.querySelectorAll('.num')[1].textContent = money(sum);
      });

      var sum = seatsTotal + extra;
      if (totalOut) totalOut.textContent = money(sum);
      if (totalField) totalField.value = sum;
    }

    document.getElementById('order-form').addEventListener('input', recount);
    recount();
  }

  // Pola dokładane przez gościa ("+", np. nazwiska rodzin): wiersze powstają
  // z wzoru <template class="multi-proto">, najwyżej tyle, ile miejsc. Na
  // start jeden wiersz bez "✕" albo (data-empty) żaden - wtedy tylko przycisk.
  // Nazwy pól zawsze idą po kolei (addon-<pole>-1, -2, ...), także po
  // usunięciu wiersza ze środka.
  var multiBoxes = Array.prototype.slice.call(document.querySelectorAll('.addon-multi'));
  multiBoxes.forEach(function (box) {
    var rows = box.querySelector('.multi-rows');
    var add = box.querySelector('.multi-add');
    var proto = box.querySelector('template.multi-proto').content.firstElementChild;
    var max = Number(box.dataset.max) || 1;
    var base = box.dataset.base;
    var empty = box.hasAttribute('data-empty');

    function renumber() {
      var all = rows.querySelectorAll('.multi-row');
      all.forEach(function (row, i) {
        row.querySelector('input, select').name = base + '-' + (i + 1);
      });
      add.hidden = all.length >= max;
      // tylko przycisk na start: nazwa pola dopiero nad pierwszym wpisem
      if (empty) box.querySelector('#' + box.dataset.input + '-l').classList.toggle('vh', all.length === 0);
    }

    function addRow(removable) {
      var row = proto.cloneNode(true);
      var el = row.querySelector('input, select');
      el.setAttribute('aria-labelledby', box.dataset.input + '-l');
      if (removable) {
        var del = document.createElement('button');
        del.type = 'button';
        del.className = 'btn quiet sm multi-del';
        del.textContent = '✕';
        del.title = add.dataset.remove;
        del.setAttribute('aria-label', add.dataset.remove);
        del.addEventListener('click', function () {
          row.remove();
          renumber();
          add.focus();
        });
        row.appendChild(del);
      }
      rows.appendChild(row);
      renumber();
      return el;
    }

    add.addEventListener('click', function () {
      if (rows.querySelectorAll('.multi-row').length >= max) return;
      if (empty) showError(add, '');
      addRow(true).focus();
    });

    if (!empty) {
      // pierwszy wiersz stały; obowiązkowy jest tylko on
      var first = addRow(false);
      first.id = box.dataset.input;
      first.required = box.hasAttribute('data-required');
    }
    renumber();
  });

  // Bilety VIP: przy liczbie większej od zera pokazuje się obowiązkowe pole
  // z nazwą firmy (vip.go); przy zerze znika i nie jest sprawdzane.
  document.querySelectorAll('input[data-vip]').forEach(function (input) {
    var box = input.closest('.addon-vip').querySelector('.vip-company');
    var company = box.querySelector('input');
    function sync() {
      var on = (Number(input.value) || 0) > 0;
      box.hidden = !on;
      company.required = on;
      if (!on) showError(company, '');
    }
    input.addEventListener('input', sync);
    sync();
  });

  // pole "+" obowiązkowe, a na start puste: choć jeden wypełniony wpis
  function multiMissing(box) {
    if (!box.hasAttribute('data-required') || !box.hasAttribute('data-empty')) return false;
    return !Array.prototype.some.call(box.querySelectorAll('.multi-row input, .multi-row select'),
      function (el) { return el.value.trim() !== ''; });
  }

  // walidacja z komunikatami w języku imprezy (form ma novalidate, bo natywne
  // dymki przeglądarki byłyby w jej języku, np. czeskim na polskiej imprezie)
  var form = document.getElementById('order-form');
  // radia i checkboxy sprawdzamy całą grupą (groups), nie pojedynczo
  var fields = Array.prototype.slice.call(form.querySelectorAll('input:not([hidden]):not([type="radio"]):not([type="checkbox"]), select, textarea'));
  var groups = Array.prototype.slice.call(form.querySelectorAll('.ff-group[data-required]'));

  // obowiązkowa grupa opcji: choć jedna zaznaczona
  function groupError(box) {
    if (box.querySelector('input:checked')) return '';
    return box.dataset.reqMsg || RZ.t('gform.err.choose');
  }

  function showError(el, text) {
    var box = el.closest('.ff');
    var err = box.querySelector('.ff-err');
    if (!err) {
      err = document.createElement('small');
      err.className = 'ff-err';
      err.setAttribute('role', 'alert');
      box.appendChild(err);
    }
    box.classList.toggle('bad', !!text);
    err.textContent = text;
    err.hidden = !text;
    if (text) el.setAttribute('aria-invalid', 'true');
    else el.removeAttribute('aria-invalid');
  }

  // błąd pola; puste obowiązkowe pole z własnym komunikatem (data-req-msg:
  // required_msg albo "od N miejsc", orderform.go) mówi go zamiast ogólnego
  function errorOf(el) {
    var text = RZ.inputError(el);
    var box = el.closest('[data-req-msg]');
    return text && box && el.value.trim() === '' ? box.dataset.reqMsg : text;
  }

  form.addEventListener('focusout', function (e) {
    var el = e.target;
    if (fields.indexOf(el) < 0) return;
    if (el.value !== '' || el.closest('.ff').classList.contains('bad')) showError(el, errorOf(el));
  });

  form.addEventListener('input', function (e) {
    var el = e.target;
    if (fields.indexOf(el) >= 0 && el.closest('.ff').classList.contains('bad')) showError(el, errorOf(el));
  });

  form.addEventListener('change', function (e) {
    var box = e.target.closest('.ff-group[data-required]');
    if (box && box.classList.contains('bad')) showError(box.querySelector('input'), groupError(box));
  });

  form.addEventListener('submit', function (e) {
    var first = null;
    fields.forEach(function (el) {
      if (el.closest('[hidden]')) return; // np. firma przy zerze biletów VIP
      var text = errorOf(el);
      showError(el, text);
      if (text && !first) first = el;
    });
    groups.forEach(function (box) {
      var el = box.querySelector('input');
      var text = groupError(box);
      showError(el, text);
      if (text && !first) first = el;
    });
    multiBoxes.forEach(function (box) {
      if (!box.hasAttribute('data-empty')) return; // tu pilnuje required pierwszego wiersza
      var add = box.querySelector('.multi-add');
      var text = multiMissing(box) ? (box.dataset.reqMsg || RZ.t('gform.err.required')) : '';
      showError(add, text);
      if (text && !first) first = add;
    });
    if (first) {
      e.preventDefault();
      first.focus();
    } else if (form.dataset.sent) {
      e.preventDefault(); // drugie kliknięcie: miejsca są już zamawiane
    } else {
      form.dataset.sent = '1';
      // daty zawsze jako dd.mm.rrrr, niezależnie od tego, jak gość wpisał
      form.querySelectorAll('input[data-date]').forEach(function (el) {
        var dt = RZ.parseDate(el.value);
        if (dt) el.value = RZ.fmtDate(dt);
      });
    }
  });

  RZ.noNativeTips(form);

  document.getElementById('cancel-order').addEventListener('click', function () {
    var data = {
      rooms: document.getElementById('rooms').value,
      sits: document.getElementById('sits').value,
      lock: document.getElementById('lock').value,
      'event-id': Number(page.dataset.eventId)
    };
    fetch('/api/ordercancel', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(data)
    }).finally(function () {
      location.href = '/res/' + page.dataset.userUrl + '?event-id=' + page.dataset.eventId;
    });
  });
})();
