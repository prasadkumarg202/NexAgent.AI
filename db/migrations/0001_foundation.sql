-- Phase 1: identity, tenancy, roles, plans, subscriptions, branding, audit.
-- Runs as the database owner. The app never connects as the owner.
create schema app;

create type org_type as enum ('platform', 'agency', 'customer');
create type org_status as enum ('active', 'suspended');
create type subscription_status as enum ('trialing', 'active', 'past_due', 'cancelled', 'expired');
create type billing_interval as enum ('month', 'year');

create function app.touch() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;

-- ---------------------------------------------------------------- identity
create table users (
  id uuid primary key default gen_random_uuid(),
  email text not null check (email = lower(email) and length(email) <= 254),
  full_name text not null check (length(full_name) between 1 and 120),
  password_hash text not null,
  status text not null default 'active' check (status in ('active', 'disabled')),
  last_login_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index users_email_key on users (email);

create table sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users on delete cascade,
  token_hash bytea not null unique,
  user_agent text,
  ip text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index sessions_user_idx on sessions (user_id);
create index sessions_expiry_idx on sessions (expires_at);

create table password_resets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users on delete cascade,
  token_hash bytea not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index password_resets_user_idx on password_resets (user_id);

-- ---------------------------------------------------------------- tenancy
create table organizations (
  id uuid primary key default gen_random_uuid(),
  type org_type not null,
  parent_id uuid references organizations on delete restrict,
  name text not null check (length(name) between 2 and 120),
  slug text not null check (slug ~ '^[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9])$'),
  status org_status not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  check ((type = 'platform') = (parent_id is null))
);
create unique index organizations_slug_key on organizations (slug);
create unique index organizations_one_platform on organizations (type) where type = 'platform';
create index organizations_parent_idx on organizations (parent_id, created_at desc);

-- Tenancy shape is fixed: platform > agency > customer, and never re-parented.
create function app.check_org_shape() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare ptype org_type;
begin
  if tg_op = 'UPDATE' then
    if new.type <> old.type or new.parent_id is distinct from old.parent_id or new.slug <> old.slug then
      raise exception 'organization type, parent and slug cannot change' using errcode = 'check_violation';
    end if;
    return new;
  end if;
  if new.type = 'platform' then return new; end if;
  select type into ptype from organizations where id = new.parent_id;
  if (new.type = 'agency' and ptype <> 'platform') or (new.type = 'customer' and ptype <> 'agency') then
    raise exception 'invalid parent for %', new.type using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger organizations_shape before insert or update on organizations for each row execute function app.check_org_shape();

create table agencies (
  org_id uuid primary key references organizations on delete cascade,
  contact_email text not null,
  commission_bps int not null default 0 check (commission_bps between 0 and 10000),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table customers (
  org_id uuid primary key references organizations on delete cascade,
  agency_id uuid not null references organizations on delete restrict,
  contact_email text not null,
  phone text,
  notes text,
  usage_limits jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index customers_agency_idx on customers (agency_id);

create function app.check_customer_agency() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from organizations where id = new.org_id and type = 'customer' and parent_id = new.agency_id) then
    raise exception 'customer does not belong to this agency' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger customers_agency before insert or update on customers for each row execute function app.check_customer_agency();

-- ---------------------------------------------------------------- roles
create table permissions (key text primary key, description text not null);
create table roles (
  key text primary key,
  scope org_type not null,
  name text not null,
  is_admin boolean not null default false
);
create table role_permissions (
  role_key text not null references roles on delete cascade,
  permission_key text not null references permissions on delete cascade,
  primary key (role_key, permission_key)
);

insert into permissions values
  ('platform.manage', 'Create agencies and run the platform'),
  ('customers.read', 'View customer accounts'),
  ('customers.write', 'Create, edit, suspend and activate customers'),
  ('members.read', 'View team members'),
  ('members.write', 'Invite, change and remove team members'),
  ('branding.write', 'Change branding'),
  ('plans.write', 'Create and edit plans and prices'),
  ('billing.read', 'View subscriptions and payments'),
  ('subscriptions.write', 'Assign plans, cancel, and record payments'),
  ('audit.read', 'View the audit log');
insert into roles values
  ('super_admin', 'platform', 'Super Admin', true),
  ('agency_admin', 'agency', 'Agency Admin', true),
  ('agency_employee', 'agency', 'Agency Employee', false),
  ('customer_admin', 'customer', 'Customer Admin', true),
  ('customer_employee', 'customer', 'Customer Employee', false);
insert into role_permissions select 'super_admin', key from permissions;
insert into role_permissions select 'agency_admin', key from permissions where key <> 'platform.manage';
insert into role_permissions values
  ('agency_employee', 'customers.read'), ('agency_employee', 'members.read'),
  ('customer_admin', 'members.read'), ('customer_admin', 'members.write'),
  ('customer_admin', 'billing.read'), ('customer_admin', 'audit.read'),
  ('customer_employee', 'members.read');

create table memberships (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations on delete cascade,
  user_id uuid not null references users on delete cascade,
  role_key text not null references roles,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, user_id)
);
create index memberships_user_idx on memberships (user_id);

create table invitations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations on delete cascade,
  email text not null check (email = lower(email)),
  role_key text not null references roles,
  token_hash bytea not null unique,
  invited_by uuid references users on delete set null,
  expires_at timestamptz not null,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index invitations_open_key on invitations (org_id, email) where accepted_at is null and revoked_at is null;

-- A role can only be held in its own kind of organization.
create function app.check_role_scope() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from roles r join organizations o on o.type = r.scope where r.key = new.role_key and o.id = new.org_id) then
    raise exception 'role % is not valid for this organization', new.role_key using errcode = 'check_violation';
  end if;
  if tg_op = 'UPDATE' and tg_table_name = 'memberships' and (new.org_id <> old.org_id or to_jsonb(new)->>'user_id' <> to_jsonb(old)->>'user_id') then
    raise exception 'a membership cannot be moved' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger memberships_check_scope before insert or update on memberships for each row execute function app.check_role_scope();
create trigger invitations_scope before insert or update on invitations for each row execute function app.check_role_scope();

-- An organization always keeps at least one admin. The org row lock makes two
-- simultaneous removals queue instead of both succeeding.
create function app.keep_one_admin() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from roles where key = old.role_key and is_admin) then return coalesce(new, old); end if;
  if tg_op = 'UPDATE' and new.role_key = old.role_key then return new; end if;
  perform 1 from organizations where id = old.org_id for update;
  if not found then return coalesce(new, old); end if;
  if not exists (select 1 from memberships m join roles r on r.key = m.role_key and r.is_admin
                 where m.org_id = old.org_id and m.id <> old.id) then
    raise exception 'last_admin' using errcode = 'P0001';
  end if;
  return coalesce(new, old);
end $$;
create trigger memberships_keep_admin before update or delete on memberships for each row execute function app.keep_one_admin();

-- ---------------------------------------------------------------- plans and billing foundation
create table pricing_plans (
  id uuid primary key default gen_random_uuid(),
  owner_org_id uuid not null references organizations on delete cascade,
  name text not null check (length(name) between 2 and 80),
  description text not null default '',
  currency char(3) not null default 'INR',
  monthly_minor bigint check (monthly_minor >= 0),
  annual_minor bigint check (annual_minor >= 0),
  setup_fee_minor bigint not null default 0 check (setup_fee_minor >= 0),
  trial_days int not null default 14 check (trial_days between 0 and 90),
  limits jsonb not null default '{}',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (monthly_minor is not null or annual_minor is not null)
);
create index pricing_plans_owner_idx on pricing_plans (owner_org_id);

create table subscriptions (
  id uuid primary key default gen_random_uuid(),
  subscriber_org_id uuid not null references organizations on delete restrict,
  seller_org_id uuid not null references organizations on delete restrict,
  plan_id uuid not null references pricing_plans on delete restrict,
  -- Snapshot: editing a plan never changes what an existing subscriber pays.
  plan_name text not null,
  currency char(3) not null,
  interval billing_interval not null,
  amount_minor bigint not null check (amount_minor >= 0),
  limits jsonb not null,
  status subscription_status not null,
  current_period_start timestamptz not null default now(),
  current_period_end timestamptz not null,
  grace_until timestamptz,
  cancel_at_period_end boolean not null default false,
  ended_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index subscriptions_one_live on subscriptions (subscriber_org_id) where status in ('trialing', 'active', 'past_due');
create index subscriptions_seller_idx on subscriptions (seller_org_id, status);
create index subscriptions_due_idx on subscriptions (status, current_period_end);

create function app.check_subscription() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from organizations where id = new.subscriber_org_id and parent_id = new.seller_org_id) then
    raise exception 'the seller must be the parent of the subscriber' using errcode = 'check_violation';
  end if;
  if not exists (select 1 from pricing_plans where id = new.plan_id and owner_org_id = new.seller_org_id) then
    raise exception 'the plan must belong to the seller' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger subscriptions_check before insert or update on subscriptions for each row execute function app.check_subscription();

create table payments (
  id uuid primary key default gen_random_uuid(),
  subscription_id uuid not null references subscriptions on delete restrict,
  subscriber_org_id uuid not null references organizations on delete restrict,
  seller_org_id uuid not null references organizations on delete restrict,
  provider text not null check (provider in ('offline', 'razorpay', 'cashfree', 'stripe')),
  provider_ref text not null check (length(provider_ref) between 3 and 200),
  amount_minor bigint not null check (amount_minor > 0),
  currency char(3) not null,
  paid_at timestamptz not null,
  recorded_by uuid references users on delete set null,
  created_at timestamptz not null default now(),
  -- The same receipt or gateway event can never be counted twice.
  unique (seller_org_id, provider, provider_ref)
);
create index payments_seller_idx on payments (seller_org_id, paid_at desc);
create index payments_subscriber_idx on payments (subscriber_org_id, paid_at desc);

-- ---------------------------------------------------------------- branding
create table white_label_settings (
  org_id uuid primary key references organizations on delete cascade,
  display_name text not null check (length(display_name) between 2 and 80),
  primary_color text not null default '#1f5fd6' check (primary_color ~ '^#[0-9a-f]{6}$'),
  secondary_color text not null default '#0e7c66' check (secondary_color ~ '^#[0-9a-f]{6}$'),
  support_email text,
  email_sender_name text,
  login_heading text,
  updated_at timestamptz not null default now()
);
create table branding_assets (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations on delete cascade,
  kind text not null check (kind in ('logo', 'favicon')),
  mime text not null check (mime in ('image/png', 'image/jpeg', 'image/webp')),
  bytes bytea not null check (octet_length(bytes) <= 524288),
  created_at timestamptz not null default now(),
  unique (org_id, kind)
);

-- ---------------------------------------------------------------- audit and outbox
create table audit_logs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid references organizations on delete set null,
  actor_user_id uuid references users on delete set null,
  action text not null,
  target_type text,
  target_id text,
  details jsonb not null default '{}',
  ip text,
  created_at timestamptz not null default now()
);
create index audit_logs_org_idx on audit_logs (org_id, created_at desc);
create index audit_logs_time_idx on audit_logs (created_at desc);

create table email_outbox (
  id uuid primary key default gen_random_uuid(),
  org_id uuid references organizations on delete cascade,
  to_email text not null,
  from_name text,
  reply_to text,
  subject text not null,
  -- Holds one-time links, so the worker blanks it once the mail is sent.
  body_text text not null,
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  sent_at timestamptz,
  failed_at timestamptz,
  last_error text,
  created_at timestamptz not null default now()
);
create index email_outbox_due_idx on email_outbox (next_attempt_at) where sent_at is null and failed_at is null;

create function app.append_only() returns trigger language plpgsql as $$
begin
  -- Foreign keys may blank a reference when a user is erased. Nothing else changes.
  if tg_op = 'UPDATE' and pg_trigger_depth() > 1 then return new; end if;
  raise exception '% is append-only', tg_table_name using errcode = 'insufficient_privilege';
end $$;
create trigger audit_append_only before update or delete on audit_logs for each row execute function app.append_only();
create trigger payments_append_only before update or delete on payments for each row execute function app.append_only();

do $$ declare t text; begin
  foreach t in array array['users','organizations','agencies','customers','memberships','pricing_plans','subscriptions','white_label_settings'] loop
    execute format('create trigger %I before update on %I for each row execute function app.touch()', t || '_touch', t);
  end loop;
end $$;
