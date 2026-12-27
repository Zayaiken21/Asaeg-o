-- =====================================================================
-- Asaeg-o Store: database setup (idempotent & safe to re-run)
-- Run this whole file in the Supabase SQL editor for your project.
-- Note: Enable pg_cron under Database > Extensions first if you want
--       the scheduled cleanup jobs in sections 5 and 7 to run.
--
-- Structure
--   1. Admins           who can open the dashboard
--   2. Items            products shown on the store (+ affiliate_url migration)
--   3. Store settings   one row of text, policies, media, promos & commerce
--   4. Product images   the public photo bucket
--   5. Support messages messages, newsletter signups & orders
--   6. Customer accounts and first admin
--   7. Visitor analytics anonymous storefront events
-- =====================================================================

-- ---------- 1. Admins ----------
create table if not exists public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);
alter table public.admins enable row level security;

drop policy if exists "admins read own row" on public.admins;
create policy "admins read own row"
  on public.admins for select
  to authenticated
  using (user_id = auth.uid());

-- ---------- 2. Items ----------
create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  sku text unique not null,
  title text not null,
  price numeric(10,2) not null check (price >= 0),
  quantity integer not null default 0 check (quantity >= 0),
  condition text,
  platform text check (platform in ('eBay', 'Facebook', 'Other')),
  description text,
  image_url text,
  source_url text,
  affiliate_url text,
  stripe_link text,
  published boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Ensure older tables created before affiliate_url existed receive the column
alter table public.products
  add column if not exists affiliate_url text;
create index if not exists products_published_created_idx on public.products (published, created_at desc);

alter table public.products enable row level security;

drop policy if exists "public read published products" on public.products;
create policy "public read published products"
  on public.products for select
  using (published = true);

drop policy if exists "admins manage products" on public.products;
create policy "admins manage products"
  on public.products for all
  to authenticated
  using (exists (select 1 from public.admins a where a.user_id = auth.uid()))
  with check (exists (select 1 from public.admins a where a.user_id = auth.uid()));

-- ---------- 3. Store settings ----------
create table if not exists public.store_settings (
  id integer primary key check (id = 1),
  settings jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.store_settings enable row level security;

insert into public.store_settings (id, settings)
values (1, '{}'::jsonb)
on conflict (id) do nothing;

drop policy if exists "public read store settings" on public.store_settings;
create policy "public read store settings"
  on public.store_settings for select
  using (true);

drop policy if exists "admins manage store settings" on public.store_settings;
create policy "admins manage store settings"
  on public.store_settings for all
  to authenticated
  using (exists (select 1 from public.admins a where a.user_id = auth.uid()))
  with check (exists (select 1 from public.admins a where a.user_id = auth.uid()));

-- ---------- 4. Product images ----------
insert into storage.buckets (id, name, public)
values ('product-images', 'product-images', true)
on conflict (id) do nothing;

drop policy if exists "public read product images" on storage.objects;
create policy "public read product images"
  on storage.objects for select
  using (bucket_id = 'product-images');

drop policy if exists "admins upload product images" on storage.objects;
create policy "admins upload product images"
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'product-images'
    and exists (select 1 from public.admins a where a.user_id = auth.uid()));

drop policy if exists "admins update product images" on storage.objects;
create policy "admins update product images"
  on storage.objects for update
  to authenticated
  using (bucket_id = 'product-images'
    and exists (select 1 from public.admins a where a.user_id = auth.uid()));

drop policy if exists "admins delete product images" on storage.objects;
create policy "admins delete product images"
  on storage.objects for delete
  to authenticated
  using (bucket_id = 'product-images'
    and exists (select 1 from public.admins a where a.user_id = auth.uid()));

-- ---------- 5. Support messages ----------
-- Anyone can send a message (with length limits). Only admins can read,
-- mark as handled, or delete messages.
create table if not exists public.support_messages (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 120),
  email text not null check (char_length(email) between 3 and 200),
  message text not null check (char_length(message) between 1 and 1000),
  page_url text check (page_url is null or char_length(page_url) <= 500),
  handled boolean not null default false,
  created_at timestamptz not null default now()
);
alter table public.support_messages enable row level security;

-- Retention: messages are kept 24 hours unless forward_email = true.
-- Orders & newsletter signups use forward_email = true so they stay permanently.
alter table public.support_messages
  add column if not exists forward_email boolean not null default false;
alter table public.support_messages
  add column if not exists expires_at timestamptz not null default (now() + interval '24 hours');
create index if not exists support_messages_expires_idx on public.support_messages (expires_at);
create index if not exists support_messages_created_idx on public.support_messages (created_at desc);

drop policy if exists "anyone can send a support message" on public.support_messages;
create policy "anyone can send a support message"
  on public.support_messages for insert
  to anon, authenticated
  with check (true);

drop policy if exists "admins read support messages" on public.support_messages;
create policy "admins read support messages"
  on public.support_messages for select
  to authenticated
  using (exists (select 1 from public.admins a where a.user_id = auth.uid()));

drop policy if exists "admins update support messages" on public.support_messages;
create policy "admins update support messages"
  on public.support_messages for update
  to authenticated
  using (exists (select 1 from public.admins a where a.user_id = auth.uid()))
  with check (exists (select 1 from public.admins a where a.user_id = auth.uid()));

drop policy if exists "admins delete support messages" on public.support_messages;
create policy "admins delete support messages"
  on public.support_messages for delete
  to authenticated
  using (exists (select 1 from public.admins a where a.user_id = auth.uid()));

-- Scheduled cleanup (requires pg_cron extension enabled in Database > Extensions)
create extension if not exists pg_cron;
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule('purge-expired-support-messages')
      where exists (select 1 from cron.job where jobname = 'purge-expired-support-messages');
    perform cron.schedule(
      'purge-expired-support-messages',
      '*/15 * * * *',
      'delete from public.support_messages where forward_email = false and expires_at < now()'
    );
  end if;
exception when others then
  raise notice 'Skipping purge-expired-support-messages cron setup: %', sqlerrm;
end $$;

-- ---------- 6. Customer accounts and first admin ----------
-- Customers sign up with email and password from the store's Account button.
-- In Authentication > Sign In / Providers, turn on email sign-ups and choose
-- whether email confirmation is required. Customers cannot change items,
-- settings or support messages.
insert into public.admins (user_id)
values ('e13a3ebb-4a05-4f59-96a6-4497ee8ec20e')
on conflict (user_id) do nothing;

-- ---------- 7. Visitor analytics ----------
-- Anonymous events only: visits, time per section, clicks. No names, emails,
-- IP addresses or cookies. Admins read them in the dashboard. Kept 90 days.
create table if not exists public.site_events (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  kind text not null check (kind in ('view', 'section', 'time', 'link', 'buy', 'checkout', 'support')),
  name text not null check (char_length(name) between 1 and 200),
  seconds integer check (seconds is null or seconds between 0 and 86400),
  source text check (source is null or char_length(source) <= 200),
  path text check (path is null or char_length(path) <= 300)
);
alter table public.site_events enable row level security;
create index if not exists site_events_created_idx on public.site_events (created_at);

drop policy if exists "anyone can record site events" on public.site_events;
create policy "anyone can record site events"
  on public.site_events for insert
  to anon, authenticated
  with check (true);

drop policy if exists "admins read site events" on public.site_events;
create policy "admins read site events"
  on public.site_events for select
  to authenticated
  using (exists (select 1 from public.admins a where a.user_id = auth.uid()));

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule('purge-old-site-events')
      where exists (select 1 from cron.job where jobname = 'purge-old-site-events');
    perform cron.schedule(
      'purge-old-site-events',
      '0 3 * * *',
      'delete from public.site_events where created_at < now() - interval ''90 days'''
    );
  end if;
exception when others then
  raise notice 'Skipping purge-old-site-events cron setup: %', sqlerrm;
end $$;

-- ---------- 8. Order tracking & live-agent queue ----------
-- Private fulfillment status & tracking numbers. Direct table access is
-- admins-only; shoppers can ONLY look up a single exact order number via
-- lookup_order_tracking() which never returns names, emails, phones, or addresses.
create table if not exists public.order_tracking (
  order_id text primary key check (char_length(order_id) between 4 and 40),
  status text not null default 'pending' check (status in (
    'pending', 'processing', 'shipped', 'delivered', 'return_label', 'refunded', 'cancelled'
  )),
  carrier text,
  tracking_number text,
  tracking_url text,
  item_title text,
  sku text,
  updated_at timestamptz not null default now()
);
alter table public.order_tracking enable row level security;

drop policy if exists "admins manage order tracking" on public.order_tracking;
create policy "admins manage order tracking"
  on public.order_tracking for all
  to authenticated
  using (exists (select 1 from public.admins a where a.user_id = auth.uid()))
  with check (exists (select 1 from public.admins a where a.user_id = auth.uid()));

-- Creates an initial 'pending' tracking row on checkout (never overwrites existing rows)
create or replace function public.register_order_tracking(
  p_order_id text,
  p_item_title text default null,
  p_sku text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_order_id is null or char_length(trim(p_order_id)) < 4 then
    return;
  end if;
  insert into public.order_tracking (order_id, status, item_title, sku, updated_at)
  values (
    upper(trim(left(p_order_id, 40))),
    'pending',
    left(coalesce(p_item_title, ''), 120),
    left(coalesce(p_sku, ''), 48),
    now()
  )
  on conflict (order_id) do nothing;
end;
$$;
grant execute on function public.register_order_tracking(text, text, text) to anon, authenticated;

-- Public single-order lookup (non-sensitive fulfillment fields only)
create or replace function public.lookup_order_tracking(p_order_id text)
returns table (
  order_id text,
  status text,
  carrier text,
  tracking_number text,
  tracking_url text,
  item_title text,
  sku text,
  updated_at timestamptz
)
language sql
security definer
stable
set search_path = public
as $$
  select
    ot.order_id,
    ot.status,
    ot.carrier,
    ot.tracking_number,
    ot.tracking_url,
    ot.item_title,
    ot.sku,
    ot.updated_at
  from public.order_tracking ot
  where ot.order_id = upper(trim(coalesce(p_order_id, '')))
  limit 1;
$$;
grant execute on function public.lookup_order_tracking(text) to anon, authenticated;

-- Public anonymous queue count for [LIVE_AGENT] handoff requests (zero personal data)
create or replace function public.get_agent_queue_position(p_created_at timestamptz default now())
returns integer
language sql
security definer
stable
set search_path = public
as $$
  select greatest(1, count(*)::integer)
  from public.support_messages
  where handled = false
    and message like '[LIVE_AGENT]%'
    and created_at <= coalesce(p_created_at, now());
$$;
grant execute on function public.get_agent_queue_position(timestamptz) to anon, authenticated;

-- ---------- 9. Live two-way support chat (shopper <-> CEO / admins) ----------
-- Direct table access is admins-only. Shoppers can ONLY read or append to their
-- own session by supplying its secret random session_token via RPCs below.
create table if not exists public.live_chat_sessions (
  id uuid primary key default gen_random_uuid(),
  session_token text unique not null check (char_length(session_token) between 16 and 128),
  visitor_name text not null check (char_length(visitor_name) between 1 and 120),
  visitor_email text not null check (char_length(visitor_email) between 3 and 200),
  status text not null default 'waiting' check (status in ('waiting', 'active', 'closed')),
  page_url text check (page_url is null or char_length(page_url) <= 500),
  assigned_admin_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.live_chat_sessions enable row level security;

create index if not exists live_chat_sessions_status_idx on public.live_chat_sessions (status, updated_at desc);

drop policy if exists "admins manage live chat sessions" on public.live_chat_sessions;
create policy "admins manage live chat sessions"
  on public.live_chat_sessions for all
  to authenticated
  using (exists (select 1 from public.admins a where a.user_id = auth.uid()))
  with check (exists (select 1 from public.admins a where a.user_id = auth.uid()));

create table if not exists public.live_chat_messages (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.live_chat_sessions(id) on delete cascade,
  sender text not null check (sender in ('visitor', 'admin', 'system')),
  sender_name text not null default 'Support',
  body text not null check (char_length(body) between 1 and 1000),
  created_at timestamptz not null default now()
);
alter table public.live_chat_messages enable row level security;

create index if not exists live_chat_messages_session_idx on public.live_chat_messages (session_id, created_at asc);

drop policy if exists "admins manage live chat messages" on public.live_chat_messages;
create policy "admins manage live chat messages"
  on public.live_chat_messages for all
  to authenticated
  using (exists (select 1 from public.admins a where a.user_id = auth.uid()))
  with check (exists (select 1 from public.admins a where a.user_id = auth.uid()));

create or replace function public.start_live_chat(
  p_session_token text,
  p_name text,
  p_email text,
  p_first_message text,
  p_page_url text default null
)
returns table (
  session_id uuid,
  queue_position integer,
  status text
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_status text;
  v_created timestamptz;
  v_pos integer;
begin
  if char_length(coalesce(p_session_token, '')) < 16 then
    raise exception 'Invalid chat session token';
  end if;

  select s.id, s.status, s.created_at
    into v_id, v_status, v_created
  from public.live_chat_sessions s
  where s.session_token = p_session_token
  limit 1;

  if v_id is null then
    insert into public.live_chat_sessions (session_token, visitor_name, visitor_email, status, page_url)
    values (
      left(p_session_token, 128),
      left(coalesce(nullif(trim(p_name), ''), 'Visitor'), 120),
      left(coalesce(nullif(trim(p_email), ''), 'unknown@example.com'), 200),
      'waiting',
      left(coalesce(p_page_url, ''), 500)
    )
    returning id, live_chat_sessions.status, created_at into v_id, v_status, v_created;
  else
    update public.live_chat_sessions
      set status = case when live_chat_sessions.status = 'closed' then 'waiting' else live_chat_sessions.status end,
          updated_at = now()
      where id = v_id
      returning live_chat_sessions.status into v_status;
  end if;

  if char_length(trim(coalesce(p_first_message, ''))) > 0 then
    insert into public.live_chat_messages (session_id, sender, sender_name, body)
    values (
      v_id,
      'visitor',
      left(coalesce(nullif(trim(p_name), ''), 'Visitor'), 80),
      left(trim(p_first_message), 1000)
    );
  end if;

  select greatest(1, count(*)::integer)
    into v_pos
  from public.live_chat_sessions s
  where s.status = 'waiting'
    and s.created_at <= v_created;

  return query select v_id, v_pos, v_status;
end;
$$;
grant execute on function public.start_live_chat(text, text, text, text, text) to anon, authenticated;

create or replace function public.send_live_chat_message(
  p_session_token text,
  p_body text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_session public.live_chat_sessions%rowtype;
begin
  if char_length(trim(coalesce(p_body, ''))) = 0 then
    return false;
  end if;

  select * into v_session
  from public.live_chat_sessions
  where session_token = p_session_token
  limit 1;

  if v_session.id is null then
    return false;
  end if;

  insert into public.live_chat_messages (session_id, sender, sender_name, body)
  values (v_session.id, 'visitor', left(v_session.visitor_name, 80), left(trim(p_body), 1000));

  update public.live_chat_sessions
    set status = case when status = 'closed' then 'waiting' else status end,
        updated_at = now()
    where id = v_session.id;

  return true;
end;
$$;
grant execute on function public.send_live_chat_message(text, text) to anon, authenticated;

create or replace function public.get_live_chat_messages(p_session_token text)
returns table (
  id uuid,
  sender text,
  sender_name text,
  body text,
  created_at timestamptz,
  session_status text,
  queue_position integer
)
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_session public.live_chat_sessions%rowtype;
  v_pos integer := 0;
begin
  select * into v_session
  from public.live_chat_sessions
  where session_token = p_session_token
  limit 1;

  if v_session.id is null then
    return;
  end if;

  if v_session.status = 'waiting' then
    select greatest(1, count(*)::integer) into v_pos
    from public.live_chat_sessions s
    where s.status = 'waiting' and s.created_at <= v_session.created_at;
  end if;

  return query
  select sub.id, sub.sender, sub.sender_name, sub.body, sub.created_at, sub.session_status, sub.queue_position
  from (
    select
      m.id,
      m.sender,
      m.sender_name,
      m.body,
      m.created_at,
      v_session.status as session_status,
      v_pos as queue_position
    from public.live_chat_messages m
    where m.session_id = v_session.id
    order by m.created_at desc
    limit 100
  ) sub
  order by sub.created_at asc;
end;
$$;
grant execute on function public.get_live_chat_messages(text) to anon, authenticated;

-- Optional non-breaking labels for CEO vs. Admin reply tags in the dashboard.
-- Every user in public.admins (both CEO and Admin) has full live chat reply access.
alter table public.admins
  add column if not exists role text not null default 'admin';
alter table public.admins
  add column if not exists display_name text;

-- Mark your first admin account as CEO (safe to re-run):
update public.admins
  set role = 'ceo', display_name = coalesce(nullif(display_name, ''), 'CEO')
  where user_id = 'e13a3ebb-4a05-4f59-96a6-4497ee8ec20e';

-- To grant another admin live chat & dashboard access later, run:
-- insert into public.admins (user_id, role, display_name)
-- values ('<supabase-auth-user-uuid>', 'admin', 'Support Team')
-- on conflict (user_id) do nothing;



