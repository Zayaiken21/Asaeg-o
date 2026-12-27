/* =====================================================================
   support.js
   The floating customer support widget (bottom right by default).

   Structure
     1. Settings        read the store's support options and fill defaults
     2. Channels        build the Email, Call and WhatsApp options
     3. Message form    sends messages to the support_messages table
     4. Panel           open, close and keyboard handling
     5. Start-up        init() is called by store.js once settings load

   Exposed as window.AsaegSupport.init(settings, getClient).
   Settings are saved in the dashboard under "Customer support".
   ===================================================================== */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  // Small helper, same as in store.js.
  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  /* 1. Settings */
  const DEFAULTS = {
    enabled: true,
    side: 'right',
    label: 'Help',
    greeting: 'Have a question about an item or an order? Send us a message.',
    hours: '',
    email: '',
    phone: '',
    whatsapp: '',
    showForm: true
  };

  function normalize(raw) {
    const s = Object.assign({}, DEFAULTS, raw || {});
    s.enabled = s.enabled !== false;
    s.side = s.side === 'left' ? 'left' : 'right';
    s.showForm = s.showForm !== false;
    ['label', 'greeting', 'hours', 'email', 'phone', 'whatsapp'].forEach((key) => {
      s[key] = String(s[key] || '').trim();
    });
    if (!s.label) s.label = DEFAULTS.label;
    return s;
  }

  function hasDirectChannel(s) {
    return Boolean(s.email || s.phone || s.whatsapp);
  }

  /* 2. Channels */
  function channelLink(title, detail, href, external) {
    const link = make('a', 'support-channel');
    link.href = href;
    if (external) {
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    }
    link.append(make('span', 'support-channel-title', title), make('span', 'support-channel-detail', detail));
    // One readable label for the link, used by screen readers and the visitor log.
    link.setAttribute('aria-label', title + ' ' + detail);
    return link;
  }

  // Shows US numbers consistently in professional format: +1 (347) 231-7221.
  // Other international formats are shown cleanly as entered.
  function formatPhone(raw) {
    const digits = String(raw || '').replace(/\D/g, '');
    if (digits.length === 10) return '+1 (' + digits.slice(0, 3) + ') ' + digits.slice(3, 6) + '-' + digits.slice(6);
    if (digits.length === 11 && digits[0] === '1') {
      return '+1 (' + digits.slice(1, 4) + ') ' + digits.slice(4, 7) + '-' + digits.slice(7);
    }
    return raw;
  }

  function phoneHref(raw) {
    const digits = String(raw || '').replace(/\D/g, '');
    if (digits.length === 10) return 'tel:+1' + digits;
    if (digits.length === 11 && digits[0] === '1') return 'tel:+' + digits;
    return 'tel:' + String(raw || '').replace(/[^\d+]/g, '');
  }

  function buildChannels(s) {
    const list = $('supportChannels');
    list.replaceChildren();
    if (s.email) {
      list.appendChild(channelLink('Email', s.email, 'mailto:' + s.email));
    }
    if (s.phone) {
      list.appendChild(channelLink('Call', formatPhone(s.phone), phoneHref(s.phone)));
    }
    if (s.whatsapp) {
      const digits = s.whatsapp.replace(/\D/g, '');
      if (digits) list.appendChild(channelLink('WhatsApp', 'Chat with us', 'https://wa.me/' + digits, true));
    }
    $('supportFormToggle').hidden = !s.showForm;
  }

  /* 3. Message form */
  function setStatus(text, isError) {
    const status = $('supportStatus');
    status.textContent = text;
    status.classList.toggle('err', Boolean(isError));
  }

  function setupForm(getClient) {
    const form = $('supportForm');
    const toggle = $('supportFormToggle');

    toggle.addEventListener('click', () => {
      const opening = form.hidden;
      form.hidden = !opening;
      toggle.setAttribute('aria-expanded', String(opening));
      toggle.textContent = opening ? 'Hide the form' : 'Send us a message';
      if (opening) $('supportName').focus();
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();

      // Honeypot: people never see this field, so a filled value means a bot.
      if (form.elements.namedItem('website').value) {
        form.reset();
        setStatus('Thank you. Your message was sent.');
        return;
      }

      const sendButton = $('supportSend');
      const record = {
        name: $('supportName').value.trim(),
        email: $('supportEmail').value.trim(),
        message: $('supportMessage').value.trim(),
        page_url: location.href.slice(0, 500),
        forward_email: Boolean($('supportForwardEmail').checked)
      };

      sendButton.disabled = true;
      setStatus('Sending...');
      try {
        const c = await getClient();
        if (!c) throw new Error('not-configured');
        const { error } = await c.from('support_messages').insert(record);
        if (error) throw error;
        if (window.AsaegAnalytics) window.AsaegAnalytics.track('support', 'message sent');
        form.reset();
        setStatus(record.forward_email
          ? 'Thank you. Your message was sent. We will reply by email and send a copy to you.'
          : 'Thank you. Your message was sent. We will reply by email.');
      } catch (err) {
        const message = err.message === 'not-configured'
          ? 'Messages are not available yet. Please use email or phone.'
          : 'Your message could not be sent. Please try again, or use email or phone.';
        setStatus(message, true);
      } finally {
        sendButton.disabled = false;
      }
    });
  }

  /* 4. Panel */
  let fab = null;
  let panel = null;

  function setOpen(open) {
    panel.hidden = !open;
    fab.setAttribute('aria-expanded', String(open));
    if (open) {
      const first = panel.querySelector('a, button, input');
      if (first) first.focus();
    } else {
      fab.focus();
    }
  }

  function bindPanel() {
    fab = $('supportFab');
    panel = $('supportPanel');
    fab.addEventListener('click', () => setOpen(panel.hidden));
    $('supportClose').addEventListener('click', () => setOpen(false));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !panel.hidden) setOpen(false);
    });
  }

  /* 5. Start-up */
  function init(rawSettings, getClient) {
    const s = normalize(rawSettings);
    const root = $('support');

    if (!s.enabled) {
      root.hidden = true;
      return;
    }

    // If nothing else is set up, the message form is the way to reach you.
    if (!hasDirectChannel(s)) s.showForm = true;

    root.dataset.side = s.side;
    $('supportLabel').textContent = s.label;
    $('supportGreeting').textContent = s.greeting;
    $('supportHours').textContent = s.hours;
    $('supportHours').hidden = !s.hours;

    buildChannels(s);
    setupForm(getClient);
    bindPanel();
    root.hidden = false;
  }

  window.AsaegSupport = { init: init };
})();
