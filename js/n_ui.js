// n_ui.js - drobne narzędzia nowego panelu: teksty, powiadomienia, harmonijka.
// Bez jQuery i bez Bootstrapa.

(function (global) {
  'use strict';

  var dict = {};

  // t("klucz") - tekst interfejsu z katalogu wczytanego z /locales/{lang}.json.
  function t(key, args) {
    var s = dict[key];
    if (s === undefined) return key;
    if (args === undefined) return s;
    if (!Array.isArray(args)) args = [args];
    var i = 0;
    return s.replace(/%[ds]/g, function () { return args[i++]; });
  }

  // Końcówka liczby mnogiej wg CLDR - ta sama co pluralForm() w i18n.go.
  // Bez niej JS musiałby zgadywać ".many", a takiego klucza nie ma w językach
  // niesłowiańskich (po angielsku jest tylko one/other) i źle się liczy
  // po polsku czy czesku dla 1 i 2-4 ("1 miejsc" zamiast "1 miejsce").
  function pluralForm(lang, n) {
    n = Math.abs(n);
    switch (lang) {
      case 'pl':
        // few dla końcówek 2-4, ale nie dla 12-14 (2 miejsca, 22 miejsca,
        // 12 miejsc); reszta many.
        if (n === 1) return 'one';
        if (n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14)) return 'few';
        return 'many';
      case 'cs': case 'sk':
        // few tylko dla 2, 3, 4.
        if (n === 1) return 'one';
        if (n >= 2 && n <= 4) return 'few';
        return 'many';
      default:
        return n === 1 ? 'one' : 'other';
    }
  }

  // tN("count.seat", 3) - tekst z liczbą w poprawnej formie.
  function tN(key, n) {
    return t(key + '.' + pluralForm(document.documentElement.lang || '', n), n);
  }

  function loadLocale(lang) {
    return fetch('/locales/' + lang + '.json')
      .then(function (r) { return r.ok ? r.json() : {}; })
      .then(function (d) { dict = d; return d; })
      .catch(function () { return {}; });
  }

  // toast("Zapisano") albo toast("Oznaczono 3", {label: "Cofnij", action: fn})
  var toastEl = null, toastTimer = null;
  // linkQR odświeża sekcję "Kod QR" (szablon linkqr) po zmianie adresu strony
  function linkQR(fullURL) {
    var img = document.getElementById('lp-qr');
    if (!img || img.dataset.url === fullURL) return;
    img.dataset.url = fullURL;
    document.getElementById('lp-qr-url').textContent = fullURL;
    img.src = img.dataset.src + '?v=' + Date.now();
  }

  function toast(text, undo) {
    if (toastEl) toastEl.remove();
    toastEl = document.createElement('div');
    toastEl.className = 'toast';
    var span = document.createElement('span');
    span.textContent = text;
    toastEl.appendChild(span);
    if (undo && undo.action) {
      var b = document.createElement('button');
      b.textContent = undo.label || 'Cofnij';
      b.addEventListener('click', function () { undo.action(); hideToast(); });
      toastEl.appendChild(b);
    }
    document.body.appendChild(toastEl);
    clearTimeout(toastTimer);
    // dłuższy tekst dłużej na ekranie (ok. 60 ms na znak)
    toastTimer = setTimeout(hideToast, undo ? 8000 : Math.max(3000, String(text).length * 60));
  }

  function hideToast() {
    if (toastEl) { toastEl.remove(); toastEl = null; }
  }

  // postJSON zwraca obiekt odpowiedzi; rzuca błąd z komunikatem serwera.
  function postJSON(url, data, method) {
    return fetch(url, {
      method: method || 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(data)
    }).then(function (r) {
      return r.text().then(function (txt) {
        var body = {};
        try { body = txt ? JSON.parse(txt) : {}; } catch (e) { body = {msg: txt}; }
        if (!r.ok) {
          var err = new Error(body.msg || ('HTTP ' + r.status));
          err.body = body;
          err.field = body.field; // pole, którego dotyczy błąd (np. formularz gościa)
          throw err;
        }
        return body;
      });
    });
  }

  // Szkic formularza: to, co admin wpisał, ale jeszcze nie zapisał.
  // Trzymamy go w przeglądarce, żeby dało się wyjść do innego ekranu
  // (np. do designera sali) i wrócić do tych samych wartości. Do bazy
  // trafia dopiero po kliknięciu "Zapisz".
  function draft(key) {
    function all() {
      try { return JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch (e) { return {}; }
    }
    function write(obj) {
      try {
        if (Object.keys(obj).length === 0) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify(obj));
      } catch (e) { /* prywatne okno - trudno, szkicu nie będzie */ }
    }
    return {
      all: all,
      get: function (section) { return all()[section]; },
      save: function (section, values) { var o = all(); o[section] = values; write(o); },
      clear: function (section) { var o = all(); delete o[section]; write(o); },
      clearAll: function () { write({}); },
      sections: function () { return Object.keys(all()); }
    };
  }

  // editorDOM porządkuje kopię treści edytora Quill 2 przed zapisem: listy
  // Quill trzyma jako <ol><li data-list="bullet">, a maile i strony gości
  // potrzebują zwykłych <ul>/<ol> (takich, jakie dawał Quill 1). Wcięcia
  // zostają jako klasy ql-indent-N. Zmienia węzeł el w miejscu.
  function editorDOM(el) {
    el.querySelectorAll('.ql-ui').forEach(function (n) { n.remove(); });
    el.querySelectorAll('ol').forEach(function (ol) {
      var items = Array.prototype.slice.call(ol.children);
      if (!items.some(function (li) { return li.hasAttribute('data-list'); })) return;
      var frag = document.createDocumentFragment();
      var cur = null, curTag = '';
      items.forEach(function (li) {
        var tag = li.getAttribute('data-list') === 'ordered' ? 'ol' : 'ul';
        if (tag !== curTag) {
          cur = document.createElement(tag);
          frag.appendChild(cur);
          curTag = tag;
        }
        li.removeAttribute('data-list');
        cur.appendChild(li);
      });
      ol.replaceWith(frag);
    });
    return el;
  }

  // Quill 2 przy wczytywaniu HTML zamienia &nbsp; na zwykłe spacje, przez co
  // wcięcia i "sklejone" daty w zapisanych treściach by się rozjechały.
  // Ten matcher (po wbudowanym) przywraca twarde spacje tam, gdzie były.
  function nbspMatcher(node, delta) {
    var data = node.data || '';
    if (data.indexOf('\u00a0') < 0 || delta.ops.length !== 1 || typeof delta.ops[0].insert !== 'string') return delta;
    var text = delta.ops[0].insert, out = '', j = 0;
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (ch !== ' ') {
        var k = data.indexOf(ch, j);
        if (k >= 0) j = k + 1;
        out += ch;
        continue;
      }
      while (j < data.length && !/\s/.test(data[j])) j++;
      if (data[j] === '\u00a0') {
        out += '\u00a0';
        j++;
      } else {
        out += ' ';
        while (j < data.length && /[^\S\u00a0]/.test(data[j])) j++;
      }
    }
    delta.ops[0].insert = out;
    return delta;
  }

  // quillModules - wspólna konfiguracja modułów edytora.
  function quillModules(toolbar) {
    return {toolbar: toolbar, clipboard: {matchers: [[Node.TEXT_NODE, nbspMatcher]]}};
  }

  // editorHTML - HTML do zapisu z edytora Quill (patrz editorDOM).
  function editorHTML(q) {
    return editorDOM(q.root.cloneNode(true)).innerHTML;
  }

  // applyValues wstawia zapamiętane wartości z powrotem w pola sekcji.
  // Edytory Quill dostają treść przez clipboard, żeby Quill wiedział o zmianie.
  // editorIn (opcjonalne) zamienia zapisany HTML na treść edytora (pastylki).
  function applyValues(sec, values, editors, editorIn) {
    if (!values) return;
    sec.querySelectorAll('[data-field]').forEach(function (el) {
      var v = values[el.dataset.field];
      if (v === undefined) return;
      if (el.type === 'checkbox') el.checked = !!v;
      else el.value = v;
    });
    sec.querySelectorAll('.ed[data-editor]').forEach(function (el) {
      var name = el.dataset.editor;
      var v = values[name];
      if (v === undefined) return;
      var q = editors && editors[name];
      if (editorIn) v = editorIn(name, v);
      if (q) q.clipboard.dangerouslyPasteHTML(v);
      else el.innerHTML = v;
    });
    syncThemePick(sec);
    syncSegPicks(sec);
    syncBannerPicks(sec);
    syncHeadPicks(sec);
    // własne edytory sekcji (np. sponsorzy) przerysowują się z pól
    sec.dispatchEvent(new CustomEvent('sec:values', {bubbles: true}));
  }

  // Wybór tematu strony gościa (szablon "themepick" w n_base.html): próbki
  // zapisują klucz w ukrytym polu sekcji, input oznacza sekcję jako zmienioną.
  // Ptaszek „znak organizacji” (.tp-logo) jest tylko przy tematach z logo
  // (data-logo) i po zmianie tematu zawsze się odznacza.
  function syncThemePick(root) {
    root.querySelectorAll('.theme-pick').forEach(function (box) {
      var inp = box.parentNode.querySelector('input[data-field="theme"]');
      var logo = false;
      box.querySelectorAll('.tp').forEach(function (b) {
        var on = b.dataset.v === inp.value;
        b.classList.toggle('on', on);
        b.setAttribute('aria-checked', on ? 'true' : 'false');
        if (on && b.dataset.logo) logo = true;
      });
      var lg = box.parentNode.querySelector('.tp-logo');
      if (lg) lg.hidden = !logo;
    });
  }

  document.addEventListener('click', function (e) {
    var b = e.target.closest('.theme-pick .tp');
    if (!b) return;
    var inp = b.closest('.f').querySelector('input[data-field="theme"]');
    if (inp.value === b.dataset.v) return;
    inp.value = b.dataset.v;
    var lg = b.closest('.f').querySelector('input[data-field="theme_logo"]');
    if (lg) lg.checked = false;
    syncThemePick(b.closest('.f'));
    inp.dispatchEvent(new Event('input', {bubbles: true}));
  });

  // Przełącznik .seg-pick z ukrytym polem sekcji w tym samym .f (np. odstępy
  // formularza, density.go): przycisk zapisuje swoje data-v w polu.
  function syncSegPicks(root) {
    root.querySelectorAll('.seg-pick').forEach(function (seg) {
      var inp = seg.closest('.f').querySelector('input[data-field]');
      seg.querySelectorAll('button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === inp.value); });
    });
  }

  document.addEventListener('click', function (e) {
    var b = e.target.closest('.seg-pick button');
    if (!b) return;
    var inp = b.closest('.f').querySelector('input[data-field]');
    if (inp.value === b.dataset.v) return;
    inp.value = b.dataset.v;
    syncSegPicks(b.closest('.f'));
    inp.dispatchEvent(new Event('input', {bubbles: true}));
  });

  // Wybór bannera (szablon "bannerpick" w n_base.html, banner.go). Ukryte
  // pole trzyma wartość do bazy: "plik.png" (auto = cała szerokość) albo
  // "plik.png;50%" albo "plik.png;full" (cała strona, tylko główny banner).
  // Zmiana wartości wysyła input, który oznacza sekcję jako zmienioną.
  var BANNER_WIDTHS = ['100', '75', '50', '33', 'full'];

  function parseBanner(v) {
    var parts = (v || '').split(';');
    var w = parts.length === 2 ? parts[1].trim().replace(/%$/, '') : '100';
    return {file: parts[0].trim(), w: BANNER_WIDTHS.indexOf(w) >= 0 ? w : '100'};
  }

  function bannerURL(box, file) {
    return box.dataset.base + file.split('/').map(encodeURIComponent).join('/');
  }

  function syncBannerPick(box) {
    var b = parseBanner(box.querySelector('input[data-field]').value);
    var img = box.querySelector('.bp-thumb img');
    var none = box.querySelector('.bp-none');
    var name = box.querySelector('.bp-name');
    box.classList.toggle('empty', !b.file);
    box.classList.remove('missing');
    name.textContent = b.file;
    if (b.file) {
      img.onerror = function () {
        box.classList.add('missing');
        img.hidden = true;
        none.hidden = false;
        none.textContent = t('banner.missing');
      };
      img.src = bannerURL(box, b.file);
      img.hidden = false;
      none.hidden = true;
    } else {
      img.removeAttribute('src');
      img.hidden = true;
      none.hidden = false;
      none.textContent = t('banner.none');
    }
    img.style.width = b.w === 'full' ? '100%' : b.w + '%';
    box.querySelectorAll('.bp-w button').forEach(function (btn) {
      var on = btn.dataset.w === b.w;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-checked', on ? 'true' : 'false');
      btn.disabled = !b.file;
    });
    box.querySelector('.bp-del').hidden = !b.file;
  }

  function syncBannerPicks(root) {
    root.querySelectorAll('.bpick').forEach(syncBannerPick);
  }

  function setBanner(box, file, w) {
    var inp = box.querySelector('input[data-field]');
    w = String(w);
    inp.value = !file ? '' : (w === '100' ? file : file + ';' + w + (w === 'full' ? '' : '%'));
    syncBannerPick(box);
    inp.dispatchEvent(new Event('input', {bubbles: true}));
  }

  // uploadMedia wgrywa obrazek do katalogu organizacji (banner.go,
  // /api/media/banners); obietnica daje {name, url}.
  function uploadMedia(file) {
    var fd = new FormData();
    fd.append('file', file);
    return fetch('/api/media/banners', {method: 'POST', body: fd})
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (body) {
          if (!r.ok) throw new Error(body.msg || ('HTTP ' + r.status));
          return body;
        });
      });
  }

  function uploadBanner(box, file) {
    var name = box.querySelector('.bp-name');
    var prev = name.textContent;
    name.textContent = t('banner.uploading');
    uploadMedia(file)
      .then(function (resp) {
        setBanner(box, resp.name, parseBanner(box.querySelector('input[data-field]').value).w);
      })
      .catch(function (err) {
        name.textContent = prev;
        toast(err.message);
      });
  }

  // okienko z miniaturkami wgranych obrazków
  var bpMenu = null;
  function closeBannerMenu() {
    if (bpMenu) bpMenu.remove();
    bpMenu = null;
    document.removeEventListener('mousedown', bpOutside, true);
    document.removeEventListener('keydown', bpEsc, true);
  }
  function bpOutside(e) { if (bpMenu && !bpMenu.contains(e.target)) closeBannerMenu(); }
  function bpEsc(e) { if (e.key === 'Escape') closeBannerMenu(); }

  // mediaMenu pokazuje pod anchor miniaturki wgranych obrazków organizacji;
  // kliknięta woła onPick({name, url}). current - nazwa zaznaczonego pliku.
  function mediaMenu(anchor, current, onPick) {
    closeBannerMenu();
    fetch('/api/media/banners')
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (files) {
        closeBannerMenu();
        bpMenu = document.createElement('div');
        bpMenu.className = 'bp-menu';
        bpMenu.setAttribute('role', 'listbox');
        if (!files.length) {
          var p = document.createElement('p');
          p.className = 'muted';
          p.textContent = t('banner.no_files');
          bpMenu.appendChild(p);
        }
        files.forEach(function (f) {
          var b = document.createElement('button');
          b.type = 'button';
          b.setAttribute('role', 'option');
          if (f.name === current) b.classList.add('on');
          var img = document.createElement('img');
          img.src = f.url;
          img.alt = '';
          img.loading = 'lazy';
          var s = document.createElement('span');
          s.textContent = f.name;
          b.appendChild(img);
          b.appendChild(s);
          b.addEventListener('click', function () {
            closeBannerMenu();
            onPick(f);
          });
          bpMenu.appendChild(b);
        });
        document.body.appendChild(bpMenu);
        var r = anchor.getBoundingClientRect();
        var left = Math.min(r.left + window.scrollX, window.scrollX + document.documentElement.clientWidth - bpMenu.offsetWidth - 8);
        bpMenu.style.left = Math.max(8, left) + 'px';
        bpMenu.style.top = (r.bottom + window.scrollY + 4) + 'px';
        setTimeout(function () {
          document.addEventListener('mousedown', bpOutside, true);
          document.addEventListener('keydown', bpEsc, true);
        }, 0);
        var first = bpMenu.querySelector('button');
        if (first) first.focus();
      })
      .catch(function (err) { toast(err.message); });
  }

  function chooseBanner(box, anchor) {
    var current = parseBanner(box.querySelector('input[data-field]').value);
    mediaMenu(anchor, current.file, function (f) { setBanner(box, f.name, current.w); });
  }

  document.addEventListener('click', function (e) {
    var box = e.target.closest('.bpick');
    if (!box) return;
    if (e.target.closest('.bp-up')) {
      box.querySelector('.bp-file').click();
    } else if (e.target.closest('.bp-choose')) {
      chooseBanner(box, e.target.closest('.bp-choose'));
    } else if (e.target.closest('.bp-del')) {
      setBanner(box, '', '100');
    } else if (e.target.closest('.bp-w button')) {
      var cur = parseBanner(box.querySelector('input[data-field]').value);
      if (cur.file) setBanner(box, cur.file, e.target.closest('button').dataset.w);
    }
  });

  document.addEventListener('change', function (e) {
    if (!e.target.classList.contains('bp-file')) return;
    e.stopPropagation(); // sam wybór pliku nie zmienia jeszcze wartości
    var f = e.target.files && e.target.files[0];
    if (f) uploadBanner(e.target.closest('.bpick'), f);
    e.target.value = '';
  }, true);

  // Nagłówek strony gościa (szablon "headpick" w n_base.html, pagehead.go):
  // przyciski wyrównania, wielkości i kolorów zapisują wartość w ukrytym polu
  // (data-for), pogrubienie itp. to checkboxy; podgląd dostaje te same klasy
  // co strona gościa i temat wybrany w tej samej sekcji.
  function syncHeadPick(box) {
    var val = function (f) { return box.querySelector('[data-field="' + f + '"]'); };
    box.querySelectorAll('[data-for]').forEach(function (grp) {
      var v = val(grp.dataset.for).value;
      grp.querySelectorAll('button').forEach(function (b) {
        var on = b.dataset.v === v;
        b.classList.toggle('on', on);
        b.setAttribute('role', 'radio');
        b.setAttribute('aria-checked', on ? 'true' : 'false');
      });
    });
    var over = box.querySelector('.hp-prev .gh-over');
    var cls = ['gh-over'];
    if (val('head_over_color').value) cls.push('c-' + val('head_over_color').value);
    if (val('head_over_size').value) cls.push('sz-' + val('head_over_size').value);
    if (val('head_over_bold').checked) cls.push('gh-b');
    if (val('head_over_italic').checked) cls.push('gh-i');
    if (val('head_over_upper').checked) cls.push('gh-up');
    if (val('head_over_align').value) cls.push('ta-' + val('head_over_align').value);
    over.className = cls.join(' ');
    over.textContent = val('head_over').value.trim();
    var name = box.querySelector('.hp-name');
    name.className = 'hp-name' + (val('head_align').value ? ' ta-' + val('head_align').value : '') +
      (val('head_hide_name').checked ? ' hidden-name' : '');
    name.textContent = val('head_name').value.trim();
    var sec = box.closest('.sec') || document;
    var theme = sec.querySelector('input[data-field="theme"]');
    box.querySelector('.hp-prev').setAttribute('data-theme', theme && theme.value ? theme.value : 'klasyczny');
  }

  function syncHeadPicks(root) {
    root.querySelectorAll('.hpick').forEach(syncHeadPick);
  }

  document.addEventListener('click', function (e) {
    var b = e.target.closest('.hpick [data-for] button');
    if (!b) return;
    var box = b.closest('.hpick');
    var inp = box.querySelector('[data-field="' + b.closest('[data-for]').dataset.for + '"]');
    if (inp.value === b.dataset.v) return;
    inp.value = b.dataset.v;
    syncHeadPick(box);
    inp.dispatchEvent(new Event('input', {bubbles: true}));
  });
  ['input', 'change'].forEach(function (type) {
    document.addEventListener(type, function (e) {
      var box = e.target.closest && e.target.closest('.hpick');
      if (box) { syncHeadPick(box); return; }
      // temat w tej samej sekcji zmienia kolory podglądu
      if (e.target.matches && e.target.matches('input[data-field="theme"]')) {
        var sec = e.target.closest('.sec');
        if (sec) syncHeadPicks(sec);
      }
    });
  });

  // draftNotice pokazuje na górze strony, że wartości pochodzą ze szkicu.
  function draftNotice(onDiscard) {
    var doc = document.querySelector('.doc');
    if (!doc || doc.querySelector('.draft-notice')) return;

    var bar = document.createElement('div');
    bar.className = 'draft-notice';

    var text = document.createElement('span');
    text.textContent = t('draft.restored');
    bar.appendChild(text);

    var btn = document.createElement('button');
    btn.className = 'link';
    btn.textContent = t('draft.discard');
    btn.addEventListener('click', function () { onDiscard(); });
    bar.appendChild(btn);

    doc.insertBefore(bar, doc.firstChild);
  }

  // Harmonijka: rozwijanie sekcji, zapamiętany stan, adres z #sekcją.
  function accordion(root, storageKey) {
    var open = {};
    try { open = JSON.parse(localStorage.getItem(storageKey) || '{}') || {}; } catch (e) { open = {}; }

    function store() {
      try { localStorage.setItem(storageKey, JSON.stringify(open)); } catch (e) { /* prywatne okno */ }
    }

    function setOpen(sec, isOpen) {
      sec.classList.toggle('open', isOpen);
      open[sec.dataset.sec] = isOpen;
      var act = sec.querySelector('.sec-h .act');
      if (act) act.textContent = isOpen ? t('common.collapse') : (act.dataset.label || act.textContent);
      var body = sec.querySelector('.sec-b');
      if (body) body.hidden = !isOpen;
      if (isOpen) sec.dispatchEvent(new CustomEvent('sec:open', {bubbles: true}));
      store();
    }

    root.querySelectorAll('.sec').forEach(function (sec) {
      var head = sec.querySelector('.sec-h');
      var act = sec.querySelector('.sec-h .act');
      if (act && !act.dataset.label) act.dataset.label = act.textContent;
      // dostęp "obsługa" (access.go): ustawienia widać tylko w podsumowaniu
      if (sec.hasAttribute('data-cfg') && sec.closest('[data-ro]')) {
        if (act) act.remove();
        var cfgBody = sec.querySelector('.sec-b');
        if (cfgBody) cfgBody.remove();
        return;
      }
      if (!sec.querySelector('.sec-b')) return; // sekcja tylko z linkiem
      head.addEventListener('click', function (e) {
        if (e.target.tagName === 'A' && e.target.getAttribute('href') && !e.target.classList.contains('act')) return;
        e.preventDefault();
        setOpen(sec, !sec.classList.contains('open'));
      });
      // "Zwiń" w pasku Zapisz/Anuluj - pasek jest przyklejony do dołu ekranu,
      // więc w długiej sekcji nie trzeba przewijać do nagłówka
      var foot = sec.querySelector('.sec-b > .sec-f');
      if (foot && !foot.querySelector('.sec-collapse')) {
        var fold = document.createElement('button');
        fold.type = 'button';
        fold.className = 'link sec-collapse';
        fold.textContent = t('common.collapse');
        fold.addEventListener('click', function (e) {
          e.preventDefault();
          setOpen(sec, false);
          head.scrollIntoView({block: 'nearest'});
        });
        foot.appendChild(fold);
      }
      setOpen(sec, !!open[sec.dataset.sec]);
    });

    allToggle(root, setOpen);

    var hash = location.hash.replace('#', '');
    if (hash) {
      var target = root.querySelector('.sec[data-sec="' + hash + '"]');
      if (target) {
        setOpen(target, true);
        target.scrollIntoView({block: 'start'});
      }
    }

    return {
      open: function (name) {
        var sec = root.querySelector('.sec[data-sec="' + name + '"]');
        if (sec && sec.querySelector('.sec-b')) setOpen(sec, true);
        return sec;
      }
    };
  }

  // allToggle - "Rozwiń wszystko / Zwiń wszystko" nad harmonijką, gdy ma
  // co najmniej trzy rozwijane sekcje
  function allToggle(root, setOpen) {
    var secs = root.querySelector('.secs');
    if (!secs || root.querySelector('.secs-all')) return;
    var list = Array.prototype.filter.call(secs.querySelectorAll('.sec'), function (sec) {
      return sec.querySelector('.sec-b');
    });
    if (list.length < 3) return;

    function setAll(isOpen) {
      list.forEach(function (sec) {
        if (sec.classList.contains('open') !== isOpen) setOpen(sec, isOpen);
      });
    }

    // "Zwiń wszystko" także w przyklejonym pasku Zapisz/Anuluj, obok "Zwiń"
    list.forEach(function (sec) {
      var fold = sec.querySelector('.sec-b > .sec-f > .sec-collapse');
      if (!fold) return;
      var all = document.createElement('button');
      all.type = 'button';
      all.className = 'link sec-collapse-all';
      all.textContent = t('common.collapse_all');
      all.addEventListener('click', function (e) {
        e.preventDefault();
        setAll(false);
        sec.querySelector('.sec-h').scrollIntoView({block: 'nearest'});
      });
      fold.after(all);
    });

    var bar = document.createElement('div');
    bar.className = 'secs-all';
    [['common.expand_all', true], ['common.collapse_all', false]].forEach(function (b) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'link';
      btn.textContent = t(b[0]);
      btn.addEventListener('click', function () { setAll(b[1]); });
      bar.appendChild(btn);
    });
    secs.parentNode.insertBefore(bar, secs);
  }

  // --- walidacja pól na stronach gościa ------------------------------------
  // Strony gościa są ZAWSZE w języku imprezy/formularza, nie przeglądarki.
  // Dlatego formularze mają novalidate, a komunikaty bierzemy z katalogu
  // (gform.err.*) - natywne dymki przeglądarki byłyby w jej języku.

  // parseDate("18.12.2026") -> Date albo null. Przyjmuje d.m.rrrr (także
  // z "/" lub "-") i rrrr-mm-dd (dawny zapis pola daty).
  function parseDate(s) {
    s = String(s || '').trim();
    var m = /^(\d{1,2})[./-]\s*(\d{1,2})[./-]\s*(\d{4})$/.exec(s), y, mo, d;
    if (m) { d = +m[1]; mo = +m[2]; y = +m[3]; } else {
      m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
      if (!m) return null;
      y = +m[1]; mo = +m[2]; d = +m[3];
    }
    var dt = new Date(y, mo - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
    return dt;
  }

  function fmtDate(dt) {
    return (dt.getDate() < 10 ? '0' : '') + dt.getDate() + '.' +
      (dt.getMonth() < 9 ? '0' : '') + (dt.getMonth() + 1) + '.' + dt.getFullYear();
  }

  // inputError(el) zwraca komunikat błędu jednego pola albo "".
  function inputError(el) {
    var v = el.validity;
    var val = el.value.trim();
    if (v.valueMissing || (el.required && val === '')) {
      return el.tagName === 'SELECT' ? t('gform.err.choose') : t('gform.err.required');
    }
    if (el.hasAttribute('data-date') && val !== '') {
      var dt = parseDate(val);
      if (!dt) return t('gform.err.date');
      var lo = parseDate(el.dataset.min), hi = parseDate(el.dataset.max);
      if (lo && dt < lo) return t('gform.err.date_min', fmtDate(lo));
      if (hi && dt > hi) return t('gform.err.date_max', fmtDate(hi));
      return '';
    }
    if (el.type === 'email' && val !== '' &&
        (v.typeMismatch || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val))) return t('gform.err.email');
    if (v.badInput) return t('gform.err.number');
    if (v.rangeUnderflow) return t('gform.err.min', el.min);
    if (v.rangeOverflow) return t('gform.err.max', el.max);
    if (v.stepMismatch) {
      var step = Number(el.step);
      if (!step || step === 1) return t('gform.err.step');
      // krok z definicji pola (np. co 50): podpowiedz dwie najbliższe wartości
      var base = Number(el.min) || 0;
      var low = base + Math.floor((Number(el.value) - base) / step) * step;
      return t('gform.err.step_n', [step, low, low + step]);
    }
    if (v.tooLong) return t('gform.err.too_long', el.maxLength);
    return '';
  }

  // noNativeTips: Firefox pokazuje po najechaniu na błędne pole własny dymek
  // w języku przeglądarki; pusty title go wyłącza.
  function noNativeTips(form) {
    form.querySelectorAll('input, select, textarea').forEach(function (el) {
      if (!el.hasAttribute('title')) el.setAttribute('title', '');
    });
  }

  // katalog wczytujemy od razu, żeby teksty w JS działały na każdej stronie
  // (strony, które same wołają loadLocale, dostaną go z pamięci przeglądarki)
  var ready = loadLocale(document.documentElement.lang || 'pl');
  ready.then(function () { syncBannerPicks(document); syncHeadPicks(document); });

  // Kasowanie z oknem potwierdzenia (delete_api.go). Przycisk:
  //   <button data-delete="/api/x/1" data-title="Usunąć…?" data-text="…"
  //     [data-text2="…"] [data-confirm-name="Nazwa" data-confirm-label="Wpisz…"]
  //     [data-blocked] [data-next="/admin"]>Usuń…</button>
  // data-confirm-name: przycisk działa dopiero po przepisaniu nazwy;
  // data-blocked: tylko wyjaśnienie, czemu się nie da, bez kasowania.
  // Po skasowaniu: data-next, a jak go nie ma - adres z odpowiedzi serwera.
  function deleteDialog(btn) {
    var d = btn.dataset;
    var back = document.createElement('div');
    back.className = 'dlg-back';
    var dlg = document.createElement('div');
    dlg.className = 'dlg';
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-modal', 'true');
    back.appendChild(dlg);

    function el(tag, cls, text) {
      var e = document.createElement(tag);
      if (cls) e.className = cls;
      if (text) e.textContent = text;
      return e;
    }
    dlg.appendChild(el('h3', '', d.title));
    if (d.text) dlg.appendChild(el('p', '', d.text));
    if (d.text2) dlg.appendChild(el('p', 'muted', d.text2));

    var input = null;
    if (d.confirmName && d.blocked === undefined) {
      var f = el('div', 'f');
      var id = 'del-confirm-' + Date.now();
      var lab = el('label', '', d.confirmLabel);
      lab.htmlFor = id;
      input = el('input', 'inp');
      input.id = id;
      input.autocomplete = 'off';
      f.appendChild(lab);
      f.appendChild(input);
      dlg.appendChild(f);
    }

    var foot = el('div', 'sec-f');
    var ok = null;
    if (d.blocked === undefined) {
      ok = el('button', 'btn danger', btn.textContent.trim());
      ok.type = 'button';
      foot.appendChild(ok);
    }
    var cancel = el('button', 'btn quiet', t(ok ? 'common.cancel' : 'common.close'));
    cancel.type = 'button';
    foot.appendChild(cancel);
    var msg = el('small', 'msg');
    foot.appendChild(msg);
    dlg.appendChild(foot);

    function close() { back.remove(); btn.focus(); }
    cancel.addEventListener('click', close);
    back.addEventListener('click', function (e) { if (e.target === back) close(); });
    back.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });

    if (ok) {
      if (input) {
        ok.disabled = true;
        input.addEventListener('input', function () {
          ok.disabled = input.value.trim() !== d.confirmName.trim();
        });
        input.addEventListener('keydown', function (e) {
          if (e.key === 'Enter' && !ok.disabled) ok.click();
        });
      }
      ok.addEventListener('click', function () {
        ok.disabled = true;
        msg.textContent = '';
        postJSON(d.delete, {}, 'DELETE')
          .then(function (resp) {
            // szkice niezapisanych zmian skasowanej rzeczy są już do niczego
            if (d.draftKey) {
              try { localStorage.removeItem(d.draftKey); } catch (e) { /* nic */ }
            }
            location.href = d.next || resp.next || '/admin';
          })
          .catch(function (err) {
            msg.textContent = err.message;
            ok.disabled = !!input && input.value.trim() !== d.confirmName.trim();
          });
      });
    }

    document.body.appendChild(back);
    (input || cancel).focus();
  }

  document.addEventListener('click', function (e) {
    var btn = e.target.closest && e.target.closest('[data-delete]');
    if (!btn) return;
    e.preventDefault();
    deleteDialog(btn);
  });

  // Długie listy (start, katalogi): rzędy .old są schowane, dopóki admin
  // nie kliknie "Starsze" ([data-older] zaraz za listą).
  document.addEventListener('click', function (e) {
    var btn = e.target.closest && e.target.closest('[data-older]');
    if (!btn) return;
    var list = btn.previousElementSibling;
    if (!list) return;
    var open = list.classList.toggle('show-old');
    btn.textContent = open ? btn.dataset.less : btn.dataset.more;
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  });

  // Sekcje harmonijki z zapisem: edytory Quill tworzone przy rozwinięciu sekcji,
  // znacznik niezapisanych zmian, zapis jednej sekcji jednym żądaniem.
  // saveURL dostaje {section: "...", values: {...}} i oddaje {summary, missing}.
  function sections(root, saveURL, opts) {
    opts = opts || {};
    var editors = {};
    var dirty = {};
    // szkic niezapisanych zmian tej strony (patrz draft() wyżej)
    var drafts = draft(opts.draftKey || ('rezerwo.draft:' + saveURL));

    var toolbar = [
      [{header: [1, 2, 3, false]}],
      ['bold', 'italic', 'underline'],
      ['link'],
      [{list: 'ordered'}, {list: 'bullet'}],
      [{indent: '-1'}, {indent: '+1'}],
      [{color: ['#28a745', '#ffc107', '#fd7e14', '#dc3545', '#403734', '#000000']}],
      [{align: []}],
      ['clean']
    ];

    function initEditors(sec) {
      if (typeof Quill === 'undefined') return;
      sec.querySelectorAll('.ed[data-editor]').forEach(function (el) {
        var name = el.dataset.editor;
        if (editors[name]) return;
        // opts.editorToolbar(name, toolbar) może dopisać własne przyciski,
        // opts.editorIn / opts.editorOut zamieniają treść przy wczytaniu i zapisie
        var initial = el.innerHTML;
        var tb = opts.editorToolbar ? opts.editorToolbar(name, toolbar) : toolbar;
        editors[name] = new Quill(el, {
          modules: quillModules(tb),
          theme: 'snow'
        });
        if (opts.editorIn) {
          var html = opts.editorIn(name, initial);
          if (html !== initial) {
            editors[name].setContents([]);
            editors[name].clipboard.dangerouslyPasteHTML(html);
            editors[name].history.clear();
          }
        }
        if (opts.onEditor) opts.onEditor(name, editors[name]);
        editors[name].on('text-change', function () { markDirty(sec); });
      });
    }

    function markDirty(sec) {
      sec.classList.add('dirty');
      dirty[sec.dataset.sec] = true;
      drafts.save(sec.dataset.sec, values(sec));
    }

    function values(sec) {
      var out = {};
      sec.querySelectorAll('[data-field]').forEach(function (el) {
        out[el.dataset.field] = el.type === 'checkbox' ? el.checked : el.value;
      });
      sec.querySelectorAll('.ed[data-editor]').forEach(function (el) {
        var q = editors[el.dataset.editor];
        if (q && opts.editorOut) out[el.dataset.editor] = opts.editorOut(el.dataset.editor, q);
        else out[el.dataset.editor] = q ? editorHTML(q) : el.innerHTML;
      });
      return out;
    }

    root.addEventListener('sec:open', function (e) { initEditors(e.target); });
    root.addEventListener('input', function (e) {
      var sec = e.target.closest('.sec');
      if (sec) markDirty(sec);
    });
    root.addEventListener('change', function (e) {
      var sec = e.target.closest('.sec');
      if (sec) markDirty(sec);
    });

    // save zapisuje sekcję przyciskiem btn ([data-save]); zwraca obietnicę,
    // żeby można było zapisać i od razu przejść dalej (np. do nowego maila)
    function save(btn) {
      var sec = btn.closest('.sec');
      var msg = sec.querySelector('.sec-f .msg');
      btn.disabled = true;
      if (msg) { msg.textContent = t('common.loading'); msg.classList.remove('bad'); }

      return postJSON(saveURL, {section: btn.dataset.save, values: values(sec)})
        .then(function (resp) {
          sec.classList.remove('dirty');
          delete dirty[sec.dataset.sec];
          drafts.clear(sec.dataset.sec);
          if (msg) msg.textContent = t('common.saved');
          toast(t('common.saved'));
          var span = sec.querySelector('.sec-h > span');
          if (span && resp.summary) {
            span.textContent = resp.summary;
            span.classList.toggle('miss', !!resp.missing);
          }
          // nazwa i podtytuł strony: bez ruszania podpisu rodzaju („Formularz”)
          // i przycisku „Kopiuj link” obok adresu formularza
          if (resp.title) {
            var h = document.querySelector('.dh h3');
            if (h) {
              var kind = h.querySelector('.kind');
              h.textContent = resp.title;
              if (kind) h.append(' ', kind);
            }
          }
          if (resp.subtitle) {
            var s = document.getElementById('form-link') || document.querySelector('.dsub');
            if (s) s.textContent = resp.subtitle;
          }
          if (opts.onSaved) opts.onSaved(btn.dataset.save, resp);
          return resp;
        })
        .catch(function (err) {
          if (msg) { msg.textContent = t('common.save_error') + ': ' + err.message; msg.classList.add('bad'); }
          throw err;
        })
        .finally(function () { btn.disabled = false; });
    }

    root.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-save]');
      if (btn) {
        e.preventDefault();
        save(btn).catch(function () { /* błąd jest już w .msg sekcji */ });
        return;
      }
      if (e.target.closest('[data-cancel]')) {
        e.preventDefault();
        // "Anuluj" wyrzuca szkic tej sekcji i wraca do wartości z bazy
        var cancelled = e.target.closest('.sec');
        if (cancelled) drafts.clear(cancelled.dataset.sec);
        location.reload();
      }
    });

    return {
      markDirty: markDirty,
      editors: editors,
      // saveSection(sec) - zapis sekcji tak jak jej przycisk "Zapisz"
      saveSection: function (sec) { return save(sec.querySelector('[data-save]')); },

      // restore przywraca niezapisane zmiany po powrocie na stronę.
      // Wołać po zbudowaniu harmonijki, z jej uchwytem.
      restore: function (acc) {
        var pending = drafts.sections();
        if (!pending.length) return;

        var restored = false;
        pending.forEach(function (name) {
          var sec = acc && acc.open ? acc.open(name) : root.querySelector('.sec[data-sec="' + name + '"]');
          if (!sec) {
            drafts.clear(name); // sekcji już nie ma
            return;
          }
          initEditors(sec);
          applyValues(sec, drafts.get(name), editors, opts.editorIn);
          sec.classList.add('dirty');
          dirty[name] = true;
          restored = true;
        });

        if (restored) {
          draftNotice(function () {
            drafts.clearAll();
            location.reload();
          });
        }
      }
    };
  }

  // --- stan "na żywo" na stronach gościa (live.go) ---------------------------
  // live() co jakiś czas pyta serwer o liczby, roll() przewija zmienioną
  // liczbę jak licznik (stara wyjeżdża, nowa wjeżdża), hit() na chwilę
  // podświetla to, co się zmieniło, morph() nanosi nowy HTML panelu na stary
  // tak, że animują się tylko zmienione liczby.

  var reduceMotion = !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var rolling = []; // funkcje kończące trwające animacje

  function hit(el) {
    if (!el || !el.classList) return;
    el.classList.remove('live-hit');
    el.getBoundingClientRect(); // restart animacji
    el.classList.add('live-hit');
    clearTimeout(el.liveHitTimer);
    el.liveHitTimer = setTimeout(function () { el.classList.remove('live-hit'); }, 2200);
  }

  function numOf(s) {
    var m = String(s).replace(/\s/g, '').match(/-?\d+(?:[.,]\d+)?/);
    return m ? parseFloat(m[0].replace(',', '.')) : NaN;
  }

  // rollText zmienia tekst węzła; przewija tylko część, która się różni
  // ("12 / 10" -> "13 / 10" przewija samo "2" -> "3")
  function rollText(node, text) {
    var old = node.nodeValue;
    if (old === text) return;
    var parent = node.parentNode;
    if (reduceMotion || !parent || parent.namespaceURI !== 'http://www.w3.org/1999/xhtml') {
      node.nodeValue = text;
      return;
    }
    var p = 0;
    while (p < old.length && p < text.length && old[p] === text[p]) p++;
    var s = 0;
    while (s < old.length - p && s < text.length - p && old[old.length - 1 - s] === text[text.length - 1 - s]) s++;

    var box = document.createElement('span');
    var down = numOf(text) < numOf(old);
    box.className = 'roll' + (down ? ' down' : '');
    var a = document.createElement('span');
    a.className = 'roll-old';
    a.textContent = old.slice(p, old.length - s);
    var b = document.createElement('span');
    b.className = 'roll-new';
    b.textContent = text.slice(p, text.length - s);
    box.appendChild(a);
    box.appendChild(b);

    var frag = document.createDocumentFragment();
    var pre = document.createTextNode(old.slice(0, p));
    var post = document.createTextNode(old.slice(old.length - s));
    frag.appendChild(pre);
    frag.appendChild(box);
    frag.appendChild(post);
    parent.replaceChild(frag, node);
    node.nodeValue = text;

    var done = false;
    function finish() {
      if (done) return;
      done = true;
      if (box.parentNode === parent) {
        parent.insertBefore(node, pre);
        parent.removeChild(pre);
        parent.removeChild(box);
        parent.removeChild(post);
      }
      rolling.splice(rolling.indexOf(finish), 1);
    }
    rolling.push(finish);
    setTimeout(finish, 700);
  }

  function finishRolls() {
    rolling.slice().forEach(function (f) { f(); });
  }

  // setText(el, "3 / 10") - nowy tekst elementu z przewinięciem i błyskiem
  function setText(el, text) {
    if (!el || el.textContent === text) return false;
    finishRolls();
    if (el.childNodes.length === 1 && el.firstChild.nodeType === 3) rollText(el.firstChild, text);
    else el.textContent = text;
    hit(el);
    return true;
  }

  function parseHTML(html) {
    var tpl = document.createElement('template');
    tpl.innerHTML = html;
    return tpl.content;
  }

  function nodesOf(root) {
    var out = [];
    var w = document.createTreeWalker(root, 1 | 4); // elementy i teksty
    while (w.nextNode()) out.push(w.currentNode);
    return out;
  }

  function syncAttrs(el, src) {
    ['class', 'style'].forEach(function (a) {
      var v = src.getAttribute(a);
      if (v === null) { if (el.hasAttribute(a)) el.removeAttribute(a); } else if (el.getAttribute(a) !== v) el.setAttribute(a, v);
    });
  }

  // morph(el, html) - nanosi nowy HTML na wnętrze el. Gdy zmieniły się
  // tylko liczby (ten sam układ), przewija zmienione teksty, przestawia
  // klasy i style (szerokość pasków) i podświetla wiersze ze zmianą;
  // przy innym układzie podmienia całość. hitSel - który przodek tekstu
  // ma błysnąć (domyślnie jego rodzic).
  function morph(el, html, hitSel) {
    finishRolls();
    var fresh = parseHTML(html);
    var holder = document.createElement('div');
    holder.appendChild(fresh.cloneNode(true));
    var shape = function (s) { return s.replace(/\d+/g, '0'); };
    if (el.liveHTML === undefined) el.liveHTML = el.innerHTML;
    if (el.liveHTML === holder.innerHTML) return false;
    if (shape(el.liveHTML) !== shape(holder.innerHTML)) {
      el.innerHTML = holder.innerHTML;
      el.liveHTML = holder.innerHTML;
      hit(el);
      return true;
    }
    el.liveHTML = holder.innerHTML;
    var olds = nodesOf(el), news = nodesOf(holder);
    if (olds.length !== news.length) {
      el.innerHTML = holder.innerHTML;
      hit(el);
      return true;
    }
    var hits = [];
    olds.forEach(function (o, i) {
      var n = news[i];
      if (o.nodeType === 1) {
        syncAttrs(o, n);
      } else if (o.nodeValue !== n.nodeValue) {
        // rodzic przed rollText - ten na czas animacji wyjmuje węzeł z drzewa
        var par = o.parentNode;
        var h = par && (hitSel && par.closest(hitSel) || par);
        rollText(o, n.nodeValue);
        if (h && hits.indexOf(h) < 0) hits.push(h);
      }
    });
    hits.forEach(hit);
    return true;
  }

  // live(url, ms, onData) - odpytuje url co ms milisekund, onData dostaje
  // JSON tylko wtedy, gdy coś się zmieniło. W karcie w tle nie pyta wcale,
  // po powrocie pyta od razu; przy błędach coraz rzadziej, 404/410 kończy.
  function live(url, every, onData) {
    var timer = null, last = null, wait = every, stopped = false, busy = false;
    function schedule(ms) {
      clearTimeout(timer);
      if (!stopped) timer = setTimeout(poll, ms);
    }
    function poll() {
      if (stopped || busy || document.hidden) return;
      busy = true;
      fetch(url, {credentials: 'same-origin', headers: {'Accept': 'application/json'}})
        .then(function (r) {
          if (r.status === 404 || r.status === 410) { stopped = true; return null; }
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.text();
        })
        .then(function (txt) {
          wait = every;
          if (txt === null || txt === last) return;
          last = txt;
          onData(JSON.parse(txt));
        })
        .catch(function () { wait = Math.min(wait * 2, 300000); })
        .then(function () { busy = false; schedule(wait); });
    }
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) schedule(300);
    });
    schedule(every);
  }

  // --- lista wielokrotnego wyboru ------------------------------------------
  // multiSelect(root) zamienia każdy <select multiple> w root na rozwijaną
  // listę z ptaszkami (natywna lista wymaga Ctrl+klik, a na telefonie
  // rysuje ją przeglądarka w swoim języku). <select> zostaje ukryty i dalej
  // trzyma wybór, więc odczyt wartości, warunki i szkice działają bez zmian.
  // Elementy listy to przyciski, nie <input>, żeby nie myliły kodu, który
  // szuka w polu inputów. Po zmianie wyboru z kodu wołamy multiSync(root).

  var mselOpen = null;

  function mselClose(focusBtn) {
    if (!mselOpen) return;
    var m = mselOpen;
    mselOpen = null;
    m.querySelector('.msel-pop').hidden = true;
    var btn = m.querySelector('.msel-btn');
    btn.setAttribute('aria-expanded', 'false');
    if (focusBtn) btn.focus();
  }

  function optLabel(o) { return o.getAttribute('data-label') || o.textContent.trim(); }

  function mselRefresh(m) {
    var sel = m.querySelector('select');
    var picked = Array.prototype.filter.call(sel.options, function (o) { return o.selected && o.value !== ''; });
    var txt = m.querySelector('.msel-txt');
    txt.textContent = picked.length ? picked.map(optLabel).join(', ') : t('field.select_hint');
    txt.classList.toggle('ph', !picked.length);
    m.querySelector('.msel-btn').disabled = sel.disabled;
    var pop = m.querySelector('.msel-pop');
    if (!pop.hidden) mselFill(m);
  }

  function mselFill(m) {
    var sel = m.querySelector('select');
    var pop = m.querySelector('.msel-pop');
    var focused = document.activeElement && pop.contains(document.activeElement) ? document.activeElement.dataset.v : null;
    pop.textContent = '';
    Array.prototype.forEach.call(sel.options, function (o) {
      if (o.value === '') return;
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'msel-o';
      b.setAttribute('role', 'option');
      b.setAttribute('aria-selected', o.selected ? 'true' : 'false');
      b.dataset.v = o.value;
      var box = document.createElement('i');
      box.className = 'msel-box';
      box.setAttribute('aria-hidden', 'true');
      var s = document.createElement('span');
      s.textContent = o.textContent.trim();
      b.appendChild(box);
      b.appendChild(s);
      pop.appendChild(b);
      if (focused === o.value) b.focus();
    });
  }

  function mselToggle(m, v) {
    var sel = m.querySelector('select');
    Array.prototype.some.call(sel.options, function (o) {
      if (o.value !== v) return false;
      o.selected = !o.selected;
      return true;
    });
    sel.dispatchEvent(new Event('change', {bubbles: true}));
    mselRefresh(m);
  }

  function multiSelect(root) {
    Array.prototype.forEach.call((root || document).querySelectorAll('select[multiple]'), function (sel) {
      if (sel.closest('.msel')) return;
      var m = document.createElement('div');
      m.className = 'msel';
      sel.parentNode.insertBefore(m, sel);
      m.appendChild(sel);
      sel.hidden = true;
      sel.tabIndex = -1;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'inp msel-btn';
      btn.setAttribute('aria-haspopup', 'listbox');
      btn.setAttribute('aria-expanded', 'false');
      btn.innerHTML = '<span class="msel-txt"></span>';
      var pop = document.createElement('div');
      pop.className = 'msel-pop';
      pop.setAttribute('role', 'listbox');
      pop.setAttribute('aria-multiselectable', 'true');
      pop.hidden = true;
      m.appendChild(btn);
      m.appendChild(pop);
      if (sel.id) {
        var lab = document.querySelector('label[for="' + sel.id + '"]');
        if (lab) {
          lab.addEventListener('click', function (e) { e.preventDefault(); btn.focus(); });
          var lid = lab.id || (lab.id = sel.id + '-l');
          btn.setAttribute('aria-labelledby', lid + ' ' + (btn.id = sel.id + '-b'));
        }
      }
      btn.addEventListener('click', function () {
        if (mselOpen === m) { mselClose(false); return; }
        mselClose(false);
        mselFill(m);
        pop.hidden = false;
        btn.setAttribute('aria-expanded', 'true');
        mselOpen = m;
      });
      pop.addEventListener('click', function (e) {
        var o = e.target.closest('.msel-o');
        if (o) mselToggle(m, o.dataset.v);
      });
      m.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && mselOpen === m) { e.preventDefault(); mselClose(true); return; }
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        if (mselOpen !== m) { btn.click(); }
        var items = Array.prototype.slice.call(pop.querySelectorAll('.msel-o'));
        if (!items.length) return;
        var i = items.indexOf(document.activeElement);
        i = e.key === 'ArrowDown' ? Math.min(i + 1, items.length - 1) : Math.max(i - 1, 0);
        items[i].focus();
      });
      m.addEventListener('focusout', function (e) {
        if (mselOpen === m && !m.contains(e.relatedTarget) && e.relatedTarget) mselClose(false);
      });
      mselRefresh(m);
      ready.then(function () { mselRefresh(m); }); // tekst "-- wybierz --" z katalogu
    });
  }

  function multiSync(root) {
    Array.prototype.forEach.call((root || document).querySelectorAll('.msel'), mselRefresh);
  }

  document.addEventListener('click', function (e) {
    // kliknięta opcja mogła już zniknąć z DOM (lista przebudowana po wyborze)
    if (mselOpen && e.target.isConnected && !mselOpen.contains(e.target)) mselClose(false);
  });

  global.RZ = {
    multiSelect: multiSelect,
    multiSync: multiSync,
    live: live,
    morph: morph,
    setText: setText,
    hit: hit,
    t: t,
    tN: tN,
    ready: ready,
    sections: sections,
    bannerPicks: syncBannerPicks,
    uploadMedia: uploadMedia,
    mediaMenu: mediaMenu,
    loadLocale: loadLocale,
    toast: toast,
    linkQR: linkQR,
    postJSON: postJSON,
    parseDate: parseDate,
    fmtDate: fmtDate,
    inputError: inputError,
    noNativeTips: noNativeTips,
    accordion: accordion,
    draft: draft,
    draftNotice: draftNotice,
    editorDOM: editorDOM,
    quillModules: quillModules,
    editorHTML: editorHTML
  };
})(window);
