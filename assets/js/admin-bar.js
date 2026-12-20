/* =====================================================================
   admin-bar.js: admin tools on the store, shown only to a signed-in admin
   1. Settings
   2. Connection (loads Supabase if the page has not)
   3. Admin check and message loading
   4. Top bar (dashboard links, sign out)
   5. Customer inbox panel (slide between customers, read every message)
   6. Start-up

   For admins the customer support widget is hidden (see body.is-admin in
   site.css) and this inbox takes its place. Visitors and customers never
   see anything here.
   ===================================================================== */
(function () {
  'use strict';

  /* ---------- 1. Settings ---------- */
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
  var track = null;
  var panel = null;
  var countLabel = null;
  var position = null;
  var messagesButton = null;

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
    return 'Deleted in ' + hours + 'h ' + minutes + 'm';
  }

  /* ---------- 2. Connection ---------- */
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

  /* ---------- 3. Admin check and message loading ---------- */
  async function isAdmin(user) {
    var res = await sb.from('admins').select('user_id').eq('user_id', user.id).maybeSingle();
    return !res.error && Boolean(res.data);
  }

  // Groups live messages by customer, newest customer first.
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
    if (!confirm('Delete this message from ' + (row.email || 'this sender') + '? This cannot be undone.')) return;
    var res = await sb.from('support_messages').delete().eq('id', row.id);
    if (!res.error) refresh();
  }

  /* ---------- 4. Top bar ---------- */
  function renderBar() {
    var bar = document.getElementById('adminBar');
    if (!bar) return;
    bar.replaceChildren();

    bar.appendChild(el('strong', 'admin-title', 'Admin'));
    [
      ['Dashboard', DASHBOARD],
      ['Visitors', DASHBOARD + '#visitors'],
      ['Items', DASHBOARD + '#items'],
      ['Settings', DASHBOARD + '#settings']
    ].forEach(function (pair) {
      var a = el('a', '', pair[0]);
      a.href = pair[1];
      bar.appendChild(a);
    });

    messagesButton = el('button', 'admin-link-btn', 'Customer messages');
    messagesButton.type = 'button';
    messagesButton.setAttribute('aria-controls', 'adminInbox');
    messagesButton.addEventListener('click', function () { setPanelOpen(panel.hidden); });
    bar.appendChild(messagesButton);

    var out = el('button', 'admin-out', 'Sign out');
    out.type = 'button';
    out.addEventListener('click', async function () {
      await sb.auth.signOut();
      document.body.classList.remove('is-admin');
      bar.hidden = true;
      panel.hidden = true;
    });
    bar.appendChild(out);
    bar.hidden = false;
  }

  /* ---------- 5. Customer inbox panel ---------- */
  function buildPanel() {
    panel = el('section', 'ai-panel');
    panel.id = 'adminInbox';
    panel.setAttribute('aria-label', 'Customer messages');
    panel.hidden = true;

    var head = el('header', 'ai-head');
    head.appendChild(el('strong', 'ai-title', 'Customer messages'));
    countLabel = el('span', 'ai-count', '');
    var close = el('button', 'ai-icon', '\u00d7');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close customer messages');
    close.addEventListener('click', function () { setPanelOpen(false); });
    head.append(countLabel, close);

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
    track.setAttribute('aria-label', 'Customers. Swipe, or use the arrows.');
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
    if (messagesButton) messagesButton.setAttribute('aria-expanded', String(open));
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
      track.appendChild(el('p', 'ai-empty', 'No customer messages right now.'));
    } else {
      customers.forEach(function (c) { track.appendChild(buildCard(c, now)); });
    }
    var waiting = waitingCount();
    countLabel.textContent = waiting + ' waiting';
    if (messagesButton) {
      messagesButton.replaceChildren(
        document.createTextNode('Customer messages'),
        el('span', 'admin-count', String(waiting))
      );
    }
    track.scrollLeft = keep;
    updatePosition();
  }

  function buildCard(customer, now) {
    var card = el('article', 'ai-card');
    var head = el('header', 'ai-card-head');
    head.append(el('strong', 'ai-name', customer.name), el('span', 'ai-email', customer.email));

    var open = customer.messages.filter(function (m) { return !m.handled; }).length;
    var count = customer.messages.length + (customer.messages.length === 1 ? ' message' : ' messages');
    var meta = el('p', 'ai-meta', count + ' | ' + open + ' open | Latest ' + formatNY(customer.messages[0].created_at));

    var list = el('div', 'ai-messages');
    customer.messages.slice().reverse().forEach(function (row) { list.appendChild(buildMessage(row, now)); });

    var foot = el('footer', 'ai-card-foot');
    var link = el('a', 'ai-link', 'Open in dashboard');
    link.href = DASHBOARD + '#inbox';
    foot.appendChild(link);

    card.append(head, meta, list, foot);
    return card;
  }

  function buildMessage(row, now) {
    var item = el('div', 'ai-msg' + (row.handled ? ' is-handled' : ''));
    var top = el('div', 'ai-msg-top');
    top.append(el('time', '', formatNY(row.created_at)), el('span', 'ai-state', row.handled ? 'Handled' : 'Open'));

    var text = el('p', 'ai-text', row.message || '');
    var actions = el('div', 'ai-actions');
    actions.appendChild(el('span', 'ai-expiry', timeLeft(row, now)));

    if ((row.message || '').length > LONG_MESSAGE) {
      text.classList.add('is-clamped');
      var more = el('button', 'ai-btn', 'Show full message');
      more.type = 'button';
      more.addEventListener('click', function () {
        var collapsed = text.classList.toggle('is-clamped');
        more.textContent = collapsed ? 'Show full message' : 'Show less';
      });
      actions.appendChild(more);
    }

    var toggle = el('button', 'ai-btn', row.handled ? 'Reopen' : 'Mark handled');
    toggle.type = 'button';
    toggle.addEventListener('click', function () { setHandled(row, !row.handled); });
    var del = el('button', 'ai-btn ai-danger', 'Delete');
    del.type = 'button';
    del.addEventListener('click', function () { removeMessage(row); });
    actions.append(toggle, del);

    item.append(top, text, actions);
    return item;
  }

  /* ---------- 6. Start-up ---------- */
  async function start() {
    if (!configured()) return;
    try {
      await loadSupabase();
      sb = window.supabase.createClient(CONFIG.supabaseUrl, CONFIG.supabaseAnonKey);
      var session = (await sb.auth.getSession()).data.session;
      if (!session || !(await isAdmin(session.user))) return;

      document.body.classList.add('is-admin');
      renderBar();
      buildPanel();
      await refresh();
      setInterval(refresh, REFRESH_MS);
    } catch (err) {
      /* the store works without admin tools */
    }
  }

  start();
})();
