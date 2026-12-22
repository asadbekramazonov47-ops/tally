-- Tally: everything lives in its own schema, which the public REST API does not expose.
create schema tallybook;
revoke all on schema tallybook from public;

create table tallybook.shops (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null check (length(name) between 1 and 40),
  late_days int not null default 30 check (late_days between 1 and 365),
  every_days int not null default 3 check (every_days between 1 and 60),
  tpl text not null default '' check (length(tpl) <= 700),
  auto boolean not null default true,
  hour int not null default 10 check (hour between 0 and 23),
  created_at timestamptz not null default now()
);
create table tallybook.users (
  tg_id bigint primary key,
  name text not null default '',
  lang text not null default 'uz' check (lang in ('uz','uzc','ru','en')),
  shop_id uuid references tallybook.shops(id) on delete set null,
  role text check (role in ('owner','seller')),
  state jsonb,
  tries int not null default 0,
  tries_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index on tallybook.users (shop_id);
create table tallybook.customers (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references tallybook.shops(id) on delete cascade,
  name text not null check (length(name) between 1 and 40),
  key text not null,
  phone text not null default '',
  tg text not null default '',
  snooze timestamptz,
  tg_id bigint,
  link_token text not null unique,
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);
create unique index on tallybook.customers (shop_id, key) where deleted_at is null;
create index on tallybook.customers (tg_id) where tg_id is not null;
create table tallybook.entries (
  id uuid primary key,
  customer_id uuid not null references tallybook.customers(id) on delete cascade,
  type text not null check (type in ('d','p')),
  amount bigint not null check (amount between 1 and 100000000000),
  note text not null default '' check (length(note) <= 80),
  due date,
  by_tg bigint not null,
  by_name text not null default '',
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  deleted_by bigint
);
create index on tallybook.entries (customer_id);
create table tallybook.reminders (
  id bigint generated always as identity primary key,
  customer_id uuid not null references tallybook.customers(id) on delete cascade,
  kind text not null check (kind in ('hand','bot','auto')),
  by_name text not null default '',
  at timestamptz not null default now()
);
create index on tallybook.reminders (customer_id, at);
-- One row: the site's address, and the key the database shows the function for setup and the hourly job. The bot's token is an Edge Function secret, never stored here.
create table tallybook.config (
  one boolean primary key default true check (one),
  cron_key text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  web_url text not null default ''
);
create table tallybook.drafts (
  id uuid primary key default gen_random_uuid(),
  tg_id bigint not null,
  payload jsonb not null,
  created_at timestamptz not null default now()
);
create table tallybook.logins (
  id text primary key,
  secret_hash text not null unique,
  code text not null,
  tg_id bigint,
  created_at timestamptz not null default now()
);
create table tallybook.sessions (
  token_hash text primary key,
  tg_id bigint not null references tallybook.users(tg_id) on delete cascade,
  expires_at timestamptz not null
);

alter table tallybook.shops enable row level security;
alter table tallybook.users enable row level security;
alter table tallybook.customers enable row level security;
alter table tallybook.entries enable row level security;
alter table tallybook.reminders enable row level security;
alter table tallybook.config enable row level security;
alter table tallybook.drafts enable row level security;
alter table tallybook.logins enable row level security;
alter table tallybook.sessions enable row level security;
insert into tallybook.config default values;
