// n_help.js - odtwarzacz filmów instruktażowych (/admin/help/{slug}, help.go).
// Film to zdarzenia rrweb (DOM panelu) + lektor, nagrane przez tmp/video/rec.js:
//   <dir>/{meta.json, events.json.gz, voice.webm, subs.<lang>.vtt}
// Zegarem jest dźwięk, rrweb za nim nadąża.
(function () {
  'use strict';

  // Podgląd maila to ramka: rrweb zapisuje jej treść dwa razy - najpierw pusty
  // dokument, zaraz potem właściwy pod tym samym numerem. Odtwarzacz zostawał
  // przy pustym i podgląd był biały, dlatego pusty pomijamy.
  function fixFrames(events) {
    return events.filter(function (e) {
      if (e.type !== 3 || !e.data.isAttachIframe) return true;
      var adds = e.data.adds || [];
      return !(adds.length === 1 && !(adds[0].node.childNodes || []).length);
    });
  }
  var root = document.getElementById('help-video');
  if (!root) return;
  var $ = function (id) { return document.getElementById('hv-' + id); };
  var hv = document.getElementById('hv'), stage = $('stage'), subsEl = $('subs');
  var dir = root.dataset.dir, lang = root.dataset.lang;
  var audio = new Audio();
  audio.preload = 'auto';
  var replayer, meta, cues = [], dur = 0, playing = false, speeds = [1, 1.25, 1.5, 0.75], si = 0;

  function fmt(s) { s = Math.max(0, Math.floor(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }

  function gunzipJSON(url) {
    return fetch(url).then(function (r) {
      if (!r.ok) throw new Error(url + ': ' + r.status);
      return new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).json();
    });
  }

  function parseVTT(t) {
    var out = [];
    t.split(/\r?\n\r?\n/).forEach(function (blk) {
      var m = blk.match(/(\d+):(\d+):(\d+\.\d+) --> (\d+):(\d+):(\d+\.\d+)\s*\n([\s\S]+)/);
      if (m) out.push({ a: +m[1] * 3600 + +m[2] * 60 + +m[3], b: +m[4] * 3600 + +m[5] * 60 + +m[6], text: m[7].trim() });
    });
    return out;
  }

  // nagranie (np. 1280x720) dopasowane do ekranu odtwarzacza
  function fit() {
    if (!meta) return;
    var s = $('screen'), k = Math.min(s.clientWidth / meta.width, s.clientHeight / meta.height);
    stage.style.transform = 'scale(' + k + ')';
    stage.style.left = (s.clientWidth - meta.width * k) / 2 + 'px';
    stage.style.top = (s.clientHeight - meta.height * k) / 2 + 'px';
  }

  function now() { return audio.currentTime; }

  function play() {
    if (!replayer) return;
    if (now() >= dur - 0.05) audio.currentTime = 0;
    audio.play().then(function () {
      playing = true; hv.classList.add('playing');
      replayer.play(now() * 1000);
    }).catch(function () {});
  }
  function pause() {
    audio.pause(); playing = false; hv.classList.remove('playing');
    if (replayer) replayer.pause(now() * 1000);
  }
  function toggle() { if (playing) pause(); else play(); }
  function seek(t) {
    if (!replayer) return;
    t = Math.max(0, Math.min(dur, t));
    audio.currentTime = t;
    if (playing) replayer.play(t * 1000); else replayer.pause(t * 1000);
    tick(true);
  }

  var lastSub = null;
  function tick(once) {
    var t = now();
    if (playing && replayer) { // dryf rrweb względem dźwięku
      var d = replayer.getCurrentTime() / 1000 - t;
      if (Math.abs(d) > 0.25) replayer.play(t * 1000);
    }
    $('fill').style.width = (dur ? t / dur * 100 : 0) + '%';
    $('time').textContent = fmt(t) + ' / ' + fmt(dur);
    var c = cues.find(function (c) { return t >= c.a && t < c.b; });
    var txt = c ? c.text : '';
    if (txt !== lastSub) {
      lastSub = txt; subsEl.textContent = '';
      if (txt) { var sp = document.createElement('span'); sp.textContent = txt; subsEl.appendChild(sp); }
    }
    var chap = $('chap');
    if (chap && meta && meta.chapters) {
      var cur = -1;
      meta.chapters.forEach(function (ch, i) { if (t >= ch.t - 0.01) cur = i; });
      [].forEach.call(chap.querySelectorAll('button'), function (b, i) { b.classList.toggle('on', i === cur); });
    }
    if (once !== true) requestAnimationFrame(tick);
  }

  Promise.all([
    fetch(dir + 'meta.json').then(function (r) { return r.json(); }),
    gunzipJSON(dir + 'events.json.gz'),
  ]).then(function (res) {
    meta = res[0];
    dur = meta.duration;
    fetch(dir + 'subs.' + lang + '.vtt').then(function (r) { return r.ok ? r.text() : ''; }).then(function (t) { cues = parseVTT(t); });
    audio.src = dir + 'voice.webm';

    replayer = new rrwebReplay.Replayer(fixFrames(res[1]), {
      root: stage, mouseTail: false, skipInactive: false, showWarning: false, showDebug: false,
      triggerFocus: false, speed: 1, UNSAFE_replayCanvas: false,
      // nagranie było bez pasków przewijania - inaczej układ się przesuwa
      insertStyleRules: ['* { scrollbar-width: none !important; }', '*::-webkit-scrollbar { display: none !important; }'],
    });
    replayer.pause(0);
    $('load').hidden = true;
    fit();

    (meta.chapters || []).forEach(function (ch) {
      var i = document.createElement('i');
      i.style.left = ch.t / dur * 100 + '%';
      $('ticks').appendChild(i);
    });
    requestAnimationFrame(tick);
  }).catch(function (e) { $('load').textContent = '⚠ ' + e.message; });

  var chap = $('chap');
  if (chap) chap.addEventListener('click', function (e) {
    var b = e.target.closest('button[data-t]');
    if (!b) return;
    seek(parseFloat(b.dataset.t)); if (!playing) play();
    hv.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });

  audio.addEventListener('ended', function () { pause(); seek(dur); });
  window.addEventListener('resize', fit);
  document.addEventListener('fullscreenchange', function () { setTimeout(fit, 50); });

  $('big').addEventListener('click', function (e) { e.stopPropagation(); play(); });
  $('screen').addEventListener('click', toggle);
  $('play').addEventListener('click', toggle);
  $('cc').addEventListener('click', function () { this.classList.toggle('on'); hv.classList.toggle('nocc'); });
  $('speed').addEventListener('click', function () {
    si = (si + 1) % speeds.length;
    var s = speeds[si];
    audio.playbackRate = s; if (replayer) replayer.setConfig({ speed: s });
    this.textContent = String(s).replace('.', ',') + '×';
  });
  $('fs').addEventListener('click', function () {
    if (document.fullscreenElement) document.exitFullscreen(); else hv.requestFullscreen();
  });

  var prog = $('prog'), tip = $('tip');
  function at(e) { var r = prog.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * dur; }
  prog.addEventListener('pointerdown', function (e) {
    prog.setPointerCapture(e.pointerId); seek(at(e));
    var mv = function (ev) { seek(at(ev)); };
    prog.addEventListener('pointermove', mv);
    prog.addEventListener('pointerup', function up() { prog.removeEventListener('pointermove', mv); prog.removeEventListener('pointerup', up); });
  });
  prog.addEventListener('mousemove', function (e) {
    var t = at(e), r = prog.getBoundingClientRect(), name = '';
    ((meta && meta.chapters) || []).forEach(function (ch) { if (t >= ch.t) name = ch.title; });
    tip.hidden = false; tip.style.left = (e.clientX - r.left) + 'px';
    tip.textContent = fmt(t) + (name ? ' · ' + name : '');
  });
  prog.addEventListener('mouseleave', function () { tip.hidden = true; });

  hv.addEventListener('keydown', function (e) {
    if (e.key === ' ' || e.key === 'k') { e.preventDefault(); toggle(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); seek(now() - 5); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); seek(now() + 5); }
    else if (e.key === 'c') $('cc').click();
    else if (e.key === 'f') $('fs').click();
  });
})();
