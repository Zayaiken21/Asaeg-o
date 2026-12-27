/* =====================================================================
   admin-bar.js: on-store admin customer inbox drawer
   Shown only to signed-in admins. Replaces confirm() with inline action
   confirmation so deletes work cleanly inside embedded previews.
   ===================================================================== */
(function () {
  'use strict';

  var CONFIG = window.ASAEG_CONFIG || {};
  var DASHBOARD = 'dashboard.html';
  var INBOX_LIMIT = 100;
  var REFRESH_MS = 60000;
  var LONG_MESSAGE = 160;
  var NY_ZONE = 'America/New_York';
  var stampFormat = new Intl.DateTimeFormat('en-US', {
    timeZone: NY_ZONE, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short'
  });

  var sb = null;
  var customers = [];
  var launcher = null;
  var panel = null;
  var track = null;
  var countLabel = null;
  var position = null;

  function configured() {
    var text = String(CONFIG.supabaseUrl || '') + String(CONFIG.supabaseAnonKey || '');
    return Boolean(CONFIG.supabaseUrl && CONFIG.supabaseAnonKey) && text.indexOf('YOUR-') === -1;
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function formatNY(value) {
    var d = new Date(value);
    return isNaN(d) ? '' : stampFormat.format(d);
  }

  function isLive(row, now) {
    return row.forward_email === true || new Date(row.expires_at) > now;
  }

  function timeLeft(row, now) {
    if (row.forward_email) return 'Email copy requested';
    var ms = new Date(row.expires_at) - now;
    if (ms <= 0) return 'Expired';
    var hours = Math.floor(ms / 3600000);
    var minutes = Math.floor((ms % 3600000) / 60000);
    return 'Auto-deletes in ' + hours + 'h ' + minutes + 'm';
  }

  function loadSupabase() {
    if (window.supabase) return Promise.resolve();
    return new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.src = CONFIG.supabaseCdn;
      script.onload = resolve;
      script.onerror = reject;
      document.head.appendChild(script);
    });
  }

  async function isAdmin(user) {
    var res = await sb.from('admins').select('user_id').eq('user_id', user.id).maybeSingle();
    return !res.error && Boolean(res.data);
  }

  function groupCustomers(rows) {
    var map = {};
    var order = [];
    rows.forEach(function (row) {
      var key = String(row.email || '').trim().toLowerCase() || String(row.id);
      if (!map[key]) {
        map[key] = { key: key, name: row.name || 'Customer', email: row.email || '', messages: [] };
        order.push(key);
      }
      map[key].messages.push(row);
    });
    return order.map(function (key) { return map[key]; });
  }

  async function refresh() {
    if (!sb) return;
    var res = await sb.from('support_messages')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(INBOX_LIMIT);
    if (res.error) return;
    var now = new Date();
    customers = groupCustomers(res.data.filter(function (row) { return isLive(row, now); }));
    renderCards(now);
  }

  async function setHandled(row, handled) {
    var res = await sb.from('support_messages').update({ handled: handled }).eq('id', row.id);
    if (!res.error) refresh();
  }

  async function removeMessage(row) {
    var res = await sb.from('support_messages').delete().eq('id', row.id);
    if (!res.error) refresh();
  }

  function buildPanel() {
    launcher = el('button', 'ai-launch');
    launcher.type = 'button';
    launcher.setAttribute('aria-controls', 'adminInbox');
    launcher.setAttribute('aria-expanded', 'false');
    launcher.addEventListener('click', function () { setPanelOpen(panel.hidden); });
    document.body.appendChild(launcher);

    panel = el('section', 'ai-panel');
    panel.id = 'adminInbox';
    panel.setAttribute('aria-label', 'Customer inbox');
    panel.hidden = true;

    var head = el('header', 'ai-head');
    head.appendChild(el('strong', 'ai-title', 'Admin Inbox'));
    countLabel = el('span', 'ai-count', '');

    var dash = el('a', 'ai-head-link', 'Dashboard');
    dash.href = DASHBOARD;

    var close = el('button', 'ai-icon', '\u00d7');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close inbox');
    close.addEventListener('click', function () { setPanelOpen(false); });
    head.append(countLabel, dash, close);

    var nav = el('div', 'ai-nav');
    var prev = el('button', 'ai-arrow', '\u2039');
    prev.type = 'button';
    prev.setAttribute('aria-label', 'Previous customer');
    prev.addEventListener('click', function () { slide(-1); });
    position = el('span', 'ai-pos', '');
    var next = el('button', 'ai-arrow', '\u203a');
    next.type = 'button';
    next.setAttribute('aria-label', 'Next customer');
    next.addEventListener('click', function () { slide(1); });
    nav.append(prev, position, next);

    track = el('div', 'ai-track');
    track.tabIndex = 0;
    track.addEventListener('scroll', updatePosition, { passive: true });
    track.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowRight') slide(1);
      if (e.key === 'ArrowLeft') slide(-1);
    });

    panel.append(head, nav, track);
    document.body.appendChild(panel);
  }

  function setPanelOpen(open) {
    panel.hidden = !open;
    launcher.setAttribute('aria-expanded', String(open));
    if (open) track.focus({ preventScroll: true });
  }

  function slide(direction) {
    track.scrollBy({ left: direction * track.clientWidth, behavior: 'smooth' });
  }

  function updatePosition() {
    var total = customers.length;
    var index = track.clientWidth ? Math.round(track.scrollLeft / track.clientWidth) : 0;
    position.textContent = total ? (index + 1) + ' of ' + total : '0 of 0';
  }

  function waitingCount() {
    return customers.filter(function (c) {
      return c.messages.some(function (m) { return !m.handled; });
    }).length;
  }

  function renderCards(now) {
    var keep = track.scrollLeft;
    track.replaceChildren();
    if (!customers.length) {
      track.appendChild(el('p', 'ai-empty', 'No open customer messages right now.'));
    } else {
      customers.forEach(function (c) { track.appendChild(buildCard(c, now)); });
    }

    var waiting = waitingCount();
    var tone = waiting > 0 ? 'good' : 'bad';
    countLabel.textContent = waiting + ' open';
    launcher.replaceChildren(
      document.createTextNode('Inbox'),
      el('span', 'ai-launch-count ' + tone, String(waiting))
    );
    track.scrollLeft = keep;
    updatePosition();
  }

  function buildCard(customer, now) {
    var card = el('article', 'ai-card');
    var head = el('header', 'ai-card-head');
    head.append(el('strong', 'ai-name', customer.name), el('span', 'ai-email', customer.email));

    var open = customer.messages.filter(function (m) { return !m.handled; }).length;
    var count = customer.messages.length + (customer.messages.length === 1 ? ' message' : ' messages');
    var meta = el('p', 'ai-meta', count + ' · ' + open + ' open · ' + formatNY(customer.messages[0].created_at));

    var list = el('div', 'ai-messages');
    customer.messages.slice().reverse().forEach(function (row) { list.appendChild(buildMessage(row, now)); });

    card.append(head, meta, list);
    return card;
  }

  function buildMessage(row, now) {
    var item = el('div', 'ai-msg' + (row.handled ? ' is-handled' : ''));
    var top = el('div', 'ai-msg-top');
    top.append(el('time', '', formatNY(row.created_at)), el('span', 'ai-state', row.handled ? 'Handled' : 'Open'));

    var rawMsg = String(row.message || '');
    var isOrder = rawMsg.indexOf('[ORDER] ') === 0;
    var isPing = rawMsg.indexOf('[NEWSLETTER_SIGNUP]') === 0;
    var isAgent = rawMsg.indexOf('[LIVE_AGENT]') === 0;
    var labelText = rawMsg;
    var footText = timeLeft(row, now);
    if (isOrder) {
      try {
        var o = JSON.parse(rawMsg.slice(8));
        labelText = 'Order ' + (o.orderId || '') + ': ' + (o.qty || 1) + '× ' + (o.title || 'Item') + ' — $' + (Number(o.total) || 0).toFixed(2);
      } catch (_) {
        labelText = 'New storefront order';
      }
      footText = 'Open Dashboard → Orders';
    } else if (isPing) {
      labelText = 'Newsletter signup — send 15% partner promo code.';
      footText = 'Promo code ping';
    } else if (isAgent) {
      labelText = rawMsg.slice(12).trim();
      footText = 'Live agent request';
    }
    var text = el('p', 'ai-text', labelText);
    var actions = el('div', 'ai-actions');
    actions.appendChild(el('span', 'ai-expiry', footText));

    if ((row.message || '').length > LONG_MESSAGE) {
      text.classList.add('is-clamped');
      var more = el('button', 'ai-btn', 'More');
      more.type = 'button';
      more.addEventListener('click', function () {
        var collapsed = text.classList.toggle('is-clamped');
        more.textContent = collapsed ? 'More' : 'Less';
      });
      actions.appendChild(more);
    }

    var toggle = el('button', 'ai-btn', row.handled ? 'Reopen' : 'Done');
    toggle.type = 'button';
    toggle.addEventListener('click', function () { setHandled(row, !row.handled); });

    var del = el('button', 'ai-btn ai-danger', 'Delete');
    del.type = 'button';
    var armed = false;
    del.addEventListener('click', function () {
      if (!armed) {
        armed = true;
        del.textContent = 'Confirm?';
        setTimeout(function () { armed = false; del.textContent = 'Delete'; }, 4000);
        return;
      }
      removeMessage(row);
    });

    actions.append(toggle, del);
    item.append(top, text, actions);
    return item;
  }

  function addDashboardLink() {
    var nav = document.querySelector('.site-nav');
    if (!nav || document.getElementById('adminNavLink')) return;
    var link = el('a', 'admin-nav-link', 'Dashboard');
    link.id = 'adminNavLink';
    link.href = DASHBOARD;
    nav.appendChild(link);
  }

  var adminActive = false;
  var timer = null;

  async function applyAdmin(session) {
    if (adminActive || !session) return;
    try {
      if (!(await isAdmin(session.user))) return;
      adminActive = true;
      document.body.classList.add('is-admin');
      addDashboardLink();
      if (!launcher) buildPanel();
      await refresh();
      timer = setInterval(refresh, REFRESH_MS);
    } catch (err) {
      /* storefront remains unaffected */
    }
  }

  function teardown() {
    adminActive = false;
    if (timer) clearInterval(timer);
    timer = null;
    document.body.classList.remove('is-admin');
    var link = document.getElementById('adminNavLink');
    if (link) link.remove();
    if (launcher) launcher.remove();
    if (panel) panel.remove();
    launcher = null;
    panel = null;
    customers = [];
  }

  async function start() {
    if (!configured()) return;
    try {
      await loadSupabase();
      sb = window.AsaegSupabase || window.supabase.createClient(CONFIG.supabaseUrl, CONFIG.supabaseAnonKey);
      window.AsaegSupabase = sb;
      sb.auth.onAuthStateChange(function (event, session) {
        if (event === 'SIGNED_IN' || event === 'INITIAL_SESSION') setTimeout(function () { applyAdmin(session); }, 0);
        if (event === 'SIGNED_OUT') teardown();
      });
    } catch (err) {
      /* ignore */
    }
  }

  start();
})();
