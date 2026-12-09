-- Losub back end, part 1: tables.
-- Money is stored in kobo (1 naira = 100 kobo), the same as the old back end.

create type public.user_role      as enum ('member', 'admin', 'owner');
create type public.plan_kind      as enum ('managed', 'login');
create type public.group_status   as enum ('active', 'closed');
create type public.member_role    as enum ('member', 'manager');
create type public.payment_status as enum ('paid', 'pending', 'defaulted');

-- People ----------------------------------------------------------------
create table public.profiles (
  id                uuid primary key references auth.users (id) on delete cascade,
  full_name         text not null default '',
  email             text not null,
  phone             text,
  role              public.user_role not null default 'member',
  suspended         boolean not null default false,
  terms_accepted_at timestamptz,
  created_at        timestamptz not null default now()
);
create unique index profiles_email_key on public.profiles (lower(email));

create table public.wallets (
  user_id      uuid primary key references public.profiles (id) on delete cascade,
  balance_kobo bigint not null default 0 check (balance_kobo >= 0),
  updated_at   timestamptz not null default now()
);

create table public.wallet_transactions (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  type        text not null check (type in
                ('fund', 'fund_fee', 'plan_payment', 'airtime', 'data', 'airtime_fee', 'data_fee', 'refund', 'adjustment')),
  description text not null default '',
  amount_kobo bigint not null,                -- positive = credit, negative = debit
  status      text not null default 'success' check (status in ('pending', 'success', 'failed')),
  reference   text,
  created_at  timestamptz not null default now()
);
create unique index wallet_tx_reference_key on public.wallet_transactions (reference) where reference is not null;
create index wallet_tx_user_idx on public.wallet_transactions (user_id, created_at desc);

-- Plans and groups --------------------------------------------------------
create table public.plans (
  id                  bigint generated always as identity primary key,
  name                text not null check (length(trim(name)) > 0),
  logo                text,
  color               text check (color is null or color ~ '^#[0-9a-fA-F]{3,8}$'),
  kind                public.plan_kind not null default 'managed',
  solo_price_kobo     bigint not null check (solo_price_kobo > 0),
  price_per_seat_kobo bigint not null check (price_per_seat_kobo > 0),
  family_price_kobo   bigint not null check (family_price_kobo > 0),  -- what Losub pays: never shown to members
  default_seats       smallint not null default 4 check (default_seats between 1 and 20),
  training_video_url  text,
  is_active           boolean not null default true,
  owner_id            uuid references public.profiles (id) on delete set null,
  created_at          timestamptz not null default now()
);

create table public.groups (
  id                  bigint generated always as identity primary key,
  plan_id             bigint not null references public.plans (id) on delete cascade,
  manager_id          uuid not null references public.profiles (id),
  seats_total         smallint not null check (seats_total >= 1),
  price_per_seat_kobo bigint not null check (price_per_seat_kobo > 0),
  status              public.group_status not null default 'active',
  access_link         text,
  exit_requested      boolean not null default false,
  exit_reason         text,
  exit_requested_at   timestamptz,
  created_at          timestamptz not null default now()
);
create index groups_plan_status_idx on public.groups (plan_id, status);
create index groups_manager_idx on public.groups (manager_id);

create table public.group_members (
  id                bigint generated always as identity primary key,
  group_id          bigint not null references public.groups (id) on delete cascade,
  user_id           uuid not null references public.profiles (id) on delete cascade,
  role              public.member_role not null default 'member',
  payment_status    public.payment_status not null default 'paid',
  next_payment_date timestamptz,
  joined_at         timestamptz not null default now(),
  unique (group_id, user_id)
);
create index group_members_user_idx on public.group_members (user_id);
create unique index one_manager_per_group on public.group_members (group_id) where role = 'manager';

create table public.waitlist (
  plan_id     bigint not null references public.plans (id) on delete cascade,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  created_at  timestamptz not null default now(),
  notified_at timestamptz,
  primary key (plan_id, user_id)
);

-- Messages, notifications, audit ---------------------------------------------
create table public.messages (
  id          bigint generated always as identity primary key,
  group_id    bigint not null references public.groups (id) on delete cascade,
  thread      text not null default 'group' check (thread in ('group', 'support')),
  sender_id   uuid references public.profiles (id) on delete set null,
  sender_role text not null default 'member' check (sender_role in ('member', 'manager', 'admin')),
  sender_name text not null default '',
  body        text not null check (length(body) between 1 and 1000),
  created_at  timestamptz not null default now()
);
create index messages_thread_idx on public.messages (group_id, thread, created_at);

create table public.notifications (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  text       text not null,
  type       text not null default 'general',
  link       text,
  read       boolean not null default false,
  created_at timestamptz not null default now()
);
create index notifications_user_idx on public.notifications (user_id, created_at desc);

create table public.audit_log (
  id          bigint generated always as identity primary key,
  actor_id    uuid not null references public.profiles (id),
  action      text not null,
  target_type text,
  target_id   text,
  details     text,
  created_at  timestamptz not null default now()
);

-- Manager identity checks ------------------------------------------------------
create table public.verifications (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  status      text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  doc_path    text not null,
  note        text,
  reviewed_by uuid references public.profiles (id),
  reviewed_at timestamptz,
  created_at  timestamptz not null default now()
);
create unique index one_pending_verification on public.verifications (user_id) where status = 'pending';

-- Settings, email queue, reminder log ---------------------------------------------
create table public.app_settings (
  key         text primary key,
  value       bigint not null,
  description text not null default ''
);

insert into public.app_settings (key, value, description) values
  ('funding_fee_kobo',             5000,  'Flat fee taken from every wallet funding'),
  ('min_funding_kobo',             10000, 'Smallest wallet funding amount'),
  ('min_airtime_kobo',             5000,  'Smallest airtime purchase'),
  ('manager_charge_percent',       50,    'Share of the seat price a manager pays'),
  ('billing_cycle_days',           28,    'Days between payments'),
  ('message_ttl_hours',            24,    'Chat messages are deleted after this many hours'),
  ('require_manager_verification', 0,     '1 = managers must be verified before opening a group');

create table public.email_outbox (
  id         bigint generated always as identity primary key,
  to_email   text not null,
  subject    text not null,
  body       text not null,
  kind       text not null default 'general',
  created_at timestamptz not null default now(),
  sent_at    timestamptz,
  attempts   int not null default 0,
  last_error text
);
create index email_outbox_pending_idx on public.email_outbox (created_at) where sent_at is null;

create table public.reminder_log (
  member_id   bigint not null references public.group_members (id) on delete cascade,
  due_date    date not null,
  days_before smallint not null,
  sent_at     timestamptz not null default now(),
  primary key (member_id, due_date, days_before)
);

-- A profile and a wallet are created for every new sign-up -------------------------
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, full_name, email, terms_accepted_at)
  values (
    new.id,
    coalesce(nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''), nullif(trim(new.raw_user_meta_data ->> 'name'), ''), ''),
    lower(new.email),
    case when new.raw_user_meta_data ->> 'terms_accepted' = 'true' then now() end
  );
  insert into public.wallets (user_id) values (new.id);
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();
