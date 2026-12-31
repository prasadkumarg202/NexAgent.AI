-- Usage metering, reseller pricing, invoices, prepaid credits and online payments.
-- Money moves only inside the functions below. The app role can't insert an invoice,
-- a gateway payment, a credit or a usage row directly.

insert into permissions values
  ('billing.pay', 'Pay invoices, buy credits and edit billing details'),
  ('payments.setup', 'Connect a payment gateway');
insert into role_permissions values
  ('super_admin', 'billing.pay'), ('agency_admin', 'billing.pay'), ('customer_admin', 'billing.pay'),
  ('super_admin', 'payments.setup'), ('agency_admin', 'payments.setup');

-- ---------------------------------------------------------------- pricing
-- rates (minor units): per100Messages, perVoiceMinute, perExtraAgent, perExtraSeat.
-- A plan limit with a rate is an included amount, and anything above it is charged.
-- A limit without a rate is a hard stop.
alter table pricing_plans
  add column rates jsonb not null default '{}',
  add column usage_billing text not null default 'invoice' check (usage_billing in ('invoice', 'credits'));
alter table subscriptions
  add column rates jsonb not null default '{}',
  add column usage_billing text not null default 'invoice' check (usage_billing in ('invoice', 'credits')),
  add column setup_fee_minor bigint not null default 0 check (setup_fee_minor >= 0),
  -- Usage before this moment has been billed. It only moves forward, so nothing is charged twice or missed.
  add column usage_from timestamptz not null default now();

create table billing_profiles (
  org_id uuid primary key references organizations on delete cascade,
  legal_name text not null check (length(legal_name) between 2 and 160),
  address text not null default '',
  state_code char(2) check (state_code ~ '^[0-9]{2}$'),
  gstin text check (gstin ~ '^[0-9]{2}[A-Z0-9]{13}$'),
  tax_bps int not null default 0 check (tax_bps between 0 and 5000),
  sac_code text check (sac_code ~ '^[0-9]{4,8}$'),
  invoice_prefix text not null default 'INV' check (invoice_prefix ~ '^[A-Z0-9]{1,3}$'),
  updated_at timestamptz not null default now(),
  check (gstin is null or state_code = left(gstin, 2)),
  check (tax_bps = 0 or gstin is not null)
);
create trigger billing_profiles_touch before update on billing_profiles for each row execute function app.touch();

-- ---------------------------------------------------------------- usage
create table usage_records (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references organizations on delete restrict,
  agency_id uuid not null references organizations on delete restrict,
  event_key text not null check (length(event_key) between 1 and 200),
  source text not null check (source in ('playground', 'widget', 'api', 'whatsapp', 'voice', 'embedding')),
  agent_id uuid,
  conversation_id uuid,
  provider text,
  model text,
  messages int not null default 0 check (messages >= 0),
  input_tokens bigint not null default 0 check (input_tokens >= 0),
  output_tokens bigint not null default 0 check (output_tokens >= 0),
  embedding_tokens bigint not null default 0 check (embedding_tokens >= 0),
  voice_seconds int not null default 0 check (voice_seconds >= 0),
  cost_usd_micros bigint not null default 0 check (cost_usd_micros >= 0),
  occurred_at timestamptz not null,
  unique (customer_id, event_key)
);
create index usage_records_customer_idx on usage_records (customer_id, occurred_at) include (messages, voice_seconds);
create index usage_records_agency_idx on usage_records (agency_id, occurred_at) include (messages, voice_seconds);
create index usage_records_time_idx on usage_records (occurred_at);
create trigger usage_append_only before update or delete on usage_records for each row execute function app.append_only();

-- ---------------------------------------------------------------- invoices
create table invoice_counters (
  seller_org_id uuid not null references organizations on delete restrict,
  series text not null,
  last_number int not null,
  primary key (seller_org_id, series)
);
create table invoices (
  id uuid primary key default gen_random_uuid(),
  seller_org_id uuid not null references organizations on delete restrict,
  subscriber_org_id uuid not null references organizations on delete restrict,
  subscription_id uuid references subscriptions on delete restrict,
  kind text not null check (kind in ('subscription', 'usage', 'credit')),
  number text not null check (length(number) <= 16),
  status text not null default 'open' check (status in ('open', 'paid', 'void')),
  currency char(3) not null,
  lines jsonb not null,
  subtotal_minor bigint not null check (subtotal_minor > 0),
  taxes jsonb not null default '[]',
  total_minor bigint not null check (total_minor >= subtotal_minor),
  -- Names, addresses and GST numbers as they were on the day.
  seller jsonb not null,
  buyer jsonb not null,
  period_start timestamptz,
  period_end timestamptz,
  issued_at timestamptz not null default now(),
  due_at timestamptz not null,
  paid_at timestamptz,
  paid_with text check (paid_with in ('payment', 'credits')),
  voided_at timestamptz,
  void_reason text,
  notified_at timestamptz,
  unique (seller_org_id, number),
  check ((status = 'paid') = (paid_at is not null)), check ((status = 'void') = (voided_at is not null))
);
create index invoices_subscriber_idx on invoices (subscriber_org_id, issued_at desc);
create index invoices_seller_idx on invoices (seller_org_id, issued_at desc);
create index invoices_unmailed_idx on invoices (issued_at) where notified_at is null;
create unique index invoices_one_open_renewal on invoices (subscription_id) where kind = 'subscription' and status = 'open';

create function app.guard_invoice() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'invoices cannot be deleted' using errcode = 'insufficient_privilege'; end if;
  if (to_jsonb(new) - array['status','paid_at','paid_with','voided_at','void_reason','notified_at']) is distinct from
     (to_jsonb(old) - array['status','paid_at','paid_with','voided_at','void_reason','notified_at'])
     or (old.status <> 'open' and (new.status, new.paid_at, new.paid_with, new.voided_at) is distinct from (old.status, old.paid_at, old.paid_with, old.voided_at)) then
    raise exception 'an issued invoice cannot be changed' using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;
create trigger invoices_guard before update or delete on invoices for each row execute function app.guard_invoice();

-- What was measured and charged for each closed stretch of usage. This is also the customer's usage report.
create table usage_statements (
  id uuid primary key default gen_random_uuid(),
  subscription_id uuid not null references subscriptions on delete restrict,
  subscriber_org_id uuid not null references organizations on delete restrict,
  seller_org_id uuid not null references organizations on delete restrict,
  plan_name text not null,
  currency char(3) not null,
  from_at timestamptz not null,
  to_at timestamptz not null,
  messages bigint not null,
  voice_seconds bigint not null,
  input_tokens bigint not null,
  output_tokens bigint not null,
  embedding_tokens bigint not null,
  charges jsonb not null,
  amount_minor bigint not null,
  invoice_id uuid references invoices on delete restrict,
  mailed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (subscription_id, from_at),
  check (from_at < to_at)
);
create index usage_statements_org_idx on usage_statements (subscriber_org_id, from_at desc);

alter table payments alter column subscription_id drop not null, add column invoice_id uuid references invoices on delete restrict;
create index payments_invoice_idx on payments (invoice_id);
create table refunds (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null references payments on delete restrict,
  subscriber_org_id uuid not null references organizations on delete restrict,
  seller_org_id uuid not null references organizations on delete restrict,
  provider_ref text not null,
  amount_minor bigint not null check (amount_minor > 0),
  created_at timestamptz not null default now(),
  unique (seller_org_id, provider_ref)
);
create index refunds_payment_idx on refunds (payment_id);
create trigger refunds_append_only before update or delete on refunds for each row execute function app.append_only();

-- ---------------------------------------------------------------- prepaid credits
create table credit_wallets (
  subscriber_org_id uuid primary key references organizations on delete restrict,
  seller_org_id uuid not null references organizations on delete restrict,
  balance_minor bigint not null default 0 check (balance_minor >= 0),
  low_balance_minor bigint not null default 50000 check (low_balance_minor >= 0),
  low_notified_at timestamptz,
  updated_at timestamptz not null default now()
);
create trigger credit_wallets_touch before update on credit_wallets for each row execute function app.touch();
create table credit_entries (
  id uuid primary key default gen_random_uuid(),
  subscriber_org_id uuid not null references organizations on delete restrict,
  seller_org_id uuid not null references organizations on delete restrict,
  delta_minor bigint not null check (delta_minor <> 0),
  balance_after_minor bigint not null,
  reason text not null check (reason in ('top_up', 'invoice', 'overpayment')),
  invoice_id uuid references invoices on delete restrict,
  payment_id uuid references payments on delete restrict,
  created_at timestamptz not null default clock_timestamp()
);
create index credit_entries_org_idx on credit_entries (subscriber_org_id, created_at desc);
create trigger credits_append_only before update or delete on credit_entries for each row execute function app.append_only();

-- ---------------------------------------------------------------- gateways
create table payment_gateways (
  org_id uuid not null references organizations on delete cascade,
  provider text not null check (provider in ('razorpay')),
  key_id text not null,
  key_secret_enc text not null,
  webhook_secret_enc text not null,
  is_active boolean not null default true,
  updated_at timestamptz not null default now(),
  primary key (org_id, provider)
);
create trigger payment_gateways_touch before update on payment_gateways for each row execute function app.touch();
create table payment_attempts (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references invoices on delete restrict,
  subscriber_org_id uuid not null references organizations on delete restrict,
  seller_org_id uuid not null references organizations on delete restrict,
  provider text not null,
  provider_ref text not null,
  url text not null,
  status text not null default 'created' check (status in ('created', 'paid', 'expired')),
  expires_at timestamptz not null,
  next_check_at timestamptz not null default now() + interval '10 minutes',
  checks int not null default 0,
  created_at timestamptz not null default now(),
  unique (provider, provider_ref)
);
create index payment_attempts_invoice_idx on payment_attempts (invoice_id);
create index payment_attempts_open_idx on payment_attempts (next_check_at) where status = 'created';
-- Webhooks wait here. The worker checks the signature again before any money is counted.
create table webhook_events (
  id uuid primary key default gen_random_uuid(),
  seller_org_id uuid not null references organizations on delete cascade,
  provider text not null,
  event_id text not null check (length(event_id) between 1 and 200),
  signature text not null,
  body text not null,
  received_at timestamptz not null default now(),
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  processed_at timestamptz,
  outcome text,
  unique (seller_org_id, provider, event_id)
);
create index webhook_events_due_idx on webhook_events (next_attempt_at) where processed_at is null;

-- ================================================================ functions
create function app.month_start(t timestamptz) returns timestamptz language sql stable as $$
  select date_trunc('month', t at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata' $$;
create function app.next_month(t timestamptz) returns timestamptz language sql stable as $$
  select (date_trunc('month', t at time zone 'Asia/Kolkata') + interval '1 month') at time zone 'Asia/Kolkata' $$;
create function app.plus_interval(t timestamptz, i billing_interval) returns timestamptz language sql stable as $$
  select t + case i when 'year' then interval '1 year' else interval '1 month' end $$;

-- People may touch only accounts they can reach, and the visitor role only its one customer. Jobs may touch any.
create function app.may(p_org uuid, p_perm text) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(case session_user when 'agentops_app' then p_org in (select app.org_ids(p_perm)) when 'agentops_runtime' then p_org = app.tenant_id() and p_perm is null
    when 'agentops_auth' then false else true end, false) $$;
create function app.is_member(p_org uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from memberships where org_id = p_org and user_id = app.user_id()) $$;
create function app.require_seller(p_sub uuid) returns void language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from subscriptions s where s.id = p_sub and app.may(s.seller_org_id, 'subscriptions.write')) then
    raise exception 'not the seller' using errcode = 'insufficient_privilege'; end if;
end $$;

create function app.record_usage(p_customer uuid, p_event_key text, p_source text, p_agent uuid, p_conversation uuid, p_provider text, p_model text,
  p_messages int, p_input_tokens bigint, p_output_tokens bigint, p_embedding_tokens bigint, p_voice_seconds int, p_cost_usd_micros bigint)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare v_agency uuid; n int;
begin
  if not app.may(p_customer, null) then raise exception 'not your account' using errcode = 'insufficient_privilege'; end if;
  select parent_id into v_agency from organizations where id = p_customer and type = 'customer';
  if v_agency is null then raise exception 'usage belongs to a customer account' using errcode = 'check_violation'; end if;
  -- Closing a period locks these rows, so a record lands wholly before or wholly after the cut.
  perform 1 from subscriptions where subscriber_org_id in (p_customer, v_agency) and ended_at is null order by id for share;
  insert into usage_records (customer_id, agency_id, event_key, source, agent_id, conversation_id, provider, model, messages, input_tokens, output_tokens, embedding_tokens, voice_seconds, cost_usd_micros, occurred_at)
  values (p_customer, v_agency, p_event_key, p_source, p_agent, p_conversation, p_provider, p_model, coalesce(p_messages, 0), coalesce(p_input_tokens, 0), coalesce(p_output_tokens, 0),
          coalesce(p_embedding_tokens, 0), coalesce(p_voice_seconds, 0), coalesce(p_cost_usd_micros, 0), clock_timestamp())
  on conflict (customer_id, event_key) do nothing;
  get diagnostics n = row_count;
  return n = 1;
end $$;

-- One rule for screens, limits and invoices. An agency's usage is the sum of its customers' usage.
-- included is null when unlimited. A plan that doesn't mention voice includes none.
create function app.usage_charges(p_sub uuid, p_from timestamptz, p_to timestamptz)
returns table (metric text, used bigint, included bigint, extra bigint, rate_minor bigint, amount_minor bigint)
language sql stable set search_path = public, pg_temp as $$
  with s as (select * from subscriptions where id = p_sub),
  u as (select coalesce(sum(r.messages), 0)::bigint m, ceil(coalesce(sum(r.voice_seconds), 0) / 60.0)::bigint v from s
        join organizations o on o.id = s.subscriber_org_id
        left join lateral (
          select messages, voice_seconds from usage_records where o.type = 'customer' and customer_id = o.id and occurred_at >= p_from and occurred_at < p_to
          union all
          select messages, voice_seconds from usage_records where o.type = 'agency' and agency_id = o.id and occurred_at >= p_from and occurred_at < p_to) r on true),
  x as (
    select 'messages' metric, u.m used, (s.limits->>'messagesPerMonth')::bigint included, (s.rates->>'per100Messages')::bigint rate, 100 per, s.status from s, u
    union all
    select 'voice_minutes', u.v, case when s.limits ? 'voiceMinutesPerMonth' then (s.limits->>'voiceMinutesPerMonth')::bigint else 0 end, (s.rates->>'perVoiceMinute')::bigint, 1, s.status from s, u)
  select metric, used, included, greatest(used - included, 0), rate,
         case when status = 'trialing' then 0 else coalesce(round(greatest(used - included, 0) * rate / per::numeric), 0)::bigint end
  from x
$$;

-- ---------------------------------------------------------------- limits
create function app.check_allowance(p_customer uuid, p_voice boolean default false) returns table (allowed boolean, reason text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare o organizations%rowtype; s subscriptions%rowtype; c record; why text; v_cap bigint; v_used bigint; v_due bigint; v_tax int; v_next uuid := p_customer; v_first boolean := true;
begin
  if not app.may(p_customer, null) then raise exception 'not your account' using errcode = 'insufficient_privilege'; end if;
  loop
    why := null;
    select * into o from organizations where id = v_next;
    if not found or o.type = 'platform' then exit; end if;
    select * into s from subscriptions where subscriber_org_id = o.id and status in ('trialing', 'active', 'past_due');
    if o.status <> 'active' or o.deleted_at is not null then why := 'account_suspended';
    elsif s.id is null or (s.cancel_at_period_end and s.current_period_end <= now()) then why := 'no_subscription';
    elsif s.status = 'past_due' and (s.current_period_end <= s.current_period_start or s.grace_until <= now()) then why := 'payment_required';
    elsif exists (select 1 from invoices i where i.subscription_id = s.id and i.kind = 'usage' and i.status = 'open' and i.due_at < now() - interval '7 days') then why := 'invoice_overdue';
    else
      select * into c from app.usage_charges(s.id, s.usage_from, 'infinity') x where x.metric = case when p_voice then 'voice_minutes' else 'messages' end;
      if c.used >= c.included then
        if c.rate_minor is null or s.status = 'trialing' then why := case when p_voice then 'voice_limit' else 'message_limit' end;
        elsif s.usage_billing = 'credits' then
          select coalesce(sum(x.amount_minor), 0) into v_due from app.usage_charges(s.id, s.usage_from, 'infinity') x;
          select tax_bps into v_tax from billing_profiles where org_id = s.seller_org_id;
          if coalesce((select balance_minor from credit_wallets where subscriber_org_id = o.id), 0) <= v_due + v_due * coalesce(v_tax, 0) / 10000 then why := 'no_credit'; end if;
        end if;
      end if;
      if why is null and v_first and not p_voice then
        select (usage_limits->>'messagesPerMonth')::bigint into v_cap from customers where org_id = o.id;
        if c.used >= v_cap then why := 'message_limit'; end if;
      end if;
    end if;
    if why is not null then return query select false, case when v_first then why else 'agency_' || why end; return; end if;
    v_next := o.parent_id; v_first := false;
  end loop;
  if v_first then return query select false, 'account_suspended'; else return query select true, null::text; end if;
end $$;

create or replace function app.enforce_seat_limit() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare lim int;
begin
  perform 1 from organizations where id = new.org_id for update;
  select (limits->>'seats')::int into lim from subscriptions where subscriber_org_id = new.org_id and status in ('trialing','active','past_due')
    and (status = 'trialing' or rates->>'perExtraSeat' is null);
  if lim is not null and (select count(*) from memberships where org_id = new.org_id) >= lim then
    raise exception 'seat_limit' using errcode = 'P0001';
  end if;
  return new;
end $$;

create or replace function app.enforce_agent_limit() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare lim int;
begin
  perform 1 from organizations where id = new.org_id for update;
  select (limits->>'agents')::int into lim from subscriptions where subscriber_org_id = new.org_id and status in ('trialing','active','past_due')
    and (status = 'trialing' or rates->>'perExtraAgent' is null);
  if lim is not null and (select count(*) from ai_agents where org_id = new.org_id and deleted_at is null) >= lim then
    raise exception 'agent_limit' using errcode = 'P0001';
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------- credits (internal)
create function app.move_credit(p_org uuid, p_seller uuid, p_delta bigint, p_reason text, p_invoice uuid, p_payment uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v bigint;
begin
  insert into credit_wallets (subscriber_org_id, seller_org_id) values (p_org, p_seller) on conflict do nothing;
  update credit_wallets set balance_minor = balance_minor + p_delta where subscriber_org_id = p_org returning balance_minor into v;
  insert into credit_entries (subscriber_org_id, seller_org_id, delta_minor, balance_after_minor, reason, invoice_id, payment_id) values (p_org, p_seller, p_delta, v, p_reason, p_invoice, p_payment);
end $$;

-- Marks an open invoice paid and gives what it was for. Internal: callers have already taken the money.
create function app.complete_invoice(p_invoice uuid, p_with text, p_at timestamptz) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare i invoices%rowtype;
begin
  update invoices set status = 'paid', paid_at = p_at, paid_with = p_with where id = p_invoice and status = 'open' returning * into i;
  if not found then raise exception 'invoice is not open' using errcode = 'check_violation'; end if;
  if i.kind = 'credit' then perform app.move_credit(i.subscriber_org_id, i.seller_org_id, i.subtotal_minor, 'top_up', i.id, null);
  elsif i.kind = 'subscription' then
    -- A paid period follows the current one, so paying early never loses days. A trial or lapsed account starts today.
    update subscriptions set
      usage_from = case when status = 'trialing' or current_period_end <= current_period_start then greatest(usage_from, clock_timestamp()) else usage_from end,
      current_period_start = case when status = 'active' then current_period_end else now() end,
      current_period_end = app.plus_interval(case when status = 'active' then current_period_end else now() end, interval),
      status = 'active', grace_until = null, cancel_at_period_end = false
    where id = i.subscription_id and status in ('trialing', 'active', 'past_due');
    if not found then raise exception 'subscription has ended' using errcode = 'check_violation'; end if;
  end if;
end $$;

-- ---------------------------------------------------------------- invoices (internal)
create function app.create_invoice(p_seller uuid, p_buyer uuid, p_sub uuid, p_kind text, p_currency text, p_lines jsonb, p_from timestamptz, p_to timestamptz, p_due timestamptz)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare sp billing_profiles%rowtype; bp billing_profiles%rowtype; v_sub bigint; v_tax jsonb := '[]'; v_half bigint; v_full bigint; v_total bigint; v_series text; v_n int; v_day timestamp := now() at time zone 'Asia/Kolkata'; v_fy int; v_id uuid; v_sname text; v_bname text;
begin
  select coalesce(sum((l->>'amountMinor')::bigint), 0) into v_sub from jsonb_array_elements(p_lines) l;
  if v_sub <= 0 then return null; end if;
  select * into sp from billing_profiles where org_id = p_seller;
  select * into bp from billing_profiles where org_id = p_buyer;
  select coalesce(w.display_name, o.name) into v_sname from organizations o left join white_label_settings w on w.org_id = o.id where o.id = p_seller;
  select name into v_bname from organizations where id = p_buyer;
  v_total := v_sub;
  -- Credit is money held on account. Tax is added on the invoice that uses it.
  if p_kind <> 'credit' and sp.gstin is not null and sp.tax_bps > 0 then
    if bp.state_code is not null and bp.state_code <> sp.state_code then
      v_full := round(v_sub * sp.tax_bps / 10000.0);
      v_tax := jsonb_build_array(jsonb_build_object('name', 'IGST', 'bps', sp.tax_bps, 'amountMinor', v_full)); v_total := v_sub + v_full;
    else
      v_half := round(v_sub * sp.tax_bps / 20000.0);
      v_tax := jsonb_build_array(jsonb_build_object('name', 'CGST', 'bps', sp.tax_bps / 2.0, 'amountMinor', v_half), jsonb_build_object('name', 'SGST', 'bps', sp.tax_bps / 2.0, 'amountMinor', v_half)); v_total := v_sub + 2 * v_half;
    end if;
  end if;
  -- Consecutive per seller and Indian financial year, at most 16 characters.
  v_fy := extract(year from v_day)::int - case when extract(month from v_day) < 4 then 1 else 0 end;
  v_series := coalesce(sp.invoice_prefix, 'INV') || case when p_kind = 'credit' then 'C' else '' end || '/' || lpad((v_fy % 100)::text, 2, '0') || '-' || lpad(((v_fy + 1) % 100)::text, 2, '0') || '/';
  insert into invoice_counters values (p_seller, v_series, 1) on conflict (seller_org_id, series) do update set last_number = invoice_counters.last_number + 1 returning last_number into v_n;
  insert into invoices (seller_org_id, subscriber_org_id, subscription_id, kind, number, currency, lines, subtotal_minor, taxes, total_minor, seller, buyer, period_start, period_end, due_at)
  values (p_seller, p_buyer, p_sub, p_kind, v_series || lpad(v_n::text, 5, '0'), p_currency, p_lines, v_sub, v_tax, v_total,
    jsonb_build_object('name', coalesce(sp.legal_name, v_sname), 'brand', v_sname, 'address', sp.address, 'gstin', sp.gstin, 'stateCode', sp.state_code, 'sac', sp.sac_code),
    jsonb_build_object('name', coalesce(bp.legal_name, v_bname), 'address', bp.address, 'gstin', bp.gstin, 'stateCode', bp.state_code), p_from, p_to, p_due)
  returning id into v_id;
  -- Prepaid credit pays an invoice only when it covers all of it. This is what renews a plan by itself.
  if p_kind <> 'credit' and exists (select 1 from credit_wallets where subscriber_org_id = p_buyer and seller_org_id = p_seller and balance_minor >= v_total for update) then
    perform app.move_credit(p_buyer, p_seller, -v_total, 'invoice', v_id, null);
    perform app.complete_invoice(v_id, 'credits', now());
  end if;
  return v_id;
end $$;

create function app.renewal_lines(p_sub uuid) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  with s as (select s.*, case interval when 'year' then 12 else 1 end months from subscriptions s where id = p_sub),
  l as (
    select 1 pos, plan_name || case interval when 'year' then ', 1 year' else ', 1 month' end d, 1::bigint q, amount_minor a from s
    union all
    select 2, 'Extra team members', x.n, x.n * (s.rates->>'perExtraSeat')::bigint * months from s, lateral (select count(*) - (s.limits->>'seats')::int n from memberships where org_id = s.subscriber_org_id) x where x.n > 0
    union all
    select 3, 'Extra AI agents', x.n, x.n * (s.rates->>'perExtraAgent')::bigint * months from s, lateral (select count(*) - (s.limits->>'agents')::int n from ai_agents where org_id = s.subscriber_org_id and deleted_at is null) x where x.n > 0
    union all
    select 4, 'Setup fee', 1, setup_fee_minor from s where not exists (select 1 from invoices i where i.subscription_id = s.id and i.kind = 'subscription' and i.status = 'paid'))
  select coalesce(jsonb_agg(jsonb_build_object('description', d, 'quantity', q, 'amountMinor', a) order by pos), '[]') from l where a > 0
$$;
create function app.renewal_minor(p_sub uuid) returns bigint language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(sum((l->>'amountMinor')::bigint), 0)::bigint from jsonb_array_elements(app.renewal_lines(p_sub)) l $$;

-- The bill for the next period. Returns the open one if it exists, or null when nothing is owed.
create function app.issue_renewal(p_sub uuid) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare s subscriptions%rowtype; v uuid; v_from timestamptz;
begin
  perform app.require_seller(p_sub);
  select * into s from subscriptions where id = p_sub and status in ('trialing', 'active', 'past_due') for update;
  if not found then return null; end if;
  select id into v from invoices where subscription_id = p_sub and kind = 'subscription' and status = 'open';
  if found then return v; end if;
  v_from := case when s.status = 'past_due' then now() else s.current_period_end end;
  return app.create_invoice(s.seller_org_id, s.subscriber_org_id, s.id, 'subscription', s.currency, app.renewal_lines(s.id), v_from, app.plus_interval(v_from, s.interval),
    case when s.status = 'past_due' then greatest(s.grace_until, now()) else s.current_period_end end);
end $$;
create function app.void_renewal(p_sub uuid, p_reason text) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform app.require_seller(p_sub);
  update invoices set status = 'void', voided_at = now(), void_reason = p_reason where subscription_id = p_sub and kind = 'subscription' and status = 'open';
end $$;

-- Bills usage up to a moment and moves the marker there, in one step.
create function app.close_usage(p_sub uuid, p_to timestamptz default null) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare s subscriptions%rowtype; v_to timestamptz; v_lines jsonb; v_charges jsonb; v_amount bigint; v_commission bigint; v_bps int; v_inv uuid; u record;
begin
  perform app.require_seller(p_sub);
  select * into s from subscriptions where id = p_sub for update;
  v_to := least(coalesce(p_to, clock_timestamp()), clock_timestamp(), coalesce(s.ended_at, 'infinity'));
  if not found or s.usage_from >= v_to then return null; end if;
  select coalesce(jsonb_agg(to_jsonb(c)), '[]'),
         coalesce(jsonb_agg(jsonb_build_object('description', case c.metric when 'messages' then 'Extra AI messages, charged per 100' else 'Extra voice minutes' end, 'quantity', c.extra, 'amountMinor', c.amount_minor)) filter (where c.amount_minor > 0), '[]')
    into v_charges, v_lines from app.usage_charges(p_sub, s.usage_from, v_to) c;
  -- The platform's share of what an agency collected, before tax and after refunds.
  select commission_bps into v_bps from agencies where org_id = s.subscriber_org_id;
  if v_bps > 0 then
    select greatest(round(coalesce(sum(m.minor), 0) * v_bps / 10000.0), 0)::bigint into v_commission from (
      select p.amount_minor * coalesce(i.subtotal_minor::numeric / i.total_minor, 1) minor from payments p left join invoices i on i.id = p.invoice_id where p.seller_org_id = s.subscriber_org_id and p.created_at >= s.usage_from and p.created_at < v_to
      union all
      select -r.amount_minor * coalesce(i.subtotal_minor::numeric / i.total_minor, 1) from refunds r join payments p on p.id = r.payment_id left join invoices i on i.id = p.invoice_id where r.seller_org_id = s.subscriber_org_id and r.created_at >= s.usage_from and r.created_at < v_to) m;
    if v_commission > 0 then
      v_lines := v_lines || jsonb_build_object('description', 'Revenue share, ' || trim_scale(v_bps / 100.0) || '% of payments collected', 'quantity', 1, 'amountMinor', v_commission);
      v_charges := v_charges || jsonb_build_object('metric', 'revenue_share', 'amount_minor', v_commission);
    end if;
  end if;
  select coalesce(sum((l->>'amountMinor')::bigint), 0) into v_amount from jsonb_array_elements(v_lines) l;
  v_inv := app.create_invoice(s.seller_org_id, s.subscriber_org_id, s.id, 'usage', s.currency, v_lines, s.usage_from, v_to, now() + interval '7 days');
  select coalesce(sum(messages), 0) m, coalesce(sum(voice_seconds), 0) v, coalesce(sum(input_tokens), 0) i, coalesce(sum(output_tokens), 0) o, coalesce(sum(embedding_tokens), 0) e into u
    from usage_records where (customer_id = s.subscriber_org_id or agency_id = s.subscriber_org_id) and occurred_at >= s.usage_from and occurred_at < v_to;
  insert into usage_statements (subscription_id, subscriber_org_id, seller_org_id, plan_name, currency, from_at, to_at, messages, voice_seconds, input_tokens, output_tokens, embedding_tokens, charges, amount_minor, invoice_id)
    values (s.id, s.subscriber_org_id, s.seller_org_id, s.plan_name, s.currency, s.usage_from, v_to, u.m, u.v, u.i, u.o, u.e, v_charges, v_amount, v_inv);
  update subscriptions set usage_from = v_to where id = p_sub;
  return v_inv;
end $$;

-- ---------------------------------------------------------------- payments
-- Records money that really arrived. If the invoice is already paid or void, or the amount is short or over,
-- the difference becomes credit, so a real payment is never lost.
create function app.settle(p_invoice uuid, p_provider text, p_ref text, p_amount bigint, p_currency text, p_paid_at timestamptz, p_by uuid) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare i invoices%rowtype; v_pay uuid; v_left bigint := p_amount;
begin
  perform 1 from subscriptions where id = (select subscription_id from invoices where id = p_invoice) for update;
  select * into i from invoices where id = p_invoice for update;
  if not found then raise exception 'unknown invoice' using errcode = 'check_violation'; end if;
  if i.currency <> p_currency then raise exception 'wrong currency' using errcode = 'check_violation'; end if;
  insert into payments (subscription_id, subscriber_org_id, seller_org_id, invoice_id, provider, provider_ref, amount_minor, currency, paid_at, recorded_by)
    values (i.subscription_id, i.subscriber_org_id, i.seller_org_id, i.id, p_provider, p_ref, p_amount, p_currency, p_paid_at, p_by) returning id into v_pay;
  if i.status = 'open' and p_amount >= i.total_minor then
    perform app.complete_invoice(i.id, 'payment', p_paid_at);
    v_left := p_amount - i.total_minor;
  end if;
  if v_left > 0 then perform app.move_credit(i.subscriber_org_id, i.seller_org_id, v_left, 'overpayment', i.id, v_pay); end if;
  return v_pay;
end $$;

create function app.record_offline_payment(p_invoice uuid, p_ref text, p_amount bigint, p_paid_at timestamptz) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare i invoices%rowtype;
begin
  select * into i from invoices where id = p_invoice;
  if not found or not app.may(i.seller_org_id, 'subscriptions.write') then raise exception 'not the seller' using errcode = 'insufficient_privilege'; end if;
  if i.status <> 'open' then raise exception 'invoice_closed' using errcode = 'P0001'; end if;
  if p_amount < i.total_minor then raise exception 'too_little' using errcode = 'P0001'; end if;
  return app.settle(p_invoice, 'offline', p_ref, p_amount, i.currency, p_paid_at, app.user_id());
end $$;

-- A seller can waive a usage bill or drop a credit request. A plan's bill goes away by changing or cancelling the plan.
create function app.void_invoice(p_invoice uuid, p_reason text) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from invoices where id = p_invoice and app.may(seller_org_id, 'subscriptions.write')) then raise exception 'not the seller' using errcode = 'insufficient_privilege'; end if;
  update invoices set status = 'void', voided_at = now(), void_reason = p_reason where id = p_invoice and status = 'open' and kind <> 'subscription';
  if not found then raise exception 'invoice_closed' using errcode = 'P0001'; end if;
end $$;

create function app.request_credit(p_org uuid, p_amount bigint) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_seller uuid; v_id uuid;
begin
  if not app.may(p_org, 'billing.pay') then raise exception 'not your account' using errcode = 'insufficient_privilege'; end if;
  select parent_id into v_seller from organizations where id = p_org;
  if v_seller is null then raise exception 'no seller' using errcode = 'check_violation'; end if;
  -- Asking again replaces an unpaid request instead of piling them up.
  update invoices set status = 'void', voided_at = now(), void_reason = 'Replaced by a new request' where subscriber_org_id = p_org and kind = 'credit' and status = 'open';
  v_id := app.create_invoice(v_seller, p_org, null, 'credit', 'INR', jsonb_build_array(jsonb_build_object('description', 'Prepaid credit', 'quantity', 1, 'amountMinor', p_amount)), null, null, now() + interval '7 days');
  update invoices set notified_at = now() where id = v_id;
  return v_id;
end $$;

-- Lets a buyer pay a seller whose settings the buyer can't read. Secrets come back still encrypted.
create function app.gateway_for_invoice(p_invoice uuid) returns table (org_id uuid, provider text, key_id text, key_secret_enc text)
language sql stable security definer set search_path = public, pg_temp as $$
  select g.org_id, g.provider, g.key_id, g.key_secret_enc from invoices i join payment_gateways g on g.org_id = i.seller_org_id and g.is_active
  where i.id = p_invoice and i.status = 'open' and app.may(i.subscriber_org_id, 'billing.pay') $$;
create function app.can_pay_online(p_seller uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from payment_gateways where org_id = p_seller and is_active) $$;
create function app.webhook_secret(p_seller uuid, p_provider text) returns text language sql stable security definer set search_path = public, pg_temp as $$
  select webhook_secret_enc from payment_gateways where org_id = p_seller and provider = p_provider $$;

-- What AI and voice really cost the platform. Agencies never see it.
create function app.platform_ai_cost(p_from timestamptz, p_to timestamptz) returns table (agency_id uuid, agency text, messages bigint, tokens bigint, voice_seconds bigint, cost_usd_micros bigint)
language sql stable security definer set search_path = public, pg_temp as $$
  select o.id, o.name, sum(u.messages)::bigint, sum(u.input_tokens + u.output_tokens + u.embedding_tokens)::bigint, sum(u.voice_seconds)::bigint, sum(u.cost_usd_micros)::bigint
  from usage_records u join organizations o on o.id = u.agency_id where app.is_platform_admin() and u.occurred_at >= p_from and u.occurred_at < p_to group by o.id, o.name order by 6 desc, 3 desc $$;

-- ================================================================ access
revoke execute on all functions in schema app from public;
grant execute on function app.record_usage(uuid, text, text, uuid, uuid, text, text, int, bigint, bigint, bigint, int, bigint), app.check_allowance(uuid, boolean) to agentops_runtime;
grant execute on function app.month_start(timestamptz), app.next_month(timestamptz), app.plus_interval(timestamptz, billing_interval), app.may(uuid, text), app.usage_charges(uuid, timestamptz, timestamptz),
  app.record_usage(uuid, text, text, uuid, uuid, text, text, int, bigint, bigint, bigint, int, bigint), app.check_allowance(uuid, boolean),
  app.issue_renewal(uuid), app.void_renewal(uuid, text), app.close_usage(uuid, timestamptz), app.renewal_minor(uuid) to agentops_app, agentops_worker;
grant execute on function app.is_member(uuid), app.record_offline_payment(uuid, text, bigint, timestamptz), app.void_invoice(uuid, text), app.request_credit(uuid, bigint), app.gateway_for_invoice(uuid), app.can_pay_online(uuid),
  app.webhook_secret(uuid, text), app.platform_ai_cost(timestamptz, timestamptz) to agentops_app;
grant execute on function app.settle(uuid, text, text, bigint, text, timestamptz, uuid) to agentops_worker;

do $$ declare t text; begin
  foreach t in array array['billing_profiles','usage_records','invoice_counters','invoices','usage_statements','refunds','credit_wallets','credit_entries','payment_gateways','payment_attempts','webhook_events'] loop
    execute format('alter table %I enable row level security', t);
  end loop;
  -- Each of these is visible to the buyer, and to the seller through org_ids.
  foreach t in array array['invoices','usage_statements','refunds','credit_wallets','credit_entries'] loop
    execute format('grant select on %I to agentops_app', t);
    execute format('create policy app_read on %I for select to agentops_app using (subscriber_org_id in (select app.org_ids(''billing.read'')))', t);
  end loop;
  foreach t in array array['invoices','usage_statements','refunds','credit_wallets','payment_gateways','payment_attempts','webhook_events','organizations','agencies','customers','white_label_settings','payments','usage_records','billing_profiles','credit_entries'] loop
    execute format('grant select on %I to agentops_worker', t);
    execute format('create policy worker_read on %I for select to agentops_worker using (true)', t);
  end loop;
end $$;

-- Payments now go through the functions above only.
drop policy app_insert on payments;
revoke insert on payments from agentops_app;

-- everything except the platform's cost
grant select (id, customer_id, agency_id, source, agent_id, conversation_id, provider, model, messages, input_tokens, output_tokens, embedding_tokens, voice_seconds, occurred_at) on usage_records to agentops_app;
create policy app_read on usage_records for select to agentops_app using (customer_id in (select app.org_ids('billing.read')));

grant select, insert, update on billing_profiles to agentops_app;
create policy app_read on billing_profiles for select to agentops_app using (org_id in (select app.org_ids('billing.read')));
create policy app_insert on billing_profiles for insert to agentops_app with check (org_id in (select app.org_ids('billing.pay')));
create policy app_update on billing_profiles for update to agentops_app using (org_id in (select app.org_ids('billing.pay')));

grant update (low_balance_minor) on credit_wallets to agentops_app;
create policy app_update on credit_wallets for update to agentops_app using (subscriber_org_id in (select app.org_ids('billing.pay')));

-- Only a direct member may point an account's money at a gateway. Secrets are write-only.
grant select (org_id, provider, key_id, is_active, updated_at), insert, update, delete on payment_gateways to agentops_app;
create policy app_all on payment_gateways for all to agentops_app
  using (org_id in (select app.org_ids('payments.setup')) and app.is_member(org_id)) with check (org_id in (select app.org_ids('payments.setup')) and app.is_member(org_id));

grant select, insert on payment_attempts to agentops_app;
create policy app_read on payment_attempts for select to agentops_app using (subscriber_org_id in (select app.org_ids('billing.read')));
create policy app_insert on payment_attempts for insert to agentops_app with check (subscriber_org_id in (select app.org_ids('billing.pay'))
  and exists (select 1 from invoices i where i.id = invoice_id and i.subscriber_org_id = payment_attempts.subscriber_org_id and i.seller_org_id = payment_attempts.seller_org_id));

grant insert on webhook_events to agentops_app;
create policy app_insert on webhook_events for insert to agentops_app with check (processed_at is null and attempts = 0);

grant update (notified_at) on invoices to agentops_worker;
grant update (mailed_at) on usage_statements to agentops_worker;
grant update (low_notified_at) on credit_wallets to agentops_worker;
grant update (status, next_check_at, checks) on payment_attempts to agentops_worker;
grant update (attempts, next_attempt_at, processed_at, outcome, body) on webhook_events to agentops_worker;
grant insert on refunds, email_outbox to agentops_worker;
do $$ declare t text; begin
  foreach t in array array['invoices','usage_statements','credit_wallets','payment_attempts','webhook_events'] loop
    execute format('create policy worker_update on %I for update to agentops_worker using (true)', t);
  end loop;
end $$;
create policy worker_insert on refunds for insert to agentops_worker with check (true);
