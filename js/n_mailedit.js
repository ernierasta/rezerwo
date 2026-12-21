// n_mailedit.js - wspólne części edytora maila: pola tematu i treści
// z pastylkami danych oraz okno podglądu. Używa ich strona maila (n_mail.js)
// i okno maila w raportach (n_compose.js). Wymaga n_vars.js i Quilla.

(function (global) {
  'use strict';

  var RZ = global.RZ;
  var V = RZ.vars;

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  // quill tworzy edytor treści w elemencie; zmienne ustawia wcześniej V.setup
  function quill(editorEl) {
    var editor = new Quill(editorEl, {
      modules: RZ.quillModules({
        container: [
          [{header: [1, 2, 3, false]}],
          ['bold', 'italic', 'underline'],
          ['link'],
          [{list: 'ordered'}, {list: 'bullet'}],
          [{indent: '-1'}, {indent: '+1'}],
          [{color: ['#28a745', '#ffc107', '#fd7e14', '#dc3545', '#403734', '#000000']}],
          [{align: []}],
          ['clean'],
          ['mailvar']
        ],
        handlers: {mailvar: V.toolbarHandler(function () { return editor; })}
      }),
      theme: 'snow'
    });
    return editor;
  }

  // --- temat: [Etykieta] <-> {{.Code}} --------------------------------------

  function subjectToEditor(s) {
    return s.replace(/\{\{\s*(\.[A-Za-z]+)(?:\s+("(?:[^"\\]|\\.)*"))?\s*\}\}/g, function (all, code, arg) {
      if (arg) {
        try { arg = JSON.parse(arg); } catch (e) { return all; }
      }
      var v = V.findVar(code, arg);
      return v ? '[' + V.varLabel(v) + ']' : all;
    });
  }

  function subjectFromEditor(s) {
    V.vars().forEach(function (v) {
      if (v.account) return;
      s = s.split('[' + V.varLabel(v) + ']').join(V.actionText(v.code, v.arg));
    });
    return s;
  }

  // wireSubject: przycisk "+ Dane" przy temacie. Kursor w temacie liczy się
  // tylko wtedy, gdy admin w temat klikał; inaczej znacznik dopisujemy na końcu.
  function wireSubject(input, button, changed) {
    var caret = false;
    input.addEventListener('focus', function () { caret = true; });
    button.addEventListener('click', function () {
      var val0 = input.value;
      var start = caret ? input.selectionStart : val0.length;
      var end = caret ? input.selectionEnd : val0.length;
      V.openVarMenu(button, function (code, arg) {
        var tag = '[' + V.varLabel(V.findVar(code, arg)) + ']';
        var val = input.value;
        if (start > 0 && !/\s/.test(val.charAt(start - 1))) tag = ' ' + tag;
        if (end < val.length && !/\s/.test(val.charAt(end))) tag = tag + ' ';
        input.value = val.slice(0, start) + tag + val.slice(end);
        input.focus();
        input.setSelectionRange(start + tag.length, start + tag.length);
        if (changed) changed();
      }, true);
    });
  }

  // showPreview: okno podglądu. resp - odpowiedź serwera {to, subject, html,
  // files}, opts: hint - zdanie pod tytułem, back - element, na który wraca
  // fokus, test - funkcja wysyłająca mail próbny (obietnica {to}).
  function showPreview(resp, opts) {
    var back = el('div', 'dlg-back');
    var dlg = el('div', 'dlg dlg-wide mail-preview');
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-modal', 'true');
    back.appendChild(dlg);

    dlg.appendChild(el('h3', '', RZ.t('mail.preview_title')));
    dlg.appendChild(el('p', 'muted', opts.hint));

    var head = el('dl', 'mp-head');
    function row(label, value) {
      head.appendChild(el('dt', '', label));
      head.appendChild(el('dd', '', value));
    }
    row(RZ.t('mail.to'), resp.to);
    row(RZ.t('mail.subject'), resp.subject);
    if (resp.files && resp.files.length) row(RZ.t('mail.files'), resp.files.join(', '));
    dlg.appendChild(head);

    var frame = document.createElement('iframe');
    frame.setAttribute('sandbox', '');
    frame.title = RZ.t('mail.preview_title');
    frame.srcdoc = '<html><head><base href="' + location.origin + '/"><style>body{font:15px/1.5 sans-serif;color:#222;margin:12px}p{margin:0}img{max-width:100%}</style></head><body>' + resp.html + '</body></html>';
    dlg.appendChild(frame);

    var foot = el('div', 'sec-f');
    var close = el('button', 'btn quiet', RZ.t('common.close'));
    var note = el('small', 'msg');
    if (opts.test) {
      var send = el('button', 'btn', RZ.t('mail.test_send', [resp.to]));
      foot.appendChild(send);
      send.addEventListener('click', function () {
        send.disabled = true;
        note.classList.remove('bad');
        note.textContent = RZ.t('common.loading');
        opts.test()
          .then(function (r) {
            note.textContent = RZ.t('mail.test_sent', [r.to]);
            RZ.toast(RZ.t('mail.test_sent', [r.to]));
          })
          .catch(function (err) { note.textContent = err.message; note.classList.add('bad'); })
          .finally(function () { send.disabled = false; });
      });
    }
    foot.appendChild(close);
    foot.appendChild(note);
    dlg.appendChild(foot);

    function done() {
      back.remove();
      document.removeEventListener('keydown', esc);
      if (opts.back) opts.back.focus();
    }
    function esc(e) { if (e.key === 'Escape') done(); }
    close.addEventListener('click', done);
    back.addEventListener('click', function (e) { if (e.target === back) done(); });
    document.addEventListener('keydown', esc);

    document.body.appendChild(back);
    close.focus();
  }

  RZ.mailEdit = {
    quill: quill,
    subjectToEditor: subjectToEditor,
    subjectFromEditor: subjectFromEditor,
    wireSubject: wireSubject,
    showPreview: showPreview
  };
})(window);
