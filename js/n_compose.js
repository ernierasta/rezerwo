// n_compose.js - mail pisany w raporcie (rezerwacje, zgłoszenia formularza)
// bez wychodzenia z niego: zaznaczenie i filtry tabeli zostają.
//
//   once(ctx, mail) - "Popraw i wyślij raz": treść maila z katalogu zmieniona
//     tylko dla tej wysyłki, w katalogu nic się nie zmienia,
//   create(ctx) - "Nowy mail": wybór szablonu (RZNew), edytor i zapis
//     w katalogu, na życzenie od razu z wysyłką.
//
// ctx: api - adres wysyłki (.../reservations/mail, .../answers/mail),
//   kind ('events' | 'forms'), formID, ids() i count() - zaznaczone wiersze
//   i liczba maili, sent(resp) - po wysłaniu, partial(err) - gdy część maili
//   nie wyszła (zostawia zaznaczone tylko te), added(id, name) - nowy mail
//   w katalogu, sendSaved() - wyślij mail wybrany na liście.
// Serwer: report_mail.go i MailCreateAPI (mail_templates.go).

(function (global) {
  'use strict';

  var RZ = global.RZ;
  var V = RZ.vars;
  var ME = RZ.mailEdit;

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function getJSON(url) {
    return fetch(url).then(function (r) {
      return r.json().then(function (d) { if (!r.ok) throw new Error(d.msg || r.status); return d; });
    });
  }

  function failed(e) { RZ.toast(e.message); }

  function field(id, label, control) {
    var f = el('div', 'f');
    var l = el('label', '', label);
    l.htmlFor = id;
    f.appendChild(l);
    f.appendChild(control);
    return f;
  }

  function input(id, value) {
    var i = el('input', 'inp');
    i.id = id;
    i.autocomplete = 'off';
    i.value = value || '';
    return i;
  }

  // editor buduje okno. mail: {name, subject, text, attachments, images},
  // isNew - mail trafi do katalogu.
  function editor(ctx, meta, mail, isNew) {
    var events = ctx.kind === 'events';
    V.setup({vars: meta.vars, accounts: meta.accounts}, '.QRPayMail');

    var opener = document.activeElement;
    var back = el('div', 'dlg-back');
    var dlg = el('div', 'dlg dlg-wide compose');
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-modal', 'true');
    dlg.setAttribute('aria-labelledby', 'cmp-title');
    back.appendChild(dlg);

    var title = el('h3', '', RZ.t(isNew ? 'compose.new_title' : 'compose.once_title'));
    title.id = 'cmp-title';
    dlg.appendChild(title);

    // co się stanie z tym, co admin tu napisze
    var note = el('div', 'cmp-note' + (isNew ? '' : ' once'));
    note.appendChild(el('b', '', RZ.t(isNew ? 'compose.new_note' : 'compose.once_note')));
    note.appendChild(el('span', '', isNew ? RZ.t('compose.new_hint') : RZ.t('compose.once_hint', [mail.name])));
    dlg.appendChild(note);

    var nameI = null;
    if (isNew) {
      nameI = input('cmp-name', mail.name);
      dlg.appendChild(field('cmp-name', RZ.t('compose.name'), nameI));
    }

    var subjI = input('cmp-subject', ME.subjectToEditor(mail.subject || ''));
    var subjB = el('button', 'btn quiet', RZ.t('mail.insert_subject'));
    subjB.type = 'button';
    var subjRow = el('div', 'inp-row');
    subjRow.appendChild(subjI);
    subjRow.appendChild(subjB);
    dlg.appendChild(field('cmp-subject', RZ.t('mail.subject'), subjRow));

    var textF = el('div', 'f');
    textF.appendChild(el('label', '', RZ.t('mail.text')));
    var ed = el('div', 'ed');
    var edEl = el('div');
    ed.appendChild(edEl);
    textF.appendChild(ed);
    dlg.appendChild(textF);

    // bilety PDF (jak na stronie maila): akcja {{.PDF "..."}} poza treścią
    var content = V.toEditor(mail.text || '', events);
    var pdfI = null;
    if (events) {
      var pdfF = el('div', 'check');
      pdfI = el('input');
      pdfI.type = 'checkbox';
      pdfI.id = 'cmp-pdf';
      pdfI.checked = content.pdf !== null;
      var pdfL = el('label', '', RZ.t('mail.pdf'));
      pdfL.htmlFor = 'cmp-pdf';
      pdfF.appendChild(pdfI);
      pdfF.appendChild(pdfL);
      dlg.appendChild(pdfF);
    }

    var files = el('details', 'mail-files');
    files.open = !!(mail.attachments || mail.images);
    files.appendChild(el('summary', '', RZ.t('mail.files_title')));
    var grid = el('div', 'grid2');
    var attI = input('cmp-att', mail.attachments);
    var imgI = input('cmp-img', mail.images);
    grid.appendChild(field('cmp-att', RZ.t('mail.attachments'), attI));
    grid.appendChild(field('cmp-img', RZ.t('mail.images'), imgI));
    files.appendChild(grid);
    files.appendChild(el('small', 'muted', RZ.t('mail.files_hint')));
    dlg.appendChild(files);

    var foot = el('div', 'sec-f');
    function button(cls, text) {
      var b = el('button', cls, text);
      b.type = 'button';
      foot.appendChild(b);
      return b;
    }
    var saveB = isNew ? button('btn', RZ.t('compose.save')) : null;
    var sendB = button(isNew ? 'btn quiet' : 'btn', '');
    var prevB = button('btn quiet', RZ.t('mail.preview'));
    var cancelB = button('btn quiet', RZ.t('common.cancel'));
    var msg = el('small', 'msg');
    msg.setAttribute('role', 'status');
    foot.appendChild(msg);
    dlg.appendChild(foot);

    function labelSend() {
      sendB.textContent = RZ.tN(isNew ? 'compose.save_send' : 'compose.send', ctx.count());
      sendB.disabled = !ctx.count();
    }
    labelSend();

    document.body.appendChild(back);

    var quill = ME.quill(edEl);
    var varB = V.attach(quill);
    if (varB && !events) varB.textContent = RZ.t('mail.insert_form');
    quill.clipboard.dangerouslyPasteHTML(content.html);
    quill.history.clear();

    var dirty = false;
    function touch() { dirty = true; }
    quill.on('text-change', touch);
    dlg.addEventListener('input', touch);
    ME.wireSubject(subjI, subjB, touch);

    function values() {
      var text = V.fromEditor(quill);
      if (pdfI && pdfI.checked) text += V.actionText('.PDF', content.pdf || '');
      return {
        subject: ME.subjectFromEditor(subjI.value),
        text: text,
        attachments: attI.value,
        images: imgI.value
      };
    }

    function say(text, bad) {
      msg.textContent = text;
      msg.classList.toggle('bad', !!bad);
    }

    function busy(on) {
      [saveB, sendB, prevB, cancelB].forEach(function (b) { if (b) b.disabled = on; });
      if (!on) labelSend();
    }

    // dopóki żądanie trwa, okna nie da się zamknąć - admin ma zobaczyć wynik
    var waiting = false;
    function run(promise) {
      waiting = true;
      busy(true);
      say(RZ.t('common.loading'));
      return promise.finally(function () { waiting = false; busy(false); });
    }

    function close() {
      back.remove();
      document.removeEventListener('keydown', esc);
      if (opener && opener.focus) opener.focus();
    }

    // niezapisanej treści nie gubimy bez pytania
    function cancel() {
      if (waiting) return;
      if (dirty && !confirm(RZ.t('compose.discard'))) return;
      close();
    }
    function esc(e) {
      // podgląd nad tym oknem zamyka się sam
      if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('.mail-preview')) cancel();
    }
    cancelB.addEventListener('click', cancel);
    document.addEventListener('keydown', esc);

    function missing() {
      if (nameI && !nameI.value.trim()) { nameI.focus(); return RZ.t('newmail.name_needed'); }
      if (!subjI.value.trim()) { subjI.focus(); return RZ.t('compose.empty'); }
      if (!quill.getText().trim() && !quill.root.querySelector('.mvar, img')) { quill.focus(); return RZ.t('compose.empty'); }
      return '';
    }

    prevB.addEventListener('click', function () {
      var v = values();
      v.ids = ctx.ids();
      run(RZ.postJSON(ctx.api + '/preview', v))
        .then(function (resp) {
          say('');
          ME.showPreview(resp, {hint: RZ.t('compose.preview_hint'), back: prevB});
        })
        .catch(function (e) { say(e.message, true); });
    });

    function save(andSend) {
      var m = missing();
      if (m) { say(m, true); return; }
      var v = values();
      v.name = nameI.value.trim();
      v.related_to = ctx.kind;
      v.form_id = ctx.formID || 0;
      run(RZ.postJSON('/api/mails', v))
        .then(function (r) {
          close();
          ctx.added(r.id, v.name);
          RZ.toast(RZ.t('compose.saved', [v.name]));
          // mail jest już w katalogu, dalej idzie zwykła wysyłka z listy
          if (andSend) ctx.sendSaved();
        })
        .catch(function (e) { say(RZ.t('common.save_error') + ': ' + e.message, true); });
    }

    function send() {
      var m = missing();
      if (m) { say(m, true); return; }
      var v = values();
      v.ids = ctx.ids();
      v.notification_id = mail.id;
      run(RZ.postJSON(ctx.api, v))
        .then(function (resp) { close(); ctx.sent(resp); })
        .catch(function (e) {
          // część mogła już wyjść - ponowna próba ma objąć tylko resztę
          if (e.body && e.body.failed) { ctx.partial(e); labelSend(); }
          say(e.message, true);
        });
    }

    if (isNew) saveB.addEventListener('click', function () { save(false); });
    sendB.addEventListener('click', function () { if (isNew) save(true); else send(); });

    (isNew && !mail.subject ? subjI : quill).focus();
  }

  function once(ctx, mailID) {
    getJSON(ctx.api + '?mail=' + mailID)
      .then(function (d) { editor(ctx, d, d.mail, false); })
      .catch(failed);
  }

  function create(ctx) {
    getJSON(ctx.api).then(function (meta) {
      global.RZNew.mail({
        kind: ctx.kind,
        lockKind: true,
        formID: ctx.formID,
        audience: 'guest',
        hint: RZ.t('compose.new_pick'),
        createLabel: RZ.t('compose.next'),
        // nic jeszcze nie zapisujemy: mail powstaje dopiero z gotową treścią
        create: function (name, p) {
          if (p.type === 'draft') {
            return getJSON('/api/forms/' + ctx.formID + '/maildraft?for=' + p.item.audience)
              .then(function (d) { return {name: name, subject: d.subject, text: d.text}; });
          }
          var it = p.item || {};
          return Promise.resolve({
            name: name, subject: p.type === 'blank' ? '' : it.subject, text: it.text,
            attachments: it.attachments, images: it.images
          });
        },
        done: function (id, name, mail) { editor(ctx, meta, mail, true); }
      });
    }).catch(failed);
  }

  global.RZCompose = {once: once, create: create};
})(window);
