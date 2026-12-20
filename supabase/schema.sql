-- =====================================================================
-- Asaeg-o Store: database setup
-- Run this whole file once in the Supabase SQL editor for your project.
--
-- Structure
--   1. Admins           who can open the dashboard
--   2. Items            products shown on the store
--   3. Store settings   one row of text, policies and support options
--   4. Product images   the public photo bucket
--   5. Support messages messages sent from the support form
--   6. Customer accounts and first admin
-- =====================================================================

-- ---------- 1. Admins ----------
create table if not exists public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);
alter table public.admins enable row level security;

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
alter table public.products enable row level security;

create policy "public read published products"
  on public.products for select
  using (published = true);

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

create policy "public read store settings"
  on public.store_settings for select
  using (true);

create policy "admins manage store settings"
  on public.store_settings for all
  to authenticated
  using (exists (select 1 from public.admins a where a.user_id = auth.uid()))
  with check (exists (select 1 from public.admins a where a.user_id = auth.uid()));

-- ---------- 4. Product images ----------
insert into storage.buckets (id, name, public)
values ('product-images', 'product-images', true)
on conflict (id) do nothing;

create policy "public read product images"
  on storage.objects for select
  using (bucket_id = 'product-images');

create policy "admins upload product images"
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'product-images'
    and exists (select 1 from public.admins a where a.user_id = auth.uid()));

create policy "admins update product images"
  on storage.objects for update
  to authenticated
  using (bucket_id = 'product-images'
    and exists (select 1 from public.admins a where a.user_id = auth.uid()));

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

-- Retention: messages are kept 24 hours unless the sender asked for an email
-- copy (forward_email = true). A scheduled job deletes the rest every 15 minutes.
alter table public.support_messages
  add column if not exists forward_email boolean not null default false;
alter table public.support_messages
  add column if not exists expires_at timestamptz not null default (now() + interval '24 hours');
create index if not exists support_messages_expires_idx on public.support_messages (expires_at);

create extension if not exists pg_cron;
select cron.schedule(
  'purge-expired-support-messages',
  '*/15 * * * *',
  $$delete from public.support_messages where forward_email = false and expires_at < now()$$
);

create policy "anyone can send a support message"
  on public.support_messages for insert
  to anon, authenticated
  with check (true);

create policy "admins read support messages"
  on public.support_messages for select
  to authenticated
  using (exists (select 1 from public.admins a where a.user_id = auth.uid()));

create policy "admins update support messages"
  on public.support_messages for update
  to authenticated
  using (exists (select 1 from public.admins a where a.user_id = auth.uid()))
  with check (exists (select 1 from public.admins a where a.user_id = auth.uid()));

create policy "admins delete support messages"
  on public.support_messages for delete
  to authenticated
  using (exists (select 1 from public.admins a where a.user_id = auth.uid()));

-- ---------- 6. Customer accounts and first admin ----------
-- Customers sign up with email and password from the store's Account button.
-- In Authentication > Sign In / Providers, turn on email sign-ups and choose
-- whether email confirmation is required. Customers cannot change items,
-- settings or support messages.
--
-- To make yourself an admin:
--   1. In Authentication > Users, create your admin user (email and password).
--   2. Copy its User UID and run:
--      insert into public.admins (user_id) values ('PASTE-USER-UID-HERE');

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

create policy "anyone can record site events"
  on public.site_events for insert
  to anon, authenticated
  with check (true);

create policy "admins read site events"
  on public.site_events for select
  to authenticated
  using (exists (select 1 from public.admins a where a.user_id = auth.uid()));

select cron.schedule(
  'purge-old-site-events',
  '0 3 * * *',
  $$delete from public.site_events where created_at < now() - interval '90 days'$$
);
