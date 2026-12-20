/* =====================================================================
   dashboard.js: admin sign-in and store manager
   1. Setup and helpers
   2. Views and admin check
   3. Sign in and sign out
   4. Store settings (text and featured items)
   5. Customer support settings
   6. Customer messages inbox (admins only, one thread per customer)
   7. Items (add, edit, delete, photos)
   8. Visitors (analytics, New York time)
   9. Start-up
   Requires: config.js (window.ASAEG_CONFIG), Supabase JS, dashboard.html IDs
   ===================================================================== */
(function () {
  'use strict';

  /* ---------- 1. Setup and helpers ---------- */
  var CONFIG = window.ASAEG_CONFIG || {};
  var sb = window.supabase.createClient(CONFIG.supabaseUrl, CONFIG.supabaseAnonKey);
  var BUCKET = CONFIG.productImageBucket || 'product-images';

  var SETTING_FIELDS = ['name', 'siteUrl', 'currency', 'contactEmail', 'paypalBusiness',
    'description', 'heroEyebrow', 'heroTitle', 'heroLead', 'storyBody1', 'shippingPolicy', 'returnPolicy'];

  var INBOX_LIMIT = 100;
  var INBOX_REFRESH_MS = 60000;

  function $(id) { return document.getElementById(id); }

  function setMsg(id, text, isError) {
    var el = $(id);
    el.textContent = text;
    el.classList.toggle('err', Boolean(isError));
  }

  function toBool(v, fallback) {
    if (v === true || v === 'true') return true;
    if (v === false || v === 'false') return false;
    return fallback;
  }

  function cell(text, className) {
    var td = document.createElement('td');
    td.textContent = text || '';
    if (className) td.className = className;
    return td;
  }

  /* ---------- 2. Views and admin check ---------- */
  function show(view) {
    $('loginView').classList.toggle('hidden', view !== 'login');
    $('adminView').classList.toggle('hidden', view !== 'admin');
    $('logout').classList.toggle('hidden', view !== 'admin');
    $('dashNav').classList.toggle('hidden', view !== 'admin');
  }

  // Links such as dashboard.html#visitors are followed before the admin
  // sections exist, so jump to the section again once they are shown.
  function scrollToHash() {
    var id = decodeURIComponent(location.hash.slice(1));
    var target = id && document.getElementById(id);
    if (target) target.scrollIntoView({ block: 'start' });
  }

  function isAdminView() {
    return !$('adminView').classList.contains('hidden');
  }

  async function isAdmin(user) {
    var res = await sb.from('admins').select('user_id').eq('user_id', user.id).maybeSingle();
    return !res.error && Boolean(res.data);
  }

  var entering = false;

  // Shows the admin tools when the signed-in account is an admin. A guard stops
  // the sign-in form and the auth listener from loading the data twice.
  async function enterIfAdmin() {
    if (entering) return;
    entering = true;
    try {
      var session = (await sb.auth.getSession()).data.session;
      if (session && await isAdmin(session.user)) {
        show('admin');
        scrollToHash();
        await Promise.all([loadSettings(), loadMessages(), loadRows(), loadVisitors()]);
        scrollToHash();
      } else {
        if (session) await sb.auth.signOut();
        show('login');
      }
    } finally {
      entering = false;
    }
  }

  /* ---------- 3. Sign in and sign out ---------- */
  $('loginForm').addEventListener('submit', async function (e) {
    e.preventDefault();
    $('loginBtn').disabled = true;
    setMsg('loginMsg', 'Signing in...', false);
    var res = await sb.auth.signInWithPassword({ email: $('email').value.trim(), password: $('password').value });
    $('password').value = '';
    $('loginBtn').disabled = false;
    if (res.error || !res.data.user || !(await isAdmin(res.data.user))) {
      await sb.auth.signOut();
      setMsg('loginMsg', 'Sign-in failed, or this account is not an admin.', true);
      return;
    }
    setMsg('loginMsg', '', false);
    enterIfAdmin();
  });

  $('logout').addEventListener('click', async function () {
    await sb.auth.signOut();
    show('login');
  });

  /* ---------- 4. Store settings ---------- */
  async function loadSettings() {
    var res = await sb.from('store_settings').select('settings').eq('id', 1).maybeSingle();
    if (res.error) { setMsg('settingsMsg', 'Could not load settings: ' + res.error.message, true); return; }
    var s = (res.data && res.data.settings) || {};
    SETTING_FIELDS.forEach(function (k) { $('s_' + k).value = s[k] || ''; });
    $('s_featured').value = Array.isArray(s.featured) ? s.featured.join(', ') : '';
    fillSupport(s.support || {});
  }

  function readSettings() {
    var settings = {};
    SETTING_FIELDS.forEach(function (k) { settings[k] = $('s_' + k).value.trim(); });
    settings.featured = $('s_featured').value.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    settings.support = readSupport();
    return settings;
  }

  $('settingsForm').addEventListener('submit', async function (e) {
    e.preventDefault();
    $('settingsSave').disabled = true;
    var res = await sb.from('store_settings').upsert({
      id: 1,
      settings: readSettings(),
      updated_at: new Date().toISOString()
    });
    $('settingsSave').disabled = false;
    setMsg('settingsMsg', res.error ? 'Save failed: ' + res.error.message : 'Settings saved. The store updates on the next visit.', Boolean(res.error));
  });

  /* ---------- 5. Customer support settings ---------- */
  function fillSupport(sp) {
    $('sp_enabled').value = String(toBool(sp.enabled, true));
    $('sp_side').value = sp.side === 'left' ? 'left' : 'right';
    $('sp_label').value = sp.label || '';
    $('sp_greeting').value = sp.greeting || '';
    $('sp_hours').value = sp.hours || '';
    $('sp_email').value = sp.email || '';
    $('sp_phone').value = sp.phone || '';
    $('sp_whatsapp').value = sp.whatsapp || '';
    $('sp_showForm').value = String(toBool(sp.showForm, true));
  }

  function readSupport() {
    var whatsapp = $('sp_whatsapp').value.replace(/[^0-9]/g, '');
    return {
      enabled: $('sp_enabled').value === 'true',
      side: $('sp_side').value === 'left' ? 'left' : 'right',
      label: $('sp_label').value.trim(),
      greeting: $('sp_greeting').value.trim(),
      hours: $('sp_hours').value.trim(),
      email: $('sp_email').value.trim(),
      phone: $('sp_phone').value.trim(),
      whatsapp: whatsapp,
      showForm: $('sp_showForm').value === 'true'
    };
  }

  /* ---------- 6. Customer messages inbox (admins only) ----------
     Each customer is one thread, so you see every conversation side by side.
     This is a read-and-manage view: there is no reply box here. Replies go
     out from your own email. Visitors' messages are kept for 24 hours unless
     the sender asked for an email copy. */
  var threads = {};
  var activeKey = null;

  function threadKey(row) {
    return String(row.email || '').trim().toLowerCase() || String(row.id);
  }

  // Input rows arrive newest first, so each thread's messages stay newest first.
  function groupThreads(rows) {
    var map = {};
    rows.forEach(function (row) {
      var key = threadKey(row);
      if (!map[key]) map[key] = { key: key, name: row.name || 'Customer', email: row.email || '', messages: [] };
      map[key].messages.push(row);
    });
    return map;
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

  async function loadMessages() {
    var res = await sb.from('support_messages')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(INBOX_LIMIT);
    if (res.error) { setMsg('msgsMsg', 'Could not load messages: ' + res.error.message, true); return; }

    var now = new Date();
    threads = groupThreads(res.data.filter(function (row) { return isLive(row, now); }));
    var keys = Object.keys(threads);
    if (!keys.length) activeKey = null;
    else if (!activeKey || !threads[activeKey]) activeKey = keys[0];

    setMsg('msgsMsg', keys.length ? '' : 'No customer messages right now.', false);
    renderThreads(now);
    renderThread(now);
  }

  function renderThreads(now) {
    var list = $('threads');
    list.replaceChildren();
    Object.keys(threads).forEach(function (key) {
      var t = threads[key];
      var latest = t.messages[0];
      var open = t.messages.filter(function (m) { return !m.handled; }).length;
      var count = t.messages.length + (t.messages.length === 1 ? ' message' : ' messages');

      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'thread-btn';
      btn.setAttribute('aria-pressed', String(key === activeKey));

      var name = document.createElement('span');
      name.className = 'thread-name';
      name.textContent = t.name;
      var meta = document.createElement('span');
      meta.className = 'thread-meta';
      meta.textContent = [t.email, count, open + ' open', timeLeft(latest, now)].filter(Boolean).join(' | ');

      btn.append(name, meta);
      btn.addEventListener('click', function () {
        activeKey = key;
        var current = new Date();
        renderThreads(current);
        renderThread(current);
      });
      var li = document.createElement('li');
      li.appendChild(btn);
      list.appendChild(li);
    });
  }

  function renderThread(now) {
    var chat = $('messages');
    chat.replaceChildren();
    var t = threads[activeKey];
    if (!t) {
      $('threadTitle').textContent = 'No conversation selected';
      $('threadMeta').textContent = '';
      return;
    }
    $('threadTitle').textContent = t.name;
    $('threadMeta').textContent = t.email + ' | Oldest first | Reply from your own email';
    t.messages.slice().reverse().forEach(function (row) { chat.appendChild(buildBubble(row, now)); });
    chat.scrollTop = chat.scrollHeight;
  }

  function buildBubble(row, now) {
    var item = document.createElement('article');
    item.className = 'bubble' + (row.handled ? ' is-handled' : '');

    var head = document.createElement('header');
    head.className = 'bubble-head';
    var when = document.createElement('time');
    when.dateTime = row.created_at;
    when.textContent = formatNY(row.created_at);
    var status = document.createElement('span');
    status.className = 'bubble-status';
    status.textContent = row.handled ? 'Handled' : 'Open';
    head.append(when, status);

    var body = document.createElement('p');
    body.className = 'bubble-text';
    body.textContent = row.message || '';

    var foot = document.createElement('footer');
    foot.className = 'bubble-foot';
    var details = document.createElement('span');
    details.className = 'bubble-details';
    details.textContent = timeLeft(row, now) + (row.page_url ? ' | from a store page' : '');
    var toggle = Object.assign(document.createElement('button'), {
      type: 'button', className: 'ghost', textContent: row.handled ? 'Reopen' : 'Mark handled'
    });
    toggle.addEventListener('click', function () { setHandled(row, !row.handled); });
    var del = Object.assign(document.createElement('button'), { type: 'button', className: 'danger', textContent: 'Delete' });
    del.addEventListener('click', function () { removeMessage(row); });

    // Long messages start collapsed to three lines, with a button to show the rest.
    var moreBtn = null;
    if ((row.message || '').length > 160) {
      body.classList.add('is-clamped');
      moreBtn = Object.assign(document.createElement('button'), {
        type: 'button', className: 'ghost', textContent: 'Show full message'
      });
      moreBtn.addEventListener('click', function () {
        var collapsed = body.classList.toggle('is-clamped');
        moreBtn.textContent = collapsed ? 'Show full message' : 'Show less';
      });
    }

    foot.append(details);
    if (moreBtn) foot.append(moreBtn);
    foot.append(toggle, del);
    item.append(head, body, foot);
    return item;
  }

  async function setHandled(row, handled) {
    var res = await sb.from('support_messages').update({ handled: handled }).eq('id', row.id);
    if (res.error) { setMsg('msgsMsg', 'Update failed: ' + res.error.message, true); return; }
    loadMessages();
  }

  async function removeMessage(row) {
    if (!confirm('Delete this message from ' + (row.email || 'this sender') + '? This cannot be undone.')) return;
    var res = await sb.from('support_messages').delete().eq('id', row.id);
    if (res.error) { setMsg('msgsMsg', 'Delete failed: ' + res.error.message, true); return; }
    loadMessages();
  }

  $('msgsRefresh').addEventListener('click', loadMessages);

  /* ---------- 7. Items ---------- */
  function itemPayload(imageUrl) {
    return {
      sku: $('sku').value.trim(),
      title: $('title').value.trim(),
      price: Number($('price').value),
      quantity: Number($('quantity').value),
      condition: $('condition').value,
      platform: $('platform').value,
      description: $('description').value.trim(),
      image_url: imageUrl || null,
      source_url: $('source_url').value.trim() || null,
      affiliate_url: $('affiliate_url').value.trim() || null,
      stripe_link: $('stripe_link').value.trim() || null,
      published: $('published').value === 'true',
      updated_at: new Date().toISOString()
    };
  }

  function resetItemForm() {
    $('productForm').reset();
    $('editId').value = '';
    $('formTitle').textContent = 'Add an item';
    $('saveBtn').textContent = 'Add item';
    setMsg('formMsg', '', false);
  }

  async function uploadPhoto() {
    var file = $('imageFile').files[0];
    if (!file) return $('image_url').value.trim() || null;
    var safeName = $('sku').value.trim().replace(/[^a-z0-9-_]/gi, '-') || 'item';
    var ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
    var path = safeName + '-' + Date.now() + '.' + ext;
    var res = await sb.storage.from(BUCKET).upload(path, file, { cacheControl: '3600', upsert: false });
    if (res.error) throw res.error;
    return sb.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
  }

  $('resetBtn').addEventListener('click', resetItemForm);

  $('productForm').addEventListener('submit', async function (e) {
    e.preventDefault();
    var id = $('editId').value;
    $('saveBtn').disabled = true;
    setMsg('formMsg', 'Saving...', false);
    try {
      var imageUrl = await uploadPhoto();
      var res = id
        ? await sb.from('products').update(itemPayload(imageUrl)).eq('id', id)
        : await sb.from('products').insert(itemPayload(imageUrl));
      if (res.error) throw res.error;
      resetItemForm();
      setMsg('formMsg', id ? 'Item updated.' : 'Item added.', false);
      loadRows();
    } catch (err) {
      setMsg('formMsg', 'Error: ' + err.message, true);
    } finally {
      $('saveBtn').disabled = false;
    }
  });

  async function loadRows() {
    var tbody = $('rows');
    tbody.replaceChildren();
    var res = await sb.from('products').select('*').order('created_at', { ascending: false });
    if (res.error) { setMsg('formMsg', 'Could not load items: ' + res.error.message, true); return; }
    res.data.forEach(function (row) { tbody.appendChild(buildItemRow(row)); });
  }

  function buildItemRow(row) {
    var tr = document.createElement('tr');
    var pic = document.createElement('td');
    if (row.image_url) {
      var img = document.createElement('img');
      img.className = 'thumb';
      img.src = row.image_url;
      img.alt = '';
      img.loading = 'lazy';
      pic.appendChild(img);
    }
    tr.appendChild(pic);
    [row.sku, row.title, '$' + Number(row.price).toFixed(2), row.quantity, row.published ? 'Yes' : 'No']
      .forEach(function (v) { tr.appendChild(cell(String(v))); });

    var actions = document.createElement('td');
    var edit = Object.assign(document.createElement('button'), { type: 'button', className: 'ghost', textContent: 'Edit' });
    edit.addEventListener('click', function () { fillItemForm(row); });
    var del = Object.assign(document.createElement('button'), { type: 'button', className: 'danger', textContent: 'Delete' });
    del.addEventListener('click', function () { removeItem(row); });
    actions.append(edit, del);
    tr.appendChild(actions);
    return tr;
  }

  function fillItemForm(row) {
    $('editId').value = row.id;
    $('sku').value = row.sku;
    $('title').value = row.title;
    $('price').value = row.price;
    $('quantity').value = row.quantity;
    $('condition').value = row.condition || 'New';
    $('platform').value = row.platform || 'Other';
    $('image_url').value = row.image_url || '';
    $('source_url').value = row.source_url || '';
    $('affiliate_url').value = row.affiliate_url || '';
    $('stripe_link').value = row.stripe_link || '';
    $('published').value = String(row.published);
    $('description').value = row.description || '';
    $('imageFile').value = '';
    $('formTitle').textContent = 'Edit ' + row.sku;
    $('saveBtn').textContent = 'Save changes';
    setMsg('formMsg', '', false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function removeItem(row) {
    if (!confirm('Delete ' + row.sku + '? This cannot be undone.')) return;
    var res = await sb.from('products').delete().eq('id', row.id);
    if (res.error) { setMsg('formMsg', 'Delete failed: ' + res.error.message, true); return; }
    loadRows();
  }

  /* ---------- 8. Visitors (analytics, New York time) ---------- */

  // Targets that decide green (strong) and red (weak) numbers.
  // Change these to match your goals.
  var TARGETS = { visitsPerDay: 5, clicksPerDay: 2, avgSeconds: 60 };

  // Returns 'good' at or above goodAt, 'bad' below lowBelow, otherwise no tone.
  function toneFor(value, goodAt, lowBelow) {
    if (value >= goodAt) return 'good';
    if (value < lowBelow) return 'bad';
    return '';
  }
  var NY_ZONE = 'America/New_York';
  var nyDayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: NY_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
  var nyStampFormat = new Intl.DateTimeFormat('en-US', {
    timeZone: NY_ZONE, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'
  });
  var dayLabelFormat = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
  var KIND_LABELS = {
    view: 'Page view', section: 'Section read', time: 'Time on section', link: 'Link click',
    buy: 'Buy click', checkout: 'Checkout started', support: 'Support message'
  };
  var SECTION_LABELS = {
    top: 'Top of page', storefront: 'Storefront', 'Every item has a story': 'Our story', 'Featured items': 'Featured items',
    how: 'How it works', shop: 'Shop', faq: 'Questions', 'Store': 'Store'
  };
  var SOURCE_LABELS = { direct: 'Direct (typed or bookmarked)', internal: 'Inside the store' };
  function kindLabel(kind) { return KIND_LABELS[kind] || kind; }
  function sectionLabel(name) { return SECTION_LABELS[name] || name; }
  function sourceLabel(name) { return SOURCE_LABELS[name] || name; }
  function dayLabel(ymd) { return dayLabelFormat.format(new Date(ymd + 'T12:00:00Z')); }
  function count(n) { return typeof n === 'number' ? n.toLocaleString('en-US') : String(n); }
  var EVENT_ROW_LIMIT = 5000;
  var SERVER_ROW_CAP = 1000;   // the database returns at most this many rows per request by default
  var CLICK_KINDS = ['link', 'buy', 'checkout', 'support'];

  function formatNY(value) {
    var d = new Date(value);
    return isNaN(d) ? '' : nyStampFormat.format(d);
  }

  function durationText(total) {
    var s = Math.round(total);
    return Math.floor(s / 60) + 'm ' + (s % 60) + 's';
  }

  function tally(list, keyFn) {
    var map = {};
    list.forEach(function (item) {
      var key = keyFn(item);
      map[key] = (map[key] || 0) + 1;
    });
    return map;
  }

  function topEntries(map, limit) {
    return Object.keys(map)
      .map(function (key) { return [key, map[key]]; })
      .sort(function (a, b) { return b[1] - a[1]; })
      .slice(0, limit);
  }

  function renderStats(pairs) {
    var host = $('stats');
    host.replaceChildren();
    pairs.forEach(function (pair) {
      var box = document.createElement('div');
      box.className = 'stat';
      var num = document.createElement('div');
      num.className = 'stat-num' + (pair[2] ? ' ' + pair[2] : '');
      num.textContent = count(pair[1]);
      var label = document.createElement('div');
      label.className = 'stat-label';
      label.textContent = pair[0];
      box.append(num, label);
      host.appendChild(box);
    });
  }

  function renderTable(id, headers, rows) {
    var host = $(id);
    host.replaceChildren();
    if (!rows.length) {
      var empty = document.createElement('p');
      empty.className = 'hint';
      empty.textContent = 'No data yet.';
      host.appendChild(empty);
      return;
    }
    var table = document.createElement('table');
    var head = document.createElement('tr');
    headers.forEach(function (h) {
      var th = document.createElement('th');
      th.textContent = h;
      head.appendChild(th);
    });
    var thead = document.createElement('thead');
    thead.appendChild(head);
    var tbody = document.createElement('tbody');
    // A column of plain numbers is coloured by rank: top third green, bottom third red.
    var maxes = headers.map(function (_, i) {
      var nums = rows.map(function (values) { return String(values[i]); });
      if (!nums.every(function (n) { return /^\d+$/.test(n); })) return 0;
      return Math.max.apply(null, nums.map(Number));
    });
    rows.forEach(function (values) {
      var tr = document.createElement('tr');
      values.forEach(function (v, i) {
        var td = cell(count(v));
        td.setAttribute('data-label', headers[i] || '');
        var max = maxes[i];
        var n = Number(v);
        if (max && n >= max * 0.66) td.classList.add('tone-good');
        else if (max && n <= max * 0.33) td.classList.add('tone-bad');
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    table.append(thead, tbody);
    host.appendChild(table);
  }

  // The moment midnight starts on a New York calendar day (YYYY-MM-DD). Handles EST and EDT.
  function nyMidnightFor(ymd) {
    var guess = new Date(ymd + 'T00:00:00Z');
    var parts = new Intl.DateTimeFormat('en-US', { timeZone: NY_ZONE, hour: 'numeric', minute: '2-digit', hourCycle: 'h23' }).formatToParts(guess);
    var hour = Number(parts.find(function (p) { return p.type === 'hour'; }).value);
    var minute = Number(parts.find(function (p) { return p.type === 'minute'; }).value);
    var shownMinutes = hour * 60 + minute;
    // New York is behind UTC, so UTC midnight shows the previous evening.
    var offsetMinutes = shownMinutes >= 720 ? shownMinutes - 1440 : shownMinutes;
    return new Date(guess.getTime() - offsetMinutes * 60000).toISOString();
  }

  function nyTodayYmd() { return nyDayFormat.format(new Date()); }

  function nextDayYmd(ymd) {
    return new Date(new Date(ymd + 'T00:00:00Z').getTime() + 86400000).toISOString().slice(0, 10);
  }

  async function loadVisitors() {
    var range = $('rangeDays').value;
    var isToday = range === 'today';
    var isCustom = range === 'custom';
    var customYmd = $('customDay').value;
    if (isCustom && !customYmd) {
      setMsg('analyticsMsg', 'Pick a day on the calendar.', false);
      return;
    }
    var days = isToday || isCustom ? 1 : (Number(range) || 30);
    var since;
    var until = null;
    if (isCustom) {
      since = nyMidnightFor(customYmd);
      until = nyMidnightFor(nextDayYmd(customYmd));
    } else {
      since = isToday ? nyMidnightFor(nyTodayYmd()) : new Date(Date.now() - days * 86400000).toISOString();
    }
    setMsg('analyticsMsg', 'Loading...', false);
    var query = sb.from('site_events').select('*').gte('created_at', since);
    if (until) query = query.lt('created_at', until);
    var res = await query
      .order('created_at', { ascending: false })
      .limit(EVENT_ROW_LIMIT);
    if (res.error) { setMsg('analyticsMsg', 'Could not load visitor data: ' + res.error.message, true); return; }

    var rows = res.data;
    setMsg('analyticsMsg', rows.length >= SERVER_ROW_CAP
      ? 'Showing the most recent ' + rows.length + ' events. Totals may be partial for this range.'
      : '', false);

    var views = rows.filter(function (r) { return r.kind === 'view'; });
    var clicks = rows.filter(function (r) { return CLICK_KINDS.indexOf(r.kind) !== -1; });
    var totalSeconds = rows
      .filter(function (r) { return r.kind === 'time'; })
      .reduce(function (sum, r) { return sum + (r.seconds || 0); }, 0);

    var buys = rows.filter(function (r) { return r.kind === 'buy'; }).length;
    var checkouts = rows.filter(function (r) { return r.kind === 'checkout'; }).length;
    var avgSeconds = views.length ? totalSeconds / views.length : 0;
    renderStats([
      ['Visits (page loads)', views.length, toneFor(views.length, TARGETS.visitsPerDay * days, TARGETS.visitsPerDay * days / 2)],
      ['Clicks', clicks.length, toneFor(clicks.length, TARGETS.clicksPerDay * days, TARGETS.clicksPerDay * days / 2)],
      ['Buy button clicks', buys, toneFor(buys, 1, 1)],
      ['Checkouts started', checkouts, toneFor(checkouts, 1, 1)],
      ['Average time per visit', durationText(avgSeconds), toneFor(avgSeconds, TARGETS.avgSeconds, TARGETS.avgSeconds / 3)]
    ]);

    var perDay = tally(views, function (r) { return nyDayFormat.format(new Date(r.created_at)); });
    var dailyRows = [];
    for (var i = 0; i < Math.min(days, 14); i++) {
      var day = nyDayFormat.format(new Date(Date.now() - i * 86400000));
      dailyRows.push([dayLabel(day), perDay[day] || 0]);
    }
    renderTable('daily', ['Day', 'Visits'], dailyRows);

    renderTable('sources', ['Came from', 'Visits'],
      topEntries(tally(views, function (r) { return r.source || 'direct'; }), 10)
        .map(function (entry) { return [sourceLabel(entry[0]), entry[1]]; }));

    var sectionTotals = {};
    rows.forEach(function (r) {
      if (r.kind !== 'section') return;
      var s = sectionTotals[r.name] || (sectionTotals[r.name] = { seconds: 0, count: 0 });
      s.seconds += r.seconds || 0;
      s.count += 1;
    });
    renderTable('sections', ['Section', 'Total time', 'Average per visit'],
      Object.keys(sectionTotals)
        .sort(function (a, b) { return sectionTotals[b].seconds - sectionTotals[a].seconds; })
        .map(function (name) {
          var s = sectionTotals[name];
          return [sectionLabel(name), durationText(s.seconds), durationText(s.seconds / s.count)];
        }));

    renderTable('clicks', ['What was tapped', 'Taps'],
      topEntries(tally(clicks, function (r) { return kindLabel(r.kind) + ': ' + r.name; }), 15));

    renderTable('recent', ['When (NY)', 'Event', 'Where', 'Seconds', 'Came from'],
      rows.slice(0, 25).map(function (r) {
        var where = (r.kind === 'section' || r.kind === 'time') ? sectionLabel(r.name) : r.name;
        return [formatNY(r.created_at), kindLabel(r.kind), where, r.seconds == null ? '' : r.seconds, sourceLabel(r.source || 'direct')];
      }));
  }

  /* ---------- 9. Start-up ---------- */
  sb.auth.onAuthStateChange(function (event) {
    if (event === 'SIGNED_OUT') show('login');
    if (event === 'SIGNED_IN' && !isAdminView()) setTimeout(enterIfAdmin, 0);
  });

  // The calendar appears only when "Custom day" is chosen. It cannot pick a future day.
  $('customDay').max = nyTodayYmd();
  $('rangeDays').addEventListener('change', function () {
    var custom = $('rangeDays').value === 'custom';
    $('customDay').hidden = !custom;
    if (custom && !$('customDay').value) $('customDay').value = nyTodayYmd();
    loadVisitors();
  });
  $('customDay').addEventListener('change', loadVisitors);
  $('analyticsRefresh').addEventListener('click', loadVisitors);

  // Keep the inbox countdowns and visitor numbers current while the dashboard is open.
  setInterval(function () {
    if (isAdminView()) {
      loadMessages();
      loadVisitors();
    }
  }, INBOX_REFRESH_MS);

  enterIfAdmin();
})();
