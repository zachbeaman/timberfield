// Contact form front end: client-side checks (for convenience only; the server
// re-validates everything), Cloudflare Turnstile, and submission to /api/contact.
// No API keys live here. The Turnstile *site* key is public and is fetched
// from /api/form-config so the same file works on every site.
(function () {
  'use strict';

  var form = document.getElementById('tf-contact-form');
  if (!form) return;

  var ENDPOINT = form.getAttribute('data-endpoint') || '/api/contact';
  var CONFIG_ENDPOINT = form.getAttribute('data-config-endpoint') || '/api/form-config';
  var fallbackEmail = form.getAttribute('data-fallback-email') || '';

  var wrap = document.getElementById('tf-form-wrap');
  var alertBox = document.getElementById('tf-alert');
  var success = document.getElementById('tf-success');
  var successMsg = document.getElementById('tf-success-msg');
  var submitBtn = document.getElementById('tf-submit');
  var submitLabel = document.getElementById('tf-submit-label');
  var message = document.getElementById('f-message');
  var counter = document.getElementById('tf-count');
  var turnstileEl = document.getElementById('tf-turnstile');
  var turnstileErr = document.getElementById('e-turnstile');

  var startedAt = Date.now();
  var turnstileToken = '';
  var widgetId = null;
  var sending = false;

  var EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;

  // ---------- Helpers ----------
  function setFieldError(name, msg) {
    var input = form.elements[name];
    var el = document.getElementById('e-' + name);
    if (el) el.textContent = msg || '';
    if (input) {
      if (msg) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    }
  }

  function clearErrors() {
    ['name', 'email', 'phone', 'location', 'service', 'message'].forEach(function (n) { setFieldError(n, ''); });
    turnstileErr.textContent = '';
    hideAlert();
  }

  function showAlert(text, withFallback) {
    alertBox.textContent = text;
    if (withFallback && fallbackEmail) {
      alertBox.appendChild(document.createTextNode(' You can also email us at '));
      var a = document.createElement('a');
      a.href = 'mailto:' + fallbackEmail;
      a.textContent = fallbackEmail;
      alertBox.appendChild(a);
      alertBox.appendChild(document.createTextNode('.'));
    }
    alertBox.classList.add('show');
    alertBox.focus();
  }

  function hideAlert() {
    alertBox.classList.remove('show');
    alertBox.textContent = '';
  }

  function setSending(on) {
    sending = on;
    submitBtn.disabled = on;
    submitBtn.classList.toggle('is-sending', on);
    submitLabel.textContent = on ? 'Sending…' : 'Send Request';
  }

  function resetTurnstile() {
    turnstileToken = '';
    if (window.turnstile && widgetId !== null) {
      try { window.turnstile.reset(widgetId); } catch (e) { /* ignore */ }
    }
  }

  function focusFirstError() {
    var first = form.querySelector('[aria-invalid="true"]');
    if (first) first.focus();
  }

  // ---------- Character counter ----------
  function updateCount() {
    counter.textContent = message.value.length + ' / 5000';
  }
  message.addEventListener('input', updateCount);
  updateCount();

  // Clear a field's error as soon as the visitor edits it.
  form.addEventListener('input', function (e) {
    if (e.target && e.target.name && e.target.getAttribute('aria-invalid') === 'true') setFieldError(e.target.name, '');
  });

  // ---------- Client-side checks (server checks again) ----------
  function validate(values) {
    var errors = {};
    if (values.name.trim().length < 2) errors.name = 'Please enter your name.';
    if (!values.email.trim()) errors.email = 'Please enter your email address.';
    else if (!EMAIL_RE.test(values.email.trim())) errors.email = 'Please enter a valid email address.';
    if (values.phone.trim() && (values.phone.replace(/\D/g, '').length < 7 || !/^[0-9+().\-\s]+$/.test(values.phone.trim()))) {
      errors.phone = 'Please enter a valid phone number, or leave it blank.';
    }
    var msg = values.message.trim();
    if (!msg) errors.message = 'Please tell us a little about your project.';
    else if (msg.length < 10) errors.message = 'Please add a little more detail (at least 10 characters).';
    return errors;
  }

  // ---------- Turnstile ----------
  function renderTurnstile(siteKey) {
    if (!window.turnstile || !siteKey) return;
    widgetId = window.turnstile.render(turnstileEl, {
      sitekey: siteKey,
      action: 'contact',
      theme: 'light',
      callback: function (token) { turnstileToken = token; turnstileErr.textContent = ''; },
      'expired-callback': function () { turnstileToken = ''; },
      'error-callback': function () {
        turnstileToken = '';
        turnstileErr.textContent = 'The security check could not load. Please refresh the page and try again.';
        return true;
      },
    });
  }

  function loadTurnstile() {
    fetch(CONFIG_ENDPOINT, { headers: { Accept: 'application/json' } })
      .then(function (r) { return r.ok ? r.json() : {}; })
      .then(function (cfg) {
        var siteKey = cfg && cfg.turnstileSiteKey;
        if (!siteKey) throw new Error('missing site key');
        window.__tfTurnstileReady = function () { renderTurnstile(siteKey); };
        var s = document.createElement('script');
        s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=__tfTurnstileReady';
        s.async = true;
        s.defer = true;
        s.onerror = function () {
          turnstileErr.textContent = 'The security check could not load. Please check your connection or disable content blockers for this page.';
        };
        document.head.appendChild(s);
      })
      .catch(function () {
        turnstileErr.textContent = 'The form is temporarily unavailable.';
        if (fallbackEmail) turnstileErr.textContent += ' Please email us at ' + fallbackEmail + '.';
      });
  }
  loadTurnstile();

  // ---------- Submit ----------
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (sending) return;
    clearErrors();

    var values = {
      name: form.elements.name.value,
      email: form.elements.email.value,
      phone: form.elements.phone.value,
      location: form.elements.location.value,
      service: form.elements.service.value,
      message: form.elements.message.value,
    };

    var errors = validate(values);
    Object.keys(errors).forEach(function (k) { setFieldError(k, errors[k]); });
    if (!turnstileToken) {
      turnstileErr.textContent = 'Please complete the security check above the button.';
    }
    if (Object.keys(errors).length || !turnstileToken) {
      showAlert('Please check the highlighted fields and try again.');
      focusFirstError();
      return;
    }

    setSending(true);

    var payload = {
      name: values.name,
      email: values.email,
      phone: values.phone,
      location: values.location,
      service: values.service,
      message: values.message,
      website: form.elements.website.value, // honeypot
      startedAt: startedAt,
      turnstileToken: turnstileToken,
    };

    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, 20000) : null;

    fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
      signal: controller ? controller.signal : undefined,
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) { return { status: res.status, data: data || {} }; });
      })
      .then(function (r) {
        if (r.status === 200 && r.data.ok) {
          successMsg.textContent = r.data.message || "Thanks — your request has been sent. We'll be in touch soon.";
          wrap.style.display = 'none';
          success.classList.add('show');
          success.focus();
          window.scrollTo({ top: success.getBoundingClientRect().top + window.pageYOffset - 120, behavior: 'smooth' });
          return;
        }
        // Tokens are single-use, so get a fresh one before any retry.
        resetTurnstile();
        if (r.status === 422 && r.data.fields) {
          Object.keys(r.data.fields).forEach(function (k) { setFieldError(k, r.data.fields[k]); });
          showAlert(r.data.message || 'Please check the highlighted fields and try again.');
          focusFirstError();
        } else if (r.data.code === 'turnstile') {
          turnstileErr.textContent = 'Please complete the security check again.';
          showAlert(r.data.message);
        } else {
          showAlert(r.data.message || 'Sorry, something went wrong and your request was not sent. Please try again.', r.status >= 500 || r.status === 429);
        }
      })
      .catch(function () {
        resetTurnstile();
        showAlert('We couldn’t reach the server, so your request was not sent. Please check your connection and try again.', true);
      })
      .then(function () {
        if (timer) clearTimeout(timer);
        setSending(false);
      });
  });
})();
