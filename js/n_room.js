// n_room.js - plan sali dla gościa (SVG).
// Wybór miejsc, licznik kwoty, przełączanie sal, powiększanie i wysyłka
// zamówienia do istniejącego /order (te same pola co stara strona).

(function () {
  'use strict';

  var page = document.getElementById('guest');
  if (!page) return;

  var eventID = page.dataset.eventId;
  var currency = page.dataset.currency || '';
  var defaultPrice = Number(page.dataset.price || 0);
  var hideCosts = page.dataset.hidecosts === 'true';
  // wszystkie miejsca zajęte: zamiast "wybierz miejsca" piszemy, że brak wolnych
  var emptyText = page.dataset.soldout ? 'guest.sold_out' : 'guest.nothing_selected';

  var selected = []; // {number, room, price, el}
  // limit miejsc w jednym zamówieniu (seat_limits.go); 0 = bez limitu
  var maxSeats = Number(page.dataset.maxseats || 0);

  function money(n) {
    return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + (currency ? ' ' + currency : '');
  }

  function seatLabel(g) {
    // nazwa stołu (albo jego numer) - ta sama co w opisie miejsca na planie
    var table = g.dataset.tableName;
    if (table) return RZ.t('guest.seat', [table, g.dataset.number]);
    return g.dataset.number;
  }

  function total() {
    return selected.reduce(function (sum, s) { return sum + s.price; }, 0);
  }

  function render() {
    var list = document.getElementById('basket-list');
    var barSum = document.getElementById('bar-sum');
    list.innerHTML = '';

    if (!selected.length) {
      var p = document.createElement('p');
      p.className = 'empty';
      p.textContent = RZ.t(emptyText);
      list.appendChild(p);
      barSum.textContent = RZ.t(emptyText);
      return;
    }

    selected.forEach(function (s) {
      var row = document.createElement('div');
      row.className = 'seat';
      var name = document.createElement('span');
      name.textContent = seatLabel(s.el);
      row.appendChild(name);
      if (!hideCosts) {
        var price = document.createElement('span');
        price.className = 'num';
        price.textContent = money(s.price);
        row.appendChild(price);
      }
      list.appendChild(row);
    });

    if (!hideCosts) {
      var sum = document.createElement('div');
      sum.className = 'seat sum';
      sum.innerHTML = '<span></span><span class="num"></span>';
      sum.children[0].textContent = RZ.t('guest.total');
      sum.children[1].textContent = money(total());
      list.appendChild(sum);
    }

    barSum.textContent = selected.length + (hideCosts ? '' : ' · ' + money(total()));
  }

  function toggleChair(g) {
    if (g.dataset.status !== 'free') return;
    var rect = g.querySelector('rect');
    var idx = selected.findIndex(function (s) { return s.el === g; });

    if (idx >= 0) {
      selected.splice(idx, 1);
      rect.setAttribute('class', 'chair-free');
    } else {
      if (maxSeats && selected.length >= maxSeats) {
        RZ.toast(RZ.t('guest.max_seats', [RZ.tN('count.seat', maxSeats)]));
        return;
      }
      var price = Number(g.dataset.price) || defaultPrice;
      selected.push({el: g, number: g.dataset.number, room: g.dataset.room, price: price});
      rect.setAttribute('class', 'chair-selected');
    }
    render();
  }

  // --- cały stół jednym kliknięciem -----------------------------------------
  // Klik w stół: gdy przy nim jest wolne, jeszcze nie wybrane krzesło, gość
  // wybiera wszystkie wolne krzesła stołu (do limitu zamówienia); gdy
  // wszystkie wolne są już wybrane, klik je odznacza. Krzesło należy do stołu
  // tak jak w opisie miejsca ("stół 7, miejsce 5"): data-table z tableOfChair.

  function tableChairs(t) {
    if (!t.dataset.table || t.dataset.table === '0') return [];
    return Array.prototype.slice.call(page.querySelectorAll(
      'g.chair[data-room="' + t.dataset.room + '"][data-table="' + t.dataset.table + '"]'));
  }

  function isSelected(g) {
    return selected.some(function (s) { return s.el === g; });
  }

  function toggleTable(t) {
    var free = tableChairs(t).filter(function (g) { return g.dataset.status === 'free'; });
    if (!free.length) return;
    var todo = free.filter(function (g) { return !isSelected(g); });

    if (!todo.length) {
      selected = selected.filter(function (s) {
        if (free.indexOf(s.el) < 0) return true;
        s.el.querySelector('rect').setAttribute('class', 'chair-free');
        return false;
      });
      render();
      return;
    }

    var room = maxSeats ? Math.max(maxSeats - selected.length, 0) : todo.length;
    if (room < todo.length) {
      RZ.toast(RZ.t('guest.max_seats', [RZ.tN('count.seat', maxSeats)]));
    }
    todo.slice(0, room).forEach(function (g) {
      var price = Number(g.dataset.price) || defaultPrice;
      selected.push({el: g, number: g.dataset.number, room: g.dataset.room, price: price});
      g.querySelector('rect').setAttribute('class', 'chair-selected');
    });
    render();
  }

  // stół klikalny tylko, gdy ma wolne krzesła (kursor, podświetlenie)
  function markTables() {
    page.querySelectorAll('g.table').forEach(function (t) {
      var pick = tableChairs(t).some(function (g) { return g.dataset.status === 'free'; });
      t.classList.toggle('table-pick', pick);
    });
  }

  page.addEventListener('click', function (e) {
    var chair = e.target.closest('g.chair');
    if (chair) { toggleChair(chair); return; }

    var table = e.target.closest('g.table');
    if (table) { toggleTable(table); return; }

    var tab = e.target.closest('#roomtabs button[data-room]');
    if (tab) {
      document.querySelectorAll('#roomtabs button').forEach(function (b) { b.classList.toggle('on', b === tab); });
      document.querySelectorAll('.plan.room').forEach(function (p) {
        p.hidden = p.dataset.room !== tab.dataset.room;
      });
      return;
    }

    var zoom = e.target.closest('[data-zoom]');
    if (zoom) {
      var ctl = zoom.closest('.plan').planView;
      if (!ctl) return;
      if (zoom.dataset.zoom === 'in') ctl.zoomBy(1.4);
      else if (zoom.dataset.zoom === 'out') ctl.zoomBy(1 / 1.4);
      else ctl.reset();
    }
  });

  // --- powiększanie i przesuwanie planu --------------------------------------
  // Powiększenie zmienia viewBox SVG, ramka planu zostaje tej samej wielkości.
  // Po powiększeniu plan przesuwa się palcem albo myszą we wszystkich
  // kierunkach, dwa palce przybliżają (także bez powiększenia przyciskiem),
  // Ctrl + kółko (i gest na touchpadzie) też. Przesunięcie nie wybiera krzesła.

  var MAX_SCALE = 6;
  var DRAG_PX = 6; // od tylu pikseli ruch to przesuwanie, a nie kliknięcie

  function planView(plan) {
    var svg = plan.querySelector('svg');
    if (!svg || !svg.viewBox || !svg.viewBox.baseVal) return null;
    var W = svg.viewBox.baseVal.width, H = svg.viewBox.baseVal.height;
    var s = 1, x = 0, y = 0;

    function apply() {
      var w = W / s, h = H / s;
      x = Math.min(Math.max(x, 0), W - w);
      y = Math.min(Math.max(y, 0), H - h);
      svg.setAttribute('viewBox', x + ' ' + y + ' ' + w + ' ' + h);
      plan.classList.toggle('zoomed', s > 1.001);
    }

    // punkt sali pod punktem ekranu
    function roomPoint(cx, cy) {
      var r = svg.getBoundingClientRect();
      return {x: x + (cx - r.left) / r.width * (W / s), y: y + (cy - r.top) / r.height * (H / s)};
    }

    // nowa skala, punkt sali p zostaje pod punktem ekranu (cx, cy)
    function zoomTo(ns, p, cx, cy) {
      s = Math.min(Math.max(ns, 1), MAX_SCALE);
      var r = svg.getBoundingClientRect();
      x = p.x - (cx - r.left) / r.width * (W / s);
      y = p.y - (cy - r.top) / r.height * (H / s);
      apply();
    }

    function zoomBy(f) {
      var r = svg.getBoundingClientRect();
      var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      zoomTo(s * f, roomPoint(cx, cy), cx, cy);
    }

    var pointers = {};
    var gesture = null; // {type: 'pan'|'pinch', ...}
    var dragged = false;

    function list() { return Object.keys(pointers).map(function (k) { return pointers[k]; }); }

    function startGesture() {
      var pts = list();
      if (pts.length >= 2) {
        var a = pts[0], b = pts[1];
        var mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        gesture = {type: 'pinch', dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, s: s, p: roomPoint(mx, my)};
      } else if (pts.length === 1) {
        gesture = {type: 'pan', cx: pts[0].x, cy: pts[0].y, x: x, y: y, moving: false};
      } else {
        gesture = null;
      }
    }

    svg.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      pointers[e.pointerId] = {x: e.clientX, y: e.clientY};
      dragged = false;
      startGesture();
    });

    svg.addEventListener('pointermove', function (e) {
      if (!pointers[e.pointerId] || !gesture) return;
      pointers[e.pointerId] = {x: e.clientX, y: e.clientY};

      if (gesture.type === 'pinch') {
        var pts = list();
        if (pts.length < 2) return;
        var a = pts[0], b = pts[1];
        var d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
        dragged = true;
        zoomTo(gesture.s * d / gesture.dist, gesture.p, (a.x + b.x) / 2, (a.y + b.y) / 2);
        e.preventDefault();
        return;
      }

      // przesuwanie tylko po powiększeniu - inaczej strona przewija się normalnie
      if (s <= 1.001) return;
      var dx = e.clientX - gesture.cx, dy = e.clientY - gesture.cy;
      if (!gesture.moving) {
        if (Math.hypot(dx, dy) < DRAG_PX) return;
        gesture.moving = true;
        dragged = true;
        plan.classList.add('panning');
        try { svg.setPointerCapture(e.pointerId); } catch (err) { /* nic */ }
      }
      var r = svg.getBoundingClientRect();
      x = gesture.x - dx / r.width * (W / s);
      y = gesture.y - dy / r.height * (H / s);
      apply();
      e.preventDefault();
    });

    function up(e) {
      if (!pointers[e.pointerId]) return;
      delete pointers[e.pointerId];
      plan.classList.remove('panning');
      startGesture(); // po puszczeniu jednego palca z dwóch dalej przesuwamy
    }
    svg.addEventListener('pointerup', up);
    svg.addEventListener('pointercancel', up);
    // Na dotyku palec jest najpierw przypięty do krzesła/stołu pod nim; gdy
    // przepinamy go na cały SVG, krzesło dostaje lostpointercapture, które
    // bąbelkuje tutaj - to nie jest koniec gestu, więc liczy się tylko SVG.
    svg.addEventListener('lostpointercapture', function (e) {
      if (e.target === svg) up(e);
    });

    // kliknięcie kończące przesuwanie nie może wybrać krzesła
    svg.addEventListener('click', function (e) {
      if (dragged) {
        dragged = false;
        e.stopPropagation();
        e.preventDefault();
      }
    }, true);

    svg.addEventListener('wheel', function (e) {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      zoomTo(s * Math.exp(-e.deltaY * 0.01), roomPoint(e.clientX, e.clientY), e.clientX, e.clientY);
    }, {passive: false});

    apply();
    return {zoomBy: zoomBy, reset: function () { s = 1; x = 0; y = 0; apply(); }};
  }

  document.querySelectorAll('.plan.room').forEach(function (plan) {
    plan.planView = planView(plan);
  });

  var noSits = document.getElementById('nosits');
  if (noSits) {
    document.getElementById('nosits-ok').addEventListener('click', function () { noSits.hidden = true; });
    noSits.addEventListener('click', function (e) { if (e.target === noSits) noSits.hidden = true; });
  }

  function order() {
    if (!selected.length) {
      // pokazujemy tekst organizatora ("Nie wybrano miejsc"), jak stara strona
      if (noSits) noSits.hidden = false;
      else RZ.toast(RZ.t('guest.nothing_selected'));
      return;
    }
    var f = document.createElement('form');
    f.method = 'POST';
    f.action = '/order';

    var fields = {
      'event-id': eventID,
      'sits': selected.map(function (s) { return s.number; }).join(','),
      'rooms': selected.map(function (s) { return s.room; }).join(','),
      'prices': selected.map(function (s) { return s.price; }).join(','),
      'total-price': total(),
      'default-currency': currency
    };
    Object.keys(fields).forEach(function (k) {
      var i = document.createElement('input');
      i.type = 'hidden';
      i.name = k;
      i.value = fields[k];
      f.appendChild(i);
    });
    document.body.appendChild(f);
    f.submit();
  }

  document.getElementById('order').addEventListener('click', order);
  document.getElementById('order-mobile').addEventListener('click', order);
  document.getElementById('clear').addEventListener('click', function () {
    selected.forEach(function (s) { s.el.querySelector('rect').setAttribute('class', 'chair-free'); });
    selected = [];
    render();
  });

  // --- stan miejsc na żywo (live.go) -----------------------------------------
  // Co 15 s pytamy o stan miejsc: zajęte w międzyczasie przestają być
  // klikalne (i znikają z wyboru gościa, z komunikatem), zwolnione wracają,
  // liczniki wolnych miejsc się przewijają. O miejscu i tak decyduje /order.

  var chairs = {};
  document.querySelectorAll('g.chair').forEach(function (g) {
    chairs[g.dataset.room + ':' + g.dataset.number] = g;
  });

  function setSoldOut(on) {
    emptyText = on ? 'guest.sold_out' : 'guest.nothing_selected';
    ['order', 'order-mobile', 'clear'].forEach(function (id) {
      var b = document.getElementById(id);
      if (b) b.hidden = on;
    });
  }

  function applyLive(d) {
    var gone = [];
    var changed = false;
    var free = 0, all = 0;
    (d.rooms || []).forEach(function (room) {
      free += room.free;
      all += room.total;
      room.seats.forEach(function (s) {
        var g = chairs[room.id + ':' + s.n];
        if (!g) return;
        var title = g.querySelector('title');
        if (title && title.textContent !== s.t) title.textContent = s.t;
        var state = s.st || '';
        if (g.dataset.status === s.s && (g.dataset.state || '') === state) return;

        var idx = selected.findIndex(function (x) { return x.el === g; });
        if (idx >= 0 && s.s !== 'free') {
          selected.splice(idx, 1);
          gone.push(seatLabel(g));
          changed = true;
        }
        g.dataset.status = s.s;
        g.dataset.state = state;
        g.setAttribute('class', 'chair' + (state ? ' st-' + state : ''));
        var keep = idx >= 0 && s.s === 'free'; // nadal wybrane przez gościa
        if (!keep) g.querySelector('rect').setAttribute('class', 'chair-' + s.s);
        RZ.hit(g);
      });
      document.querySelectorAll('[data-room="' + room.id + '"] [data-free]').forEach(function (el) {
        RZ.setText(el, String(room.free));
      });
      document.querySelectorAll('[data-room="' + room.id + '"] [data-active]').forEach(function (el) {
        RZ.setText(el, String(room.total - (room.off || 0)));
      });
      document.querySelectorAll('[data-room="' + room.id + '"] [data-off]').forEach(function (el) {
        el.hidden = !room.off;
        if (room.off) RZ.setText(el, ' (' + RZ.tN('guest.now_unavailable', room.off) + ')');
      });
    });

    var soldOut = all > 0 && free === 0;
    if (soldOut !== (emptyText === 'guest.sold_out')) {
      setSoldOut(soldOut);
      changed = true;
    }
    if (changed) render();
    markTables();
    if (gone.length) {
      RZ.toast(RZ.t(gone.length === 1 ? 'guest.seat_gone' : 'guest.seats_gone', [gone.join('; ')]));
    }
  }

  RZ.ready.then(function () {
    render();
    markTables();
    if (page.dataset.live) RZ.live(page.dataset.live, 15000, applyLive);
  });
})();
