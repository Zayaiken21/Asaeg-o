/* =====================================================================
   dashboard.js: admin sign-in and store manager
   1. Setup and helpers
   2. Views and admin check
   3. Sign in and sign out
   4. Store settings (text and featured items)
   5. Customer support settings
   6. Support messages inbox
   7. Items (add, edit, delete, photos)
   8. Start-up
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
  var SUPPORT_FIELDS = ['enabled', 'side', 'label', 'greeting', 'hours', 'email', 'phone', 'whatsapp', 'showForm'];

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

  function formatDate(value) {
    var d = new Date(value);
    return isNaN(d) ? '' : d.toLocaleString();
  }

  /* ---------- 2. Views and admin check ---------- */
  function show(view) {
    $('loginView').classList.toggle('hidden', view !== 'login');
    $('adminView').classList.toggle('hidden', view !== 'admin');
    $('logout').classList.toggle('hidden', view !== 'admin');
  }

  async function isAdmin(user) {
    var res = await sb.from('admins').select('user_id').eq('user_id', user.id).maybeSingle();
    return !res.error && Boolean(res.data);
  }

  async function enterIfAdmin() {
    var session = (await sb.auth.getSession()).data.session;
    if (session && await isAdmin(session.user)) {
      show('admin');
      await Promise.all([loadSettings(), loadMessages(), loadRows()]);
    } else {
      if (session) await sb.auth.signOut();
      show('login');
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

  /* ---------- 6. Support messages inbox ---------- */
  async function loadMessages() {
    var tbody = $('messages');
    tbody.replaceChildren();
    var res = await sb.from('support_messages').select('*').order('created_at', { ascending: false }).limit(100);
    if (res.error) { setMsg('msgsMsg', 'Could not load messages: ' + res.error.message, true); return; }
    setMsg('msgsMsg', res.data.length ? '' : 'No messages yet.', false);
    res.data.forEach(function (row) { tbody.appendChild(buildMessageRow(row)); });
  }

  function cell(text, className) {
    var td = document.createElement('td');
    td.textContent = text || '';
    if (className) td.className = className;
    return td;
  }

  function buildMessageRow(row) {
    var tr = document.createElement('tr');
    tr.appendChild(cell(formatDate(row.created_at)));

    var from = document.createElement('td');
    from.textContent = (row.name || '') + '\n' + (row.email || '');
    from.style.whiteSpace = 'pre-line';
    tr.appendChild(from);

    tr.appendChild(cell(row.message, 'msg-text'));

    var status = document.createElement('td');
    var pill = document.createElement('span');
    pill.className = 'pill ' + (row.handled ? 'on' : 'off');
    pill.textContent = row.handled ? 'Handled' : 'Open';
    status.appendChild(pill);
    tr.appendChild(status);

    var actions = document.createElement('td');
    var toggle = Object.assign(document.createElement('button'), {
      type: 'button', className: 'ghost', textContent: row.handled ? 'Reopen' : 'Mark handled'
    });
    toggle.addEventListener('click', function () { setHandled(row, !row.handled); });
    var del = Object.assign(document.createElement('button'), { type: 'button', className: 'danger', textContent: 'Delete' });
    del.addEventListener('click', function () { removeMessage(row); });
    actions.append(toggle, del);
    tr.appendChild(actions);
    return tr;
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

  /* ---------- 8. Start-up ---------- */
  sb.auth.onAuthStateChange(function (event) {
    if (event === 'SIGNED_OUT') show('login');
  });

  enterIfAdmin();
})();
