/* =====================================================================
   support.js — Asaeg-o Smart Support Concierge (Rule-Based, Zero AI)
   - Compact tabbed widget: Chat | Track Order | Contact
   - Intake captures Name + Email, then launches guided Q&A chat
   - Searches live catalog, all 7 store policies, FAQs, sitemap sections,
     and helpful carrier/marketplace web resources
   - Every answer includes "Did this answer your question?" + "Speak to an agent"
   - Live agent handoff logs [LIVE_AGENT] to Supabase and shows queue status
   - Real order status & tracking lookup via lookup_order_tracking() RPC
   ===================================================================== */
(function () {
  'use strict';

  const SESSION_KEY = 'asaeg_chat_session_v1';
  const ROOT_PREFIX = /\/(faq|policies|track-order)(\/|$)/i.test(location.pathname) ? '../' : '';
  const $ = (id) => document.getElementById(id);

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function safeUrl(raw) {
    const v = String(raw || '').trim();
    if (!v) return '';
    try {
      const u = new URL(v, location.href);
      return (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : '';
    } catch {
      return '';
    }
  }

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

  function carrierTrackUrl(carrier, trackingNumber) {
    const num = encodeURIComponent(String(trackingNumber || '').trim());
    if (!num) return '';
    const c = String(carrier || '').toLowerCase();
    if (c.includes('usps')) return 'https://tools.usps.com/go/TrackConfirmAction?tLabels=' + num;
    if (c.includes('ups')) return 'https://www.ups.com/track?tracknum=' + num;
    if (c.includes('fedex')) return 'https://www.fedex.com/fedextrack/?trknbr=' + num;
    if (c.includes('dhl')) return 'https://www.dhl.com/en/express/tracking.html?AWB=' + num;
    return 'https://www.google.com/search?q=' + encodeURIComponent((carrier ? carrier + ' ' : '') + 'tracking ' + trackingNumber);
  }

  const STATUS_META = {
    pending:      { label: 'Order received',     cls: '',     step: 0 },
    processing:   { label: 'Packed / Preparing', cls: 'warn', step: 1 },
    shipped:      { label: 'Shipped',            cls: 'ok',   step: 2 },
    delivered:    { label: 'Delivered',          cls: 'ok',   step: 3 },
    return_label: { label: 'Return label sent',  cls: 'warn', step: 2 },
    refunded:     { label: 'Refunded',           cls: '',     step: 3 },
    cancelled:    { label: 'Cancelled',          cls: 'bad',  step: 0 }
  };

  /* Knowledge Base covering entire storefront, sitemap, policies & web resources */
  const KNOWLEDGE = [
    {
      id: 'returns',
      keywords: ['return', 'refund', 'money back', 'send back', 'ship back', 'label', 'prepaid', 'exchange', '30 day', '30-day', 'thirty'],
      answer: 'We offer a unified 30-day return policy for a full refund across Direct, eBay, Amazon, and Walmart. To receive a refund, ship the item back in the condition received with any included box or accessories—we pay for the prepaid return shipping label back to us. Refunds process within 2–5 business days after delivery and inspection.',
      resources: [
        { label: '30-Day Return Policy', href: '#policy-returns' },
        { label: 'Damaged Item Help', href: '#policy-damaged' },
        { label: 'eBay Returns Info', href: 'https://www.ebay.com/help/buying/returns-refunds/return-item-refund?id=4041', ext: true }
      ]
    },
    {
      id: 'shipping',
      keywords: ['ship', 'shipping', 'delivery', 'deliver', 'arrive', 'fast', 'express', 'standard', 'pickup', 'local', 'free shipping', 'days', 'how long', 'tracking', 'carrier', 'usps', 'ups', 'fedex', 'dhl'],
      answer: 'Orders typically ship within 1–2 business days with full tracking. Direct orders support Standard, Express, and free Local Pickup (where offered), and applicable shipping rates appear upfront at checkout. Need to check a live package? Enter your order number (like ORD-AB12CD) right here or in the Track order tab.',
      resources: [
        { label: 'Shipping Policy', href: '#policy-shipping' },
        { label: 'USPS Tracking', href: 'https://tools.usps.com/go/TrackConfirmAction', ext: true },
        { label: 'UPS Tracking', href: 'https://www.ups.com/track', ext: true },
        { label: 'FedEx Tracking', href: 'https://www.fedex.com/fedextrack/', ext: true }
      ]
    },
    {
      id: 'damaged',
      keywords: ['damaged', 'broken', 'defect', 'defective', 'cracked', 'wrong', 'missing', 'different', 'not as pictured', 'issue', 'problem'],
      answer: 'If an item arrives damaged, defective, or different from the unedited listing photos, contact us within 30 days of delivery with photos of the item and packaging. We pay for the prepaid return shipping label and issue a full refund or replacement when stock allows.',
      resources: [
        { label: 'Damaged Items Policy', href: '#policy-damaged' },
        { label: '30-Day Return Policy', href: '#policy-returns' }
      ]
    },
    {
      id: 'cancel',
      keywords: ['cancel', 'cancellation', 'stop order', 'mistake', 'change mind', 'wrong address'],
      answer: 'If your order has not shipped yet, contact us right away via Speak to an agent or email and we can cancel it for a full refund. If it is already in transit, simply use our 30-day free return policy once delivered—we pay for the label back.',
      resources: [
        { label: 'Cancellation Policy', href: '#policy-cancel' }
      ]
    },
    {
      id: 'condition',
      keywords: ['condition', 'grade', 'grading', 'new', 'used', 'open box', 'like new', 'fair', 'good', 'photo', 'real photo', 'unedited', 'authentic', 'legit', 'fake'],
      answer: 'Every item is individually inspected and photographed unedited with zero filters or stock images. Grades: Grade A (New), Grade A− (Open Box / Like New), Grade B (Good — light cosmetic marks), Grade C (Fair / As Pictured). Tap any product photo to zoom full size.',
      resources: [
        { label: 'Condition Guide', href: '#conditions' },
        { label: 'How Ordering Works', href: '#how' }
      ]
    },
    {
      id: 'payment',
      keywords: ['pay', 'payment', 'stripe', 'paypal', 'card', 'visa', 'mastercard', 'amex', 'apple pay', 'google pay', 'tax', 'sales tax', 'guest', 'account', 'safe', 'secure', 'ssl'],
      answer: 'You can check out as a guest—no account required. All card and PayPal payments run exclusively on Stripe or PayPal encrypted pages (your card never touches our servers). Live sales tax and shipping totals appear clearly before you pay.',
      resources: [
        { label: 'Privacy & Security', href: '#policy-privacy' },
        { label: 'Browse Items', href: '#shop' }
      ]
    },
    {
      id: 'promos',
      keywords: ['discount', 'promo', 'coupon', 'code', '5%', '15%', 'save', 'home screen', 'homescreen', 'app', 'bookmark', 'newsletter', 'email list', 'reward'],
      answer: 'We offer two savings rewards: (1) Bookmark Asaeg-o to your Home Screen and launch it from the new icon for a one-time 5% discount on your first direct order (excludes partner stores). (2) Join our email newsletter for a 15% promo code valid at our partner stores.',
      resources: [
        { label: 'Rewards & Newsletter', href: '#newsletter' },
        { label: 'Promo Terms', href: '#policy-terms' }
      ]
    },
    {
      id: 'marketplaces',
      keywords: ['ebay', 'amazon', 'walmart', 'partner', 'compare', 'price', 'affiliate', 'commission', 'other store'],
      answer: 'Many items are listed side-by-side across Direct, eBay, Amazon, and Walmart so you can pick the lowest price or preferred buyer protection. Our 30-day free return policy applies across all four channels. Referral links may earn us a small commission at zero extra cost to you.',
      resources: [
        { label: 'Compare Marketplaces', href: '#marketplaces' },
        { label: 'Terms & Disclosure', href: '#policy-terms' }
      ]
    },
    {
      id: 'privacy',
      keywords: ['privacy', 'data', 'sell info', 'personal', 'delete', 'email copy', 'security'],
      answer: 'We never sell customer data. Your name, email, phone, and address are used solely for order fulfillment, shipping updates, return labels, and support. Standard support messages are automatically deleted after 24 hours unless you request an email copy.',
      resources: [
        { label: 'Privacy Policy', href: '#policy-privacy' }
      ]
    },
    {
      id: 'hours',
      keywords: ['hours', 'open', 'contact', 'call', 'phone', 'email', 'whatsapp', 'reach', 'number', 'text'],
      answer: 'You can reach us directly through the Contact tab right here for Email, Call, or WhatsApp—or click Speak to an agent below to join our live callback/reply queue with your chat summary attached.',
      resources: [
        { label: 'Store Policies', href: '#policies' }
      ]
    },
    {
      id: '3d',
      keywords: ['3d', '360', 'spin', 'rotate', 'model', 'view', 'zoom'],
      answer: 'Interactive 3D View appears automatically on finished items that include a 3D scan; other items show unedited full-resolution photos (and 360° Spin or extra angles when available).',
      resources: [
        { label: 'Shop All Items', href: '#shop' }
      ]
    }
  ];

  const DEFAULTS = {
    enabled: true,
    side: 'right',
    label: 'Help',
    greeting: 'Enter your info to start chatting with Asaeg-o Support for instant answers, item search, order tracking, or a live agent.',
    hours: '',
    email: '',
    phone: '',
    whatsapp: '',
    showForm: true
  };

  let settings = DEFAULTS;
  let getClientFn = null;
  let getContextFn = null;
  let session = {
    started: false, name: '', email: '', messages: [],
    agentQueued: false, queuePos: null,
    liveToken: '', liveStatus: '', agentName: '', seenLiveIds: []
  };
  let livePollTimer = null;

  function makeToken() {
    try {
      const arr = new Uint8Array(16);
      crypto.getRandomValues(arr);
      return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
    } catch {
      return 't' + Date.now().toString(36) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    }
  }

  function loadSession() {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.started && parsed.name) {
          session = Object.assign({
            started: false, name: '', email: '', messages: [],
            agentQueued: false, queuePos: null,
            liveToken: '', liveStatus: '', agentName: '', seenLiveIds: []
          }, parsed);
          if (!Array.isArray(session.seenLiveIds)) session.seenLiveIds = [];
        }
      }
    } catch {}
  }

  function saveSession() {
    try {
      const compact = Object.assign({}, session, {
        messages: (session.messages || []).slice(-24)
      });
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(compact));
    } catch {}
  }

  function normalize(raw) {
    const s = Object.assign({}, DEFAULTS, raw || {});
    s.enabled = s.enabled !== false;
    s.side = s.side === 'left' ? 'left' : 'right';
    s.showForm = s.showForm !== false;
    ['label', 'greeting', 'hours', 'email', 'phone', 'whatsapp'].forEach((k) => {
      s[k] = String(s[k] || '').trim();
    });
    if (!s.label) s.label = DEFAULTS.label;
    return s;
  }

  /* 1. Tabs */
  function switchTab(name) {
    document.querySelectorAll('.support-tab').forEach((btn) => {
      btn.setAttribute('aria-selected', String(btn.dataset.tab === name));
    });
    document.querySelectorAll('.support-pane').forEach((pane) => {
      const active = pane.dataset.pane === name;
      pane.hidden = !active;
      pane.classList.toggle('is-active', active);
    });
    if (name === 'track') {
      const inp = $('trackOrderId');
      if (inp) setTimeout(() => inp.focus(), 40);
    } else if (name === 'chat' && session.started) {
      const ci = $('chatInput');
      if (ci) setTimeout(() => ci.focus(), 40);
      scrollChatBottom();
    }
  }

  /* 2. Contact Channels */
  function channelLink(title, detail, href, external) {
    const link = make('a', 'support-channel');
    link.href = href;
    if (external) {
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    }
    link.append(
      make('span', 'support-channel-title', title),
      make('span', 'support-channel-detail', detail)
    );
    link.setAttribute('aria-label', title + ' ' + detail);
    return link;
  }

  function buildChannels(s) {
    const list = $('supportChannels');
    if (!list) return;
    list.replaceChildren();
    if (s.email) list.appendChild(channelLink('Email support', s.email, 'mailto:' + s.email));
    if (s.phone) list.appendChild(channelLink('Call us', formatPhone(s.phone), phoneHref(s.phone)));
    if (s.whatsapp) {
      const digits = s.whatsapp.replace(/\D/g, '');
      if (digits) list.appendChild(channelLink('WhatsApp', 'Chat with us', 'https://wa.me/' + digits, true));
    }
    if (!list.children.length) {
      list.appendChild(make('p', 'track-lead', 'Use the Chat tab to message our team or request a live agent anytime.'));
    }
  }

  /* 3. Order Tracking RPC Lookup */
  async function lookupOrder(orderIdRaw) {
    const cleanId = String(orderIdRaw || '').trim().toUpperCase();
    if (!cleanId || cleanId.length < 4) {
      return { ok: false, error: 'Please enter a valid order number (for example, ORD-AB12CD).' };
    }
    try {
      const c = getClientFn ? await getClientFn() : null;
      if (!c) return { ok: false, error: 'Order tracking is temporarily unavailable. Please email or chat with an agent.' };
      const res = await c.rpc('lookup_order_tracking', { p_order_id: cleanId });
      if (res.error) {
        return { ok: false, error: 'Live tracking lookup is being updated. Click Chat → Speak to an agent and we will send your tracking right away.' };
      }
      const row = Array.isArray(res.data) ? res.data[0] : res.data;
      if (!row || !row.order_id) {
        return { ok: false, error: 'No tracking record found for ' + cleanId + '. Double-check the order number or ask a live agent to check your receipt.' };
      }
      return { ok: true, order: row };
    } catch {
      return { ok: false, error: 'Unable to check order status right now. Please try again in a moment.' };
    }
  }

  function renderTrackCard(order) {
    const meta = STATUS_META[order.status] || { label: order.status || 'Processing', cls: '', step: 0 };
    const card = make('div', 'track-card');

    const top = make('div', 'track-card-top');
    top.append(
      make('span', 'track-id', order.order_id),
      make('span', 'track-badge ' + meta.cls, meta.label)
    );
    card.appendChild(top);

    if (order.item_title) {
      card.appendChild(make('div', '', order.item_title + (order.sku ? ' · SKU ' + order.sku : '')));
    }

    if (order.status !== 'cancelled' && order.status !== 'refunded') {
      const steps = make('div', 'track-steps');
      ['Ordered', 'Packed', 'Shipped', 'Delivered'].forEach((lbl, idx) => {
        const cls = idx < meta.step ? 'done' : (idx === meta.step ? 'current' : '');
        steps.appendChild(make('span', 'track-step ' + cls, lbl));
      });
      card.appendChild(steps);
    }

    if (order.tracking_number) {
      const row = make('div', 'track-num-row');
      row.appendChild(make('span', 'track-num', (order.carrier ? order.carrier + ': ' : '') + order.tracking_number));
      const cp = make('button', 'chat-fb-btn', 'Copy');
      cp.type = 'button';
      cp.addEventListener('click', () => {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(order.tracking_number).then(() => {
            cp.textContent = 'Copied';
            setTimeout(() => { if (cp.isConnected) cp.textContent = 'Copy'; }, 1600);
          }).catch(() => {});
        }
      });
      row.appendChild(cp);
      card.appendChild(row);

      const url = safeUrl(order.tracking_url) || carrierTrackUrl(order.carrier, order.tracking_number);
      if (url) {
        const links = make('div', 'track-links');
        const a = make('a', 'chat-res-link', 'Track on ' + (order.carrier || 'carrier') + ' ↗');
        a.href = url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        links.appendChild(a);
        card.appendChild(links);
      }
    } else if (order.status === 'pending' || order.status === 'processing') {
      card.appendChild(make('p', 'track-lead', 'No tracking number attached yet—we update tracking as soon as your package is scanned.'));
    }

    if (order.updated_at) {
      try {
        const d = new Date(order.updated_at);
        card.appendChild(make('span', 'chat-item-meta', 'Updated ' + d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })));
      } catch {}
    }

    return card;
  }

  /* 4. Smart Site & Catalog Answer Engine (Rule-Based, Zero AI) */
  function tokenize(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9%$-]+/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2 && !['the', 'and', 'for', 'with', 'are', 'you', 'your', 'can', 'how', 'what', 'does', 'this', 'that', 'have', 'from', 'was', 'about', 'want', 'need'].includes(w));
  }

  function searchCatalog(query) {
    const ctx = getContextFn ? getContextFn() : null;
    const products = (ctx && Array.isArray(ctx.products)) ? ctx.products : [];
    if (!products.length) return [];
    const tokens = tokenize(query);
    if (!tokens.length) return [];
    return products
      .map((p) => {
        const hay = String(p._search || (p.title + ' ' + p.id + ' ' + p.condition + ' ' + p.platform)).toLowerCase();
        let score = 0;
        tokens.forEach((t) => {
          if (String(p.id || '').toLowerCase() === t) score += 10;
          else if (String(p.title || '').toLowerCase().includes(t)) score += 4;
          else if (hay.includes(t)) score += 1;
        });
        if (p.quantity > 0 && score > 0) score += 0.5;
        return { p, score };
      })
      .filter((x) => x.score >= 2)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map((x) => x.p);
  }

  function matchKnowledge(query) {
    const q = String(query || '').toLowerCase();
    const tokens = tokenize(query);
    let best = null;
    let bestScore = 0;

    KNOWLEDGE.forEach((entry) => {
      let score = 0;
      entry.keywords.forEach((kw) => {
        if (q.includes(kw)) score += kw.includes(' ') ? 5 : 3;
        else if (tokens.some((t) => kw.includes(t) && t.length >= 3)) score += 1;
      });
      if (score > bestScore) {
        bestScore = score;
        best = entry;
      }
    });
    return bestScore >= 2 ? best : null;
  }

  function wantsLiveAgent(query) {
    return /\b(live\s*(agent|person|chat|rep|support)|real\s*(person|human)|speak\s*(to|with)\s*(an?\s*)?(agent|person|human|someone|rep)|talk\s*(to|with)\s*(an?\s*)?(agent|person|human|someone|rep)|human|representative|manager|agent)\b/i.test(query);
  }

  function extractOrderNumber(query) {
    const m = String(query || '').match(/\b(ORD-[A-Z0-9]{4,12})\b/i);
    return m ? m[1].toUpperCase() : '';
  }

  /* 5. Agent Handoff, Honest Waiting Status & Live Two-Way Polling */
  function updateHeaderStatus(text, isJoined) {
    const el = $('supportHours');
    const dot = document.querySelector('.support-dot');
    if (el && text) el.textContent = text;
    if (dot) {
      dot.classList.toggle('is-waiting', !isJoined && session.agentQueued && session.liveStatus !== 'active');
      dot.classList.toggle('is-joined', Boolean(isJoined));
    }
  }

  function stopLivePolling() {
    if (livePollTimer) {
      clearInterval(livePollTimer);
      livePollTimer = null;
    }
  }

  async function pollLiveChat() {
    if (!session.liveToken || !getClientFn) return;
    try {
      const c = await getClientFn();
      if (!c) return;
      const res = await c.rpc('get_live_chat_messages', { p_session_token: session.liveToken });
      if (res.error || !Array.isArray(res.data) || !res.data.length) return;

      let changed = false;
      const latest = res.data[res.data.length - 1];
      const nextStatus = latest.session_status || session.liveStatus;
      const nextPos = Number(latest.queue_position) || 0;

      res.data.forEach((m) => {
        if (session.seenLiveIds.includes(m.id)) return;
        session.seenLiveIds.push(m.id);
        if (m.sender === 'admin') {
          const senderLabel = m.sender_name || 'Asaeg-o Team';
          session.agentName = senderLabel;
          session.liveStatus = 'active';
          updateHeaderStatus(senderLabel + ' joined live chat', true);
          appendAgentMessage(senderLabel, m.body);
          if (panel && panel.hidden && fab) fab.classList.add('has-reply');
          changed = true;
        } else if (m.sender === 'system') {
          session.messages.push({ role: 'system', text: m.body });
          const box = $('chatMessages');
          if (box) { box.appendChild(buildMessageEl({ role: 'system', text: m.body })); scrollChatBottom(); }
          changed = true;
        }
      });

      if (nextStatus === 'active') {
        session.liveStatus = 'active';
        updateHeaderStatus((session.agentName || 'Agent') + ' joined live chat', true);
      } else if (nextStatus === 'waiting') {
        session.liveStatus = 'waiting';
        if (nextPos > 0) session.queuePos = nextPos;
        updateHeaderStatus('Waiting for agent' + (nextPos ? ' · #' + nextPos + ' in line' : ''), false);
      } else if (nextStatus === 'closed') {
        session.liveStatus = 'closed';
        updateHeaderStatus('Chat closed · Message anytime to reopen', false);
        stopLivePolling();
      }
      if (changed) saveSession();
    } catch {}
  }

  function startLivePolling() {
    if (!session.liveToken || livePollTimer) return;
    pollLiveChat();
    livePollTimer = setInterval(pollLiveChat, 4000);
  }

  async function escalateToAgent(triggerText) {
    if (session.agentQueued) {
      const statusLine = session.liveStatus === 'active'
        ? 'An agent is in this chat—just type your message below and it will be delivered live.'
        : 'You are waiting for the next available team member' + (session.queuePos ? ' (#' + session.queuePos + ' in line)' : '') + '. You can type extra details below while you wait, or check ' + session.email + ' for email follow-up.';
      appendBotMessage({ text: statusLine, noFeedback: true });
      startLivePolling();
      return;
    }

    const transcript = (session.messages || [])
      .filter((m) => m.role === 'user')
      .slice(-4)
      .map((m) => m.text)
      .join(' | ');
    const firstMsg = (triggerText || transcript || 'Requested live agent support').slice(0, 720);
    const summary = '[LIVE_AGENT] ' + firstMsg;

    let queuePos = null;
    let saved = false;
    let liveReady = false;
    const token = session.liveToken || makeToken();

    try {
      const c = getClientFn ? await getClientFn() : null;
      if (c) {
        // 1. Start two-way live chat session if Section 9 SQL is active
        try {
          const liveRes = await c.rpc('start_live_chat', {
            p_session_token: token,
            p_name: (session.name || 'Store Visitor').slice(0, 120),
            p_email: (session.email || 'unknown@example.com').slice(0, 200),
            p_first_message: firstMsg,
            p_page_url: String(location.href || '').slice(0, 500)
          });
          if (!liveRes.error && Array.isArray(liveRes.data) && liveRes.data[0]) {
            liveReady = true;
            saved = true;
            queuePos = Number(liveRes.data[0].queue_position) || 1;
            session.liveToken = token;
            session.liveStatus = liveRes.data[0].status || 'waiting';
          }
        } catch {}

        // 2. Also record in support_messages so Inbox alerts & email copy backup work
        const ins = await c.from('support_messages').insert({
          name: (session.name || 'Store Visitor').slice(0, 120),
          email: (session.email || 'unknown@example.com').slice(0, 200),
          message: summary,
          page_url: String(location.href || '').slice(0, 500),
          forward_email: true
        });
        if (!ins.error) {
          saved = true;
          if (!queuePos) {
            const qRes = await c.rpc('get_agent_queue_position', { p_created_at: new Date().toISOString() });
            if (!qRes.error && Number.isFinite(Number(qRes.data))) {
              queuePos = Math.max(1, Number(qRes.data));
            }
          }
        }
      }
    } catch {}

    session.agentQueued = saved;
    session.queuePos = queuePos;
    saveSession();

    if (liveReady) {
      updateHeaderStatus('Waiting for agent' + (queuePos ? ' · #' + queuePos + ' in line' : ''), false);
      startLivePolling();
    } else if (saved) {
      updateHeaderStatus('Waiting for team reply', false);
    }

    const qCard = {
      title: saved ? 'Waiting for the next available agent' : 'Unable to reach live queue',
      body: saved
        ? (queuePos
            ? 'You are #' + queuePos + ' in line—not connected to a live person yet. Keep this window open for an agent reply right here, or we’ll email ' + session.email + '.'
            : 'Your request is waiting in line for the next available agent. Keep this chat open for a reply here, or we’ll email ' + session.email + '.')
        : 'Please use the Contact tab (Email or Call) so our team can assist you right away.'
    };

    appendBotMessage({
      text: saved ? 'You’re in line for a team member. Feel free to add your order number or any extra details below while you wait.' : 'I couldn’t reach the queue right now—please tap Contact to email or call us directly.',
      queueCard: qCard,
      noFeedback: true
    });
    if (window.AsaegAnalytics) window.AsaegAnalytics.track('support', 'live agent requested');
  }

  /* 6. Message Rendering */
  function scrollChatBottom() {
    const box = $('chatMessages');
    if (box) requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; });
  }

  function renderChips() {
    const box = $('chatChips');
    if (!box) return;
    box.replaceChildren();
    const items = [
      ['Track order', '__track__'],
      ['30-day returns', 'What is your 30-day return policy?'],
      ['Shipping', 'What are your shipping rates and delivery times?'],
      ['Condition grades', 'How do you grade item conditions?'],
      ['Save 5% / 15%', 'How do I get the 5% and 15% discounts?'],
      ['Speak to agent', '__agent__']
    ];
    items.forEach(([label, action]) => {
      const b = make('button', 'chat-chip', label);
      b.type = 'button';
      b.addEventListener('click', () => {
        if (action === '__track__') { switchTab('track'); return; }
        if (action === '__agent__') { escalateToAgent('Clicked Speak to agent'); return; }
        handleUserText(action);
      });
      box.appendChild(b);
    });
  }

  function buildMessageEl(msg) {
    if (msg.role === 'user') {
      const el = make('div', 'chat-msg user');
      el.appendChild(make('p', '', msg.text));
      return el;
    }
    if (msg.role === 'agent') {
      const el = make('div', 'chat-msg agent');
      el.append(make('span', 'chat-agent-label', msg.senderName || 'Asaeg-o Agent'), make('p', '', msg.text));
      return el;
    }
    if (msg.role === 'system') {
      return make('div', 'chat-msg system', msg.text);
    }

    const el = make('div', 'chat-msg bot');
    if (msg.text) el.appendChild(make('p', '', msg.text));

    if (msg.order) {
      el.appendChild(renderTrackCard(msg.order));
    }

    if (msg.queueCard) {
      const qc = make('div', 'queue-card');
      qc.append(make('strong', '', msg.queueCard.title), make('span', '', msg.queueCard.body));
      el.appendChild(qc);
    }

    if (Array.isArray(msg.items) && msg.items.length) {
      const ctx = getContextFn ? getContextFn() : null;
      const list = make('div', 'chat-items');
      msg.items.forEach((it) => {
        const btn = make('button', 'chat-item-card');
        btn.type = 'button';
        if (it.image) {
          const img = make('img');
          img.src = it.image;
          img.alt = '';
          img.loading = 'lazy';
          btn.appendChild(img);
        } else {
          btn.appendChild(make('span', 'chat-item-ph', (it.title || 'A').charAt(0).toUpperCase()));
        }
        const info = make('div', 'chat-item-info');
        info.append(
          make('span', 'chat-item-title', it.title),
          make('span', 'chat-item-meta', [it.condition, it.quantity > 0 ? 'In stock' : 'Sold out'].filter(Boolean).join(' · '))
        );
        btn.append(info, make('span', 'chat-item-price', '$' + (Number(it.price) || 0).toFixed(2)));
        btn.addEventListener('click', () => {
          if (ctx && typeof ctx.openProduct === 'function') {
            setOpen(false);
            ctx.openProduct(it.id);
          }
        });
        list.appendChild(btn);
      });
      el.appendChild(list);
    }

    if (Array.isArray(msg.resources) && msg.resources.length) {
      const rbox = make('div', 'chat-resources');
      msg.resources.forEach((r) => {
        const a = make('a', 'chat-res-link', r.label + (r.ext ? ' ↗' : ''));
        a.href = r.href;
        if (r.ext) {
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
        } else if (String(r.href || '').startsWith('#')) {
          a.addEventListener('click', () => {
            if (window.matchMedia('(max-width: 640px)').matches) setOpen(false);
          });
        }
        rbox.appendChild(a);
      });
      el.appendChild(rbox);
    }

    if (!msg.noFeedback) {
      const fb = make('div', 'chat-feedback');
      fb.appendChild(make('span', '', 'Did this answer your question?'));
      const yes = make('button', 'chat-fb-btn', 'Yes, thanks');
      yes.type = 'button';
      const agent = make('button', 'chat-fb-btn primary', 'Speak to an agent');
      agent.type = 'button';
      yes.addEventListener('click', () => {
        fb.replaceChildren(make('span', 'chat-fb-done', 'Glad that helped! Ask anything else anytime.'));
      });
      agent.addEventListener('click', () => {
        escalateToAgent('Needs live agent after answer');
      });
      fb.append(yes, agent);
      el.appendChild(fb);
    }

    return el;
  }

  function appendBotMessage(msg) {
    const entry = Object.assign({ role: 'bot' }, msg);
    session.messages.push(entry);
    saveSession();
    const box = $('chatMessages');
    if (box) {
      box.appendChild(buildMessageEl(entry));
      scrollChatBottom();
    }
  }

  function appendUserMessage(text) {
    const entry = { role: 'user', text };
    session.messages.push(entry);
    saveSession();
    const box = $('chatMessages');
    if (box) {
      box.appendChild(buildMessageEl(entry));
      scrollChatBottom();
    }
  }

  function appendAgentMessage(senderName, text) {
    const entry = { role: 'agent', senderName: senderName || 'Asaeg-o Team', text };
    session.messages.push(entry);
    saveSession();
    const box = $('chatMessages');
    if (box) {
      box.appendChild(buildMessageEl(entry));
      scrollChatBottom();
    }
  }

  function renderFullThread() {
    const box = $('chatMessages');
    if (!box) return;
    box.replaceChildren();
    (session.messages || []).forEach((m) => box.appendChild(buildMessageEl(m)));
    scrollChatBottom();
  }

  /* 7. Main Question Router */
  async function handleUserText(rawText) {
    const text = String(rawText || '').trim();
    if (!text) return;

    appendUserMessage(text);

    // 0. If live chat session is waiting, active, or closed (reopens cleanly), forward message live
    if (session.liveToken && (session.liveStatus === 'waiting' || session.liveStatus === 'active' || session.liveStatus === 'closed')) {
      try {
        const c = getClientFn ? await getClientFn() : null;
        if (c) {
          const sent = await c.rpc('send_live_chat_message', { p_session_token: session.liveToken, p_body: text });
          if (!sent.error && sent.data === true && session.liveStatus === 'closed') {
            session.liveStatus = 'waiting';
            saveSession();
            updateHeaderStatus('Waiting for agent', false);
          }
          startLivePolling();
        }
      } catch {}
      if (session.liveStatus === 'active') return;
    }

    // 1. Direct live-agent request
    if (wantsLiveAgent(text)) {
      await escalateToAgent(text);
      return;
    }

    // 2. Order number detected anywhere in the message -> real tracking lookup
    const orderNum = extractOrderNumber(text);
    if (orderNum) {
      const res = await lookupOrder(orderNum);
      if (res.ok) {
        appendBotMessage({
          text: 'Here is the latest status for ' + res.order.order_id + ':',
          order: res.order,
          resources: [{ label: '30-Day Return Policy', href: '#policy-returns' }]
        });
      } else {
        appendBotMessage({
          text: res.error,
          resources: [{ label: 'Open Track tab', href: '#policies' }]
        });
      }
      return;
    }

    // 3. Match store policies, FAQs & sitemap + live catalog items simultaneously
    const kb = matchKnowledge(text);
    const items = searchCatalog(text);

    if (kb || items.length) {
      const answerParts = [];
      if (kb) answerParts.push(kb.answer);
      if (items.length) {
        answerParts.push(kb
          ? 'I also found matching item' + (items.length > 1 ? 's' : '') + ' in our catalog:'
          : 'Here ' + (items.length > 1 ? 'are items' : 'is an item') + ' matching “' + text + '” in our live catalog:');
      }
      const resources = kb ? kb.resources.slice() : [{ label: 'Shop All Items', href: '#shop' }];
      if (!kb && items.length) {
        resources.push({ label: 'Search web specs', href: 'https://www.google.com/search?q=' + encodeURIComponent(items[0].title), ext: true });
      }
      appendBotMessage({
        text: answerParts.join(' '),
        items: items.map((p) => ({ id: p.id, title: p.title, price: p.price, condition: p.condition, quantity: p.quantity, image: p.image })),
        resources
      });
      return;
    }

    // 4. Smart site + web fallback resources (honest, zero fake AI)
    appendBotMessage({
      text: 'I searched our storefront, policies, FAQs, and live catalog for “' + text + '”. Here are the best places to check—or tap Speak to an agent and our team will jump right in:',
      resources: [
        { label: 'Shop & Search Catalog', href: ROOT_PREFIX + '#shop' },
        { label: 'Store Policies', href: ROOT_PREFIX + 'policies/' },
        { label: 'Track Order', href: ROOT_PREFIX + 'track-order/' },
        { label: 'FAQ & Help', href: ROOT_PREFIX + 'faq/' },
        { label: 'Search Web', href: 'https://www.google.com/search?q=' + encodeURIComponent(text), ext: true }
      ]
    });
  }

  /* 8. Start / Reset Chat Flow */
  function showActiveChatView() {
    const intake = $('chatIntake');
    const thread = $('chatThreadWrap');
    const reset = $('supportReset');
    if (intake) intake.hidden = true;
    if (thread) thread.hidden = false;
    if (reset) reset.hidden = false;
    renderChips();
    renderFullThread();
  }

  function showIntakeView() {
    const intake = $('chatIntake');
    const thread = $('chatThreadWrap');
    const reset = $('supportReset');
    if (intake) intake.hidden = false;
    if (thread) thread.hidden = true;
    if (reset) reset.hidden = true;
  }

  function startChat(name, email, initialQuestion) {
    const first = String(name || '').trim().split(/\s+/)[0] || 'there';
    session = {
      started: true,
      name: String(name || '').trim().slice(0, 120),
      email: String(email || '').trim().slice(0, 200),
      messages: [],
      agentQueued: false,
      queuePos: null,
      liveToken: '',
      liveStatus: '',
      agentName: '',
      seenLiveIds: []
    };
    saveSession();
    showActiveChatView();
    appendBotMessage({
      text: 'Hi ' + first + '! I can help you track an order (paste ORD-…), find an item in stock, or answer questions about our 30-day free returns, shipping, and grading. What can I help you with today?',
      noFeedback: true
    });
    if (initialQuestion) {
      handleUserText(initialQuestion);
    } else {
      const inp = $('chatInput');
      if (inp) setTimeout(() => inp.focus(), 60);
    }
  }

  /* 9. Panel Controls */
  let fab = null;
  let panel = null;

  function setOpen(open) {
    if (!panel || !fab) return;
    panel.hidden = !open;
    fab.setAttribute('aria-expanded', String(open));
    if (open) {
      fab.classList.remove('has-reply');
      if (session.started) scrollChatBottom();
      const first = panel.querySelector('.support-pane:not([hidden]) input, .support-pane:not([hidden]) button');
      if (first) setTimeout(() => first.focus(), 50);
    } else {
      fab.focus();
    }
  }

  function bindEvents() {
    fab = $('supportFab');
    panel = $('supportPanel');
    fab.addEventListener('click', () => setOpen(panel.hidden));
    $('supportClose').addEventListener('click', () => setOpen(false));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && panel && !panel.hidden) setOpen(false);
    });

    document.querySelectorAll('.support-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    const resetBtn = $('supportReset');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        stopLivePolling();
        session = {
          started: false, name: '', email: '', messages: [],
          agentQueued: false, queuePos: null,
          liveToken: '', liveStatus: '', agentName: '', seenLiveIds: []
        };
        saveSession();
        if (fab) fab.classList.remove('has-reply');
        updateHeaderStatus(settings.hours || 'Instant help · Live agent handoff', false);
        showIntakeView();
      });
    }

    // Intake shortcuts (jump right to Track or prefill a question)
    document.querySelectorAll('[data-quick-tab]').forEach((b) => {
      b.addEventListener('click', () => switchTab(b.dataset.quickTab));
    });
    document.querySelectorAll('[data-quick-ask]').forEach((b) => {
      b.addEventListener('click', () => {
        if (!session.started) {
          startChat('Guest', '', b.dataset.quickAsk);
        } else {
          handleUserText(b.dataset.quickAsk);
        }
      });
    });

    const intakeForm = $('chatIntakeForm');
    if (intakeForm) {
      intakeForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const hp = $('supportWebsite');
        if (hp && hp.value) { intakeForm.reset(); return; }
        const name = ($('supportName').value || '').trim();
        const email = ($('supportEmail').value || '').trim();
        const st = $('intakeStatus');
        if (!name) {
          st.textContent = 'Please enter your name.';
          st.classList.add('err');
          $('supportName').focus();
          return;
        }
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          st.textContent = 'Please enter a valid email address.';
          st.classList.add('err');
          $('supportEmail').focus();
          return;
        }
        st.textContent = '';
        st.classList.remove('err');
        startChat(name, email, '');
      });
    }

    const composer = $('chatComposer');
    if (composer) {
      composer.addEventListener('submit', (e) => {
        e.preventDefault();
        const inp = $('chatInput');
        const val = (inp.value || '').trim();
        if (!val) return;
        inp.value = '';
        handleUserText(val);
      });
    }

    const trackForm = $('trackForm');
    if (trackForm) {
      trackForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const inp = $('trackOrderId');
        const btn = $('trackSubmitBtn');
        const out = $('trackResult');
        const orderId = (inp.value || '').trim().toUpperCase();
        if (!out) return;
        btn.disabled = true;
        btn.textContent = '...';
        out.replaceChildren(make('p', 'track-lead', 'Checking order status...'));
        const res = await lookupOrder(orderId);
        btn.disabled = false;
        btn.textContent = 'Track';
        if (res.ok) {
          out.replaceChildren(renderTrackCard(res.order));
        } else {
          out.replaceChildren(make('p', 'track-err', res.error));
        }
      });
    }
  }

  function init(rawSettings, getClient, getContext) {
    settings = normalize(rawSettings);
    getClientFn = getClient;
    getContextFn = getContext || null;
    const root = $('support');
    if (!root) return;

    if (!settings.enabled) {
      root.hidden = true;
      return;
    }

    root.dataset.side = settings.side;
    $('supportLabel').textContent = settings.label;
    if (settings.greeting && $('supportGreeting')) $('supportGreeting').textContent = settings.greeting;
    if (settings.hours && $('supportHours')) $('supportHours').textContent = settings.hours;

    buildChannels(settings);
    loadSession();
    if (session.started) {
      showActiveChatView();
      if (session.liveToken && (session.liveStatus === 'waiting' || session.liveStatus === 'active')) {
        updateHeaderStatus(
          session.liveStatus === 'active'
            ? ((session.agentName || 'Agent') + ' joined live chat')
            : ('Waiting for agent' + (session.queuePos ? ' · #' + session.queuePos + ' in line' : '')),
          session.liveStatus === 'active'
        );
        startLivePolling();
      }
    } else {
      showIntakeView();
    }

    if (!root.dataset.bound) {
      root.dataset.bound = '1';
      bindEvents();
    }
    root.hidden = false;
  }

  window.AsaegSupport = {
    init,
    lookupOrder,
    renderTrackCard,
    openTrack: (orderId) => {
      if (panel && fab && panel.hidden) setOpen(true);
      switchTab('track');
      if (orderId && $('trackOrderId')) {
        $('trackOrderId').value = orderId;
        const form = $('trackForm');
        if (form) form.dispatchEvent(new Event('submit', { cancelable: true }));
      }
    }
  };
})();
