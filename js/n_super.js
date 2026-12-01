// Panel superadmina (/admin/super, super_ui.go): organizacje - jeden
// formularz do dodawania i zmiany, otwierany przyciskiem albo kliknięciem w wiersz.
(function () {
  'use strict';

  var form = document.getElementById('org-form');
  if (!form) return;
  var FIELDS = ['organization', 'url', 'email', 'alt_email', 'phone', 'name', 'surname'];
  var pass = form.elements.password;
  var msg = form.querySelector('.msg');
  var id = 0;

  var loginAs = document.getElementById('o-login-as');

  function setMode(edit) {
    form.querySelectorAll('[data-new]').forEach(function (el) {
      el.textContent = edit ? el.dataset.edit : el.dataset.new;
    });
    loginAs.hidden = !edit;
  }

  // "zaloguj się jako" - panel tej organizacji, powrót paskiem na górze
  loginAs.addEventListener('click', function () {
    if (!id) return;
    loginAs.disabled = true;
    RZ.postJSON('/api/super/orgs/' + id + '/login', {})
      .then(function (res) { location.href = res.next || '/admin'; })
      .catch(function (err) {
        loginAs.disabled = false;
        msg.textContent = err.message;
        msg.classList.add('bad');
      });
  });

  function open(row) {
    id = row ? Number(row.dataset.id) : 0;
    FIELDS.forEach(function (f) { form.elements[f].value = row ? (row.dataset[f] || '') : ''; });
    pass.value = '';
    msg.textContent = '';
    msg.classList.remove('bad');
    setMode(!!row);
    document.querySelectorAll('.orgs .row.on').forEach(function (r) { r.classList.remove('on'); });
    if (row) row.classList.add('on');
    form.hidden = false;
    form.scrollIntoView({block: 'nearest', behavior: 'smooth'});
    form.elements.organization.focus();
  }

  function close() {
    form.hidden = true;
    id = 0;
    document.querySelectorAll('.orgs .row.on').forEach(function (r) { r.classList.remove('on'); });
  }

  // hasło do przekazania organizacji: 12 znaków bez mylących (0/O, 1/l/I)
  function generate() {
    var chars = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    var buf = new Uint32Array(12);
    crypto.getRandomValues(buf);
    var s = '';
    for (var i = 0; i < buf.length; i++) s += chars[buf[i] % chars.length];
    pass.value = s;
    pass.select();
  }

  document.getElementById('new-org').addEventListener('click', function () { open(null); });
  document.querySelectorAll('.orgs a.row').forEach(function (row) {
    row.addEventListener('click', function (e) { e.preventDefault(); open(row); });
  });
  document.getElementById('o-cancel').addEventListener('click', close);
  document.getElementById('o-generate').addEventListener('click', generate);

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    msg.classList.remove('bad');
    msg.textContent = '';
    var data = {password: pass.value};
    FIELDS.forEach(function (f) { data[f] = form.elements[f].value; });
    RZ.postJSON(id ? '/api/super/orgs/' + id : '/api/super/orgs', data)
      .then(function () {
        location.reload();
      })
      .catch(function (err) {
        btn.disabled = false;
        msg.textContent = err.message;
        msg.classList.add('bad');
        if (err.field && form.elements[err.field]) form.elements[err.field].focus();
      });
  });
})();
