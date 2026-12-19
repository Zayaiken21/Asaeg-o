-- Run this whole file once in the Supabase SQL editor for your project.
-- Everything the store shows (items, settings, images, customer accounts) lives in Supabase.

-- ---------- Admins ----------
create table if not exists public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);
alter table public.admins enable row level security;

create policy "admins read own row"
  on public.admins for select
  to authenticated
  using (user_id = auth.uid());

-- ---------- Items ----------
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

-- ---------- Store settings (replaces products.json) ----------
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

-- ---------- Product images (Supabase Storage) ----------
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

-- ---------- Customer accounts ----------
-- Customers sign up with email and password through Supabase Auth (see the store's Account button).
-- Turn on email sign-ups in Authentication > Sign In / Providers, and choose whether
-- email confirmation is required. Customers can only read their own auth record;
-- nothing in this file lets customers change items or settings.

-- ---------- Grant yourself admin ----------
-- 1. In Authentication > Users, create your admin user (email and password).
-- 2. Copy its User UID and run:
--    insert into public.admins (user_id) values ('PASTE-USER-UID-HERE');
