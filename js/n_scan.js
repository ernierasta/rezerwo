// n_scan.js - skaner biletów przy wejściu (tmpl/n_scan.html, ticket_scan.go).
//
// Kamera telefonu w przeglądarce, kod QR czyta wbudowany BarcodeDetector
// (Chrome na Androidzie), a bez niego jsQR (Safari, Firefox; wczytywany
// dopiero wtedy). Każdy kod idzie do serwera (POST /api/events/{id}/scan):
// on sprawdza podpis, zapłatę i to, czy bilet już wszedł, i zapisuje wejście.
// Ten sam kod przed kamerą nie jest wysyłany drugi raz przez kilka sekund.
// Na liście imprez: przycisk instalacji aplikacji (PWA).

(function () {
  'use strict';

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/admin/scan/sw.js', {scope: '/admin/scan/'}).catch(function () {});
  }

  var standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

  // --- lista imprez: instalacja aplikacji -------------------------------------

  var install = document.getElementById('sc-install');
  if (install && !standalone) {
    var btn = document.getElementById('sc-install-btn');
    var promptEv = null;
    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      promptEv = e;
      install.hidden = false;
      btn.hidden = false;
    });
    btn.addEventListener('click', function () {
      if (!promptEv) return;
      promptEv.prompt();
      promptEv.userChoice.then(function () { install.hidden = true; });
      promptEv = null;
    });
    // iPhone nie ma przycisku instalacji: tylko podpowiedź
    if (/iPhone|iPad|iPod/.test(navigator.userAgent)) {
      install.hidden = false;
      document.getElementById('sc-install-ios').hidden = false;
    }
  }

  var root = document.getElementById('scan');
  if (!root) return;

  // --- skaner -----------------------------------------------------------------

  var t = RZ.t;
  var api = '/api/events/' + root.dataset.eventId + '/scan';
  var video = document.getElementById('sc-video');
  var camMsg = document.getElementById('sc-cam-msg');
  var camErr = document.getElementById('sc-cam-err');
  var resEl = document.getElementById('sc-res');
  var titleEl = document.getElementById('sc-title');
  var detailEl = document.getElementById('sc-detail');
  var actionsEl = document.getElementById('sc-actions');
  var countEl = document.getElementById('sc-count');
  var manual = document.getElementById('sc-manual');
  var codeIn = document.getElementById('sc-code');

  var stream = null;
  var detect = null; // function(video) -> Promise<string|null>
  var busy = false;
  var lastCode = '', lastAt = 0;
  var REPEAT = 4000; // ms: ten sam kod przed kamerą
  var canvas = document.createElement('canvas');
  var ctx = canvas.getContext('2d', {willReadFrequently: true});

  // dźwięk i wibracja: przy drzwiach nie zawsze patrzy się na ekran
  var audio = null;
  function unlockAudio() {
    if (!audio) {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (AC) audio = new AC();
    }
    if (audio && audio.state === 'suspended') audio.resume();
  }
  document.addEventListener('pointerdown', unlockAudio);
  function beep(freq, ms, at) {
    if (!audio || audio.state !== 'running') return;
    var o = audio.createOscillator(), g = audio.createGain();
    var t0 = audio.currentTime + (at || 0) / 1000;
    o.frequency.value = freq;
    o.type = 'sine';
    g.gain.setValueAtTime(0.25, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + ms / 1000);
    o.connect(g).connect(audio.destination);
    o.start(t0);
    o.stop(t0 + ms / 1000);
  }
  function feedback(kind) {
    if (kind === 'ok') { beep(1046, 140); vibrate(60); }
    else if (kind === 'warn') { beep(660, 140); beep(660, 140, 200); vibrate([80, 80, 80]); }
    else { beep(220, 450); vibrate([250, 100, 250]); }
  }
  function vibrate(p) { if (navigator.vibrate) navigator.vibrate(p); }

  // --- odczyt kodu ---------------------------------------------------------------

  function setupDetector() {
    if ('BarcodeDetector' in window) {
      return window.BarcodeDetector.getSupportedFormats().then(function (f) {
        if (f.indexOf('qr_code') < 0) return loadJsQR();
        var bd = new window.BarcodeDetector({formats: ['qr_code']});
        detect = function (v) {
          return bd.detect(v).then(function (codes) { return codes.length ? codes[0].rawValue : null; });
        };
      }).catch(loadJsQR);
    }
    return loadJsQR();
  }

  function loadJsQR() {
    return new Promise(function (ok, fail) {
      var s = document.createElement('script');
      s.src = root.dataset.jsqr;
      s.onload = function () {
        detect = function (v) {
          var w = v.videoWidth, h = v.videoHeight;
          if (!w || !h) return Promise.resolve(null);
          var k = Math.min(1, 720 / Math.max(w, h));
          canvas.width = Math.round(w * k);
          canvas.height = Math.round(h * k);
          ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
          var img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          var c = window.jsQR(img.data, img.width, img.height, {inversionAttempts: 'dontInvert'});
          return Promise.resolve(c ? c.data : null);
        };
        ok();
      };
      s.onerror = fail;
      document.head.appendChild(s);
    });
  }

  function loop() {
    if (!stream) return;
    if (busy || !detect || video.readyState < 2) {
      setTimeout(loop, 150);
      return;
    }
    detect(video).then(function (code) {
      if (code) {
        var now = Date.now();
        if (code !== lastCode || now - lastAt > REPEAT) {
          lastCode = code;
          lastAt = now;
          send({code: code});
        } else {
          lastAt = now; // kod wciąż przed kamerą
        }
      }
    }).catch(function () {}).then(function () { setTimeout(loop, 120); });
  }

  // --- kamera ------------------------------------------------------------------

  function startCamera() {
    unlockAudio();
    if (stream) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      camErr.textContent = t('scan.camera_none');
      camMsg.hidden = false;
      return;
    }
    navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {facingMode: {ideal: 'environment'}, width: {ideal: 1280}, height: {ideal: 720}}
    }).then(function (s) {
      stream = s;
      video.srcObject = s;
      camMsg.hidden = true;
      return video.play();
    }).then(function () {
      return detect ? null : setupDetector();
    }).then(loop).catch(function () {
      stopCamera();
      camErr.textContent = t('scan.camera_err');
      camMsg.hidden = false;
    });
  }

  function stopCamera() {
    if (stream) stream.getTracks().forEach(function (tr) { tr.stop(); });
    stream = null;
    video.srcObject = null;
  }

  document.getElementById('sc-cam-start').addEventListener('click', startCamera);
  // telefon w kieszeni / inna aplikacja: kamera wyłączona, potem wraca
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) stopCamera();
    else { startCamera(); refresh(); }
  });

  // --- serwer ------------------------------------------------------------------

  function send(msg) {
    busy = true;
    resEl.classList.add('busy');
    return RZ.postJSON(api, msg).then(show).catch(function (e) {
      if (e.message === 'login') showLogin();
      else showError(t('scan.net_err'));
    }).then(function () {
      busy = false;
      resEl.classList.remove('busy');
    });
  }

  function refresh() {
    fetch(api, {headers: {'Accept': 'application/json'}}).then(function (r) {
      if (r.status === 401) { showLogin(); return null; }
      return r.ok ? r.json() : null;
    }).then(function (r) { if (r) count(r); }).catch(function () {});
  }
  setInterval(function () { if (!document.hidden && !busy) refresh(); }, 30000);

  function count(r) {
    countEl.textContent = r.in + ' / ' + r.total;
    countEl.title = t('scan.count_title') + ': ' + t('scan.count', [r.in, r.total]);
  }

  // --- wynik -------------------------------------------------------------------

  var LOOK = {in: 'ok', out: 'info', used: 'bad', unpaid: 'warn', legacy: 'warn', other: 'bad', invalid: 'bad'};

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function line(text, cls) { detailEl.appendChild(el('div', cls || '', text)); }

  function action(label, act, id, cls) {
    var b = el('button', 'btn' + (cls ? ' ' + cls : ''), label);
    b.type = 'button';
    b.addEventListener('click', function () {
      lastCode = ''; // po decyzji ten sam bilet można zeskanować znowu
      send({action: act, id: id});
    });
    actionsEl.appendChild(b);
  }

  function stateTitle(st) {
    switch (st) {
      case 'in': return t('scan.st.in');
      case 'out': return t('scan.st.out');
      case 'used': return t('scan.st.used');
      case 'unpaid': return t('scan.st.unpaid');
      case 'legacy': return t('scan.st.legacy');
      case 'other': return t('scan.st.other');
    }
    return t('scan.st.invalid');
  }

  function show(r) {
    if (!r || !r.state) { showError(t('scan.net_err')); return; }
    count(r);
    var look = LOOK[r.state] || 'bad';
    resEl.dataset.state = look;
    titleEl.textContent = stateTitle(r.state);
    detailEl.textContent = '';
    actionsEl.textContent = '';

    if (r.seat) {
      var seat = [t('scan.seat', r.seat)];
      if (r.table) seat.push(r.table);
      else if (r.table_no) seat.push(t('scan.table', r.table_no));
      if (r.room) seat.push(r.room);
      line(seat.join(' · '), 'big');
    }
    if (r.name) line(r.name);
    if (r.vip) line(t('scan.vip'), 'tag');
    if (r.state === 'used' && r.at) line(t('scan.at', r.at), 'big');
    if (r.order_total > 1) line(t('scan.order', [r.order_in || 0, r.order_total]));
    if (r.state === 'other' && r.event) line(r.event);
    if (r.state === 'invalid') line(t('scan.invalid_hint'), 'muted');
    if (r.state === 'legacy') line(r.id ? t('scan.legacy_hint') : t('scan.legacy_rooms'), 'muted');

    if (r.state === 'unpaid') {
      action(t('scan.act.pay'), 'pay', r.id);
      action(t('scan.act.admit'), 'admit', r.id, 'quiet');
    }
    if (r.state === 'legacy' && r.id && !r.at) action(t('scan.act.admit_legacy'), 'admit', r.id);
    if (r.state === 'in') action(t('scan.act.undo'), 'undo', r.id, 'quiet');

    feedback(look === 'info' ? 'warn' : look);
  }

  function showError(msg) {
    resEl.dataset.state = 'bad';
    titleEl.textContent = msg;
    detailEl.textContent = '';
    actionsEl.textContent = '';
    lastCode = '';
    feedback('bad');
  }

  function showLogin() {
    showError(t('scan.login'));
    var a = el('a', 'btn', t('scan.login_btn'));
    a.href = '/admin/login?next=' + encodeURIComponent(location.pathname);
    actionsEl.appendChild(a);
  }

  manual.addEventListener('submit', function (e) {
    e.preventDefault();
    var code = codeIn.value.trim();
    if (!code || busy) return;
    unlockAudio();
    send({code: code}).then(function () { codeIn.value = ''; codeIn.blur(); });
  });

  RZ.ready.then(function () {
    refresh();
    startCamera();
  });
})();
