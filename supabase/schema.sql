-- Run this once in the Supabase SQL editor for your project.

create table if not exists public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);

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
alter table public.admins enable row level security;

-- Anyone can read published items.
create policy "public read published products"
  on public.products for select
  using (published = true);

-- Only signed-in admins can add, change or delete items.
create policy "admins manage products"
  on public.products for all
  to authenticated
  using (exists (select 1 from public.admins a where a.user_id = auth.uid()))
  with check (exists (select 1 from public.admins a where a.user_id = auth.uid()));

-- Admins can see the admin list only for themselves.
create policy "admins read own row"
  on public.admins for select
  to authenticated
  using (user_id = auth.uid());

-- After you create your admin user in Supabase Auth (Authentication > Users),
-- grant admin rights with its user id:
--   insert into public.admins (user_id) values ('PASTE-USER-UUID-HERE');
