/* =====================================================================
   admin-bar.js: a shortcut bar on the store for a signed-in admin
   1. Settings
   2. Connection (loads Supabase if the page has not)
   3. Admin check
   4. Bar (links to the dashboard, open message count, sign out)
   5. Start-up

   Visitors and customers never see the bar: it stays hidden unless the
   signed-in account is listed in the admins table.
   ===================================================================== */
(function () {
  'use strict';

  /* ---------- 1. Settings ---------- */
  var CONFIG = window.ASAEG_CONFIG || {};
  var DASHBOARD = 'dashboard.html';
  var LINKS = [
    { label: 'Dashboard', href: DASHBOARD },
    { label: 'Visitors', href: DASHBOARD + '#visitors' },
    { label: 'Messages', href: DASHBOARD + '#inbox', badge: true },
    { label: 'Items', href: DASHBOARD + '#items' },
    { label: 'Settings', href: DASHBOARD + '#settings' }
  ];

  function configured() {
    var text = String(CONFIG.supabaseUrl || '') + String(CONFIG.supabaseAnonKey || '');
    return Boolean(CONFIG.supabaseUrl && CONFIG.supabaseAnonKey) && text.indexOf('YOUR-') === -1;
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

  /* ---------- 3. Admin check ---------- */
  async function isAdmin(sb, user) {
    var res = await sb.from('admins').select('user_id').eq('user_id', user.id).maybeSingle();
    return !res.error && Boolean(res.data);
  }

  async function openMessageCount(sb) {
    var now = new Date().toISOString();
    var res = await sb.from('support_messages')
      .select('id', { count: 'exact', head: true })
      .eq('handled', false)
      .or('forward_email.eq.true,expires_at.gt.' + now);
    return res.error ? null : res.count;
  }

  /* ---------- 4. Bar ---------- */
  function buildLink(item, count) {
    var a = document.createElement('a');
    a.href = item.href;
    a.textContent = item.label;
    if (item.badge && count) {
      var badge = document.createElement('span');
      badge.className = 'admin-badge';
      badge.textContent = String(count);
      a.appendChild(badge);
    }
    return a;
  }

  function render(sb, count) {
    var bar = document.getElementById('adminBar');
    if (!bar) return;
    bar.replaceChildren();

    var title = document.createElement('strong');
    title.className = 'admin-title';
    title.textContent = 'Admin';
    bar.appendChild(title);

    LINKS.forEach(function (item) {
      bar.appendChild(buildLink(item, count));
    });

    var out = document.createElement('button');
    out.type = 'button';
    out.className = 'admin-out';
    out.textContent = 'Sign out';
    out.addEventListener('click', async function () {
      await sb.auth.signOut();
      bar.hidden = true;
    });
    bar.appendChild(out);
    bar.hidden = false;
  }

  /* ---------- 5. Start-up ---------- */
  async function start() {
    if (!configured()) return;
    try {
      await loadSupabase();
      var sb = window.supabase.createClient(CONFIG.supabaseUrl, CONFIG.supabaseAnonKey);
      var session = (await sb.auth.getSession()).data.session;
      if (!session || !(await isAdmin(sb, session.user))) return;
      render(sb, await openMessageCount(sb));
    } catch (err) {
      /* the store works without the admin bar */
    }
  }

  start();
})();
