-- Voice: speech and phone connections, agent voice settings, phone numbers, consent and calls.
-- Transcripts are ordinary conversations and messages. Only what is special to a call lives here.

-- ---------------------------------------------------------------- connections
create table voice_connections (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations on delete cascade,
  kind text not null check (kind in ('groq', 'openai', 'sarvam', 'twilio')),
  name text not null check (length(name) between 2 and 80),
  -- Twilio's account id. Empty for speech providers.
  account_id text check (account_id ~ '^AC[0-9a-f]{32}$'),
  secret_encrypted text not null,
  secret_hint text not null,
  enabled boolean not null default true,
  -- Shared connections can be used by every account below the owner.
  shared boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  check ((kind = 'twilio') = (account_id is not null))
);
create index voice_connections_org_idx on voice_connections (org_id) where deleted_at is null;

-- The one rule for who may use a connection: its owner, or a customer below an owner who shares it.
create function app.voice_connection_ok(p_id uuid, p_customer uuid, p_use text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from voice_connections v join organizations c on c.id = p_customer and c.type = 'customer' join organizations a on a.id = c.parent_id
    where v.id = p_id and v.enabled and v.deleted_at is null
      and (v.org_id = c.id or (v.shared and v.org_id in (a.id, a.parent_id)))
      and (p_use = 'phone') = (v.kind = 'twilio'))
$$;
create function app.usable_voice_connections(p_customer uuid) returns table (id uuid, kind text, name text, owner_type org_type)
language sql stable security definer set search_path = public, pg_temp as $$
  select v.id, v.kind, v.name, o.type from voice_connections v join organizations o on o.id = v.org_id
  where p_customer in (select app.org_ids('agents.read')) and (app.voice_connection_ok(v.id, p_customer, 'phone') or app.voice_connection_ok(v.id, p_customer, 'speech'))
  order by o.type desc, v.name
$$;
-- With the encrypted secret, for the runtime role only. owner_org_id is needed to open it.
create function app.tenant_voice_connection(p_id uuid) returns table (id uuid, owner_org_id uuid, kind text, account_id text, secret_encrypted text)
language sql stable security definer set search_path = public, pg_temp as $$
  select v.id, v.org_id, v.kind, v.account_id, v.secret_encrypted from voice_connections v
  where v.id = p_id and (app.voice_connection_ok(v.id, app.tenant_id(), 'phone') or app.voice_connection_ok(v.id, app.tenant_id(), 'speech'))
$$;

-- ---------------------------------------------------------------- settings per agent
create table voice_settings (
  agent_id uuid primary key,
  org_id uuid not null,
  enabled boolean not null default false,
  language text not null default 'en' check (language ~ '^[a-z]{2,3}$'),
  greeting text not null check (length(greeting) between 2 and 500),
  -- Null means the speech service on our own server.
  stt_connection_id uuid references voice_connections on delete restrict,
  stt_model text,
  tts_connection_id uuid references voice_connections on delete restrict,
  tts_model text,
  voice text not null check (length(voice) between 1 and 80),
  speed numeric(3,2) not null default 1 check (speed between 0.5 and 2),
  end_silence_ms int not null default 700 check (end_silence_ms between 300 and 2000),
  max_call_seconds int not null default 600 check (max_call_seconds between 30 and 3600),
  transfer_number text check (transfer_number ~ '^\+[1-9][0-9]{7,14}$'),
  -- Outbound calls are placed only between these local times.
  call_from time not null default '09:00',
  call_until time not null default '21:00',
  timezone text not null default 'Asia/Kolkata',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (call_from < call_until),
  foreign key (agent_id, org_id) references ai_agents (id, org_id) on delete cascade
);
create function app.check_voice_settings() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if (new.stt_connection_id is not null and not app.voice_connection_ok(new.stt_connection_id, new.org_id, 'speech'))
     or (new.tts_connection_id is not null and not app.voice_connection_ok(new.tts_connection_id, new.org_id, 'speech')) then
    raise exception 'that speech connection is not available to this customer' using errcode = 'check_violation';
  end if;
  if not exists (select 1 from pg_timezone_names where name = new.timezone) then raise exception 'unknown time zone' using errcode = 'check_violation'; end if;
  return new;
end $$;
create trigger voice_settings_check before insert or update on voice_settings for each row execute function app.check_voice_settings();

-- ---------------------------------------------------------------- numbers
create table voice_numbers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations on delete cascade,
  agent_id uuid not null,
  e164 text not null check (e164 ~ '^\+[1-9][0-9]{7,14}$'),
  carrier text not null check (carrier in ('twilio', 'exotel')),
  connection_id uuid references voice_connections on delete restrict,
  -- Exotel signs in to our stream with a password that we generate. Only its hash is kept.
  stream_secret_hash bytea,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (id, org_id),
  check ((carrier = 'twilio') = (connection_id is not null)),
  check ((carrier = 'exotel') = (stream_secret_hash is not null)),
  foreign key (agent_id, org_id) references ai_agents (id, org_id) on delete cascade
);
create unique index voice_numbers_live_key on voice_numbers (e164) where deleted_at is null;
create index voice_numbers_org_idx on voice_numbers (org_id) where deleted_at is null;
create function app.check_voice_number() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'UPDATE' and (new.org_id <> old.org_id or new.e164 <> old.e164) then raise exception 'a number cannot be moved' using errcode = 'check_violation'; end if;
  if new.deleted_at is null and new.connection_id is not null and not app.voice_connection_ok(new.connection_id, new.org_id, 'phone') then
    raise exception 'that phone connection is not available to this customer' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger voice_numbers_check before insert or update on voice_numbers for each row execute function app.check_voice_number();

-- ---------------------------------------------------------------- consent
-- A record of who agreed to be called and how. Withdrawn, never edited or deleted.
create table voice_consents (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations on delete cascade,
  phone text not null check (phone ~ '^\+[1-9][0-9]{7,14}$'),
  person text not null check (length(person) between 2 and 120),
  purpose text not null check (length(purpose) between 5 and 300),
  -- How it was given, for example a signed form or a website tick box, with its reference.
  evidence text not null check (length(evidence) between 5 and 500),
  given_at timestamptz not null check (given_at <= now() + interval '1 day'),
  recorded_by uuid references users on delete set null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  unique (id, org_id)
);
create unique index voice_consents_live_key on voice_consents (org_id, phone) where revoked_at is null;

-- ---------------------------------------------------------------- calls
create table voice_calls (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  agent_id uuid not null,
  number_id uuid,
  consent_id uuid,
  -- Deleting the conversation deletes the transcript. The call's length stays, because it was billed.
  conversation_id uuid,
  channel text not null check (channel in ('browser', 'twilio', 'exotel')),
  direction text not null check (direction in ('inbound', 'outbound')),
  provider_call_id text,
  from_number text,
  to_number text,
  status text not null default 'ringing' check (status in ('queued', 'ringing', 'in_progress', 'completed', 'no_answer', 'busy', 'failed', 'cancelled')),
  end_reason text,
  outcome text check (outcome in ('answered', 'transferred', 'handoff', 'no_reply')),
  -- A one-time ticket that lets one audio stream join this call.
  ticket_hash bytea unique,
  ticket_expires_at timestamptz,
  started_at timestamptz,
  ended_at timestamptz,
  duration_seconds int check (duration_seconds >= 0),
  turns int not null default 0,
  stt_seconds numeric(10,1) not null default 0,
  tts_characters int not null default 0,
  avg_reply_ms int,
  created_by uuid references users on delete set null,
  created_at timestamptz not null default now(),
  foreign key (agent_id, org_id) references ai_agents (id, org_id) on delete cascade,
  foreign key (number_id, org_id) references voice_numbers (id, org_id),
  foreign key (consent_id, org_id) references voice_consents (id, org_id),
  foreign key (conversation_id, org_id) references conversations (id, org_id) on delete set null (conversation_id),
  check ((channel = 'browser') = (number_id is null)),
  -- No consent, no outbound call. The trigger below also checks that it is live and for this number.
  check (direction = 'inbound' or consent_id is not null)
);
create index voice_calls_org_idx on voice_calls (org_id, created_at desc);
create index voice_calls_conversation_idx on voice_calls (conversation_id);
create index voice_calls_open_idx on voice_calls (created_at) where status in ('queued', 'ringing', 'in_progress');
-- A repeated webhook finds the same call.
create unique index voice_calls_provider_key on voice_calls (number_id, provider_call_id) where provider_call_id is not null;

create function app.check_outbound_call() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare s voice_settings%rowtype; t time;
begin
  if new.direction <> 'outbound' then return new; end if;
  -- Locked, so a withdrawal either stops this call or waits for it.
  perform 1 from voice_consents where id = new.consent_id and org_id = new.org_id and phone = new.to_number and revoked_at is null for share;
  if not found then raise exception 'no_consent' using errcode = 'P0001'; end if;
  select * into s from voice_settings where agent_id = new.agent_id and enabled;
  if not found then raise exception 'voice_off' using errcode = 'P0001'; end if;
  t := (now() at time zone s.timezone)::time;
  if t < s.call_from or t >= s.call_until then raise exception 'outside_hours' using errcode = 'P0001'; end if;
  return new;
end $$;
create trigger voice_calls_outbound before insert on voice_calls for each row execute function app.check_outbound_call();

create trigger voice_connections_touch before update on voice_connections for each row execute function app.touch();
create trigger voice_settings_touch before update on voice_settings for each row execute function app.touch();
create trigger voice_numbers_touch before update on voice_numbers for each row execute function app.touch();

-- Before a call is matched to a customer there is no tenant, so these two functions answer only that question.
create function app.voice_number_route(p_id uuid) returns table (org_id uuid, carrier text, stream_secret_hash bytea)
language sql stable security definer set search_path = public, pg_temp as $$
  select n.org_id, n.carrier, n.stream_secret_hash from voice_numbers n where n.id = p_id and n.deleted_at is null
$$;
-- Uses the ticket up. Two streams with one ticket can't both get in.
create function app.claim_voice_ticket(p_hash bytea) returns table (id uuid, org_id uuid)
language sql volatile security definer set search_path = public, pg_temp as $$
  update voice_calls set ticket_hash = null, status = 'in_progress', started_at = now()
  where ticket_hash = p_hash and ticket_expires_at > now() and status in ('queued', 'ringing') returning id, org_id
$$;

revoke execute on function app.voice_connection_ok(uuid, uuid, text), app.usable_voice_connections(uuid), app.tenant_voice_connection(uuid), app.voice_number_route(uuid), app.claim_voice_ticket(bytea),
  app.check_voice_settings(), app.check_voice_number(), app.check_outbound_call() from public;
grant execute on function app.usable_voice_connections(uuid) to agentops_app;
grant execute on function app.tenant_voice_connection(uuid), app.voice_number_route(uuid), app.claim_voice_ticket(bytea) to agentops_runtime;

-- ---------------------------------------------------------------- RLS
do $$ declare t text; begin
  foreach t in array array['voice_connections', 'voice_settings', 'voice_numbers', 'voice_consents', 'voice_calls'] loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;

-- The app can save a secret but never read one back, even encrypted.
grant select (id, org_id, kind, name, account_id, secret_hint, enabled, shared, created_at, updated_at, deleted_at), insert, update (name, enabled, shared, deleted_at, secret_encrypted, secret_hint) on voice_connections to agentops_app;
create policy app_all on voice_connections for all to agentops_app using (org_id in (select app.org_ids('providers.write'))) with check (org_id in (select app.org_ids('providers.write')));

grant select, insert, update on voice_settings to agentops_app;
create policy app_read on voice_settings for select to agentops_app using (org_id in (select app.org_ids('agents.read')));
create policy app_insert on voice_settings for insert to agentops_app with check (org_id in (select app.org_ids('channels.write')));
create policy app_update on voice_settings for update to agentops_app using (org_id in (select app.org_ids('channels.write')));

grant select (id, org_id, agent_id, e164, carrier, connection_id, created_at, updated_at, deleted_at), insert, update (agent_id, deleted_at, stream_secret_hash) on voice_numbers to agentops_app;
create policy app_read on voice_numbers for select to agentops_app using (org_id in (select app.org_ids('agents.read')));
create policy app_insert on voice_numbers for insert to agentops_app with check (org_id in (select app.org_ids('channels.write')));
create policy app_update on voice_numbers for update to agentops_app using (org_id in (select app.org_ids('channels.write')));

grant select, insert, update (revoked_at) on voice_consents to agentops_app;
create policy app_read on voice_consents for select to agentops_app using (org_id in (select app.org_ids('agents.read')));
create policy app_insert on voice_consents for insert to agentops_app with check (org_id in (select app.org_ids('channels.write')) and recorded_by = app.user_id());
create policy app_update on voice_consents for update to agentops_app using (org_id in (select app.org_ids('channels.write')));

grant select (id, org_id, agent_id, number_id, consent_id, conversation_id, channel, direction, from_number, to_number, status, end_reason, outcome, started_at, ended_at, duration_seconds, turns, avg_reply_ms, created_by, created_at) on voice_calls to agentops_app;
grant insert (id, org_id, agent_id, number_id, consent_id, channel, direction, to_number, status, ticket_hash, ticket_expires_at, created_by) on voice_calls to agentops_app;
create policy app_read on voice_calls for select to agentops_app using (org_id in (select app.org_ids('agents.read')));
create policy app_insert on voice_calls for insert to agentops_app with check (org_id in (select app.org_ids('channels.write')) and created_by = app.user_id() and conversation_id is null);

grant select on voice_settings, voice_numbers to agentops_runtime;
create policy runtime_read on voice_settings for select to agentops_runtime using (org_id = (select app.tenant_id()));
create policy runtime_read on voice_numbers for select to agentops_runtime using (org_id = (select app.tenant_id()));
grant select, insert, update on voice_calls to agentops_runtime;
create policy runtime_all on voice_calls for all to agentops_runtime using (org_id = (select app.tenant_id())) with check (org_id = (select app.tenant_id()));

grant select (id, status, created_at, started_at), update (status, end_reason, ended_at, ticket_hash) on voice_calls to agentops_worker;
create policy worker_all on voice_calls for all to agentops_worker using (true) with check (true);
