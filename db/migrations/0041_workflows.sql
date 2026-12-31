-- Workflows: a customer draws steps on a canvas, publishes a version, and events run it.
--
-- An event is stored in the same transaction as the change it describes, so neither exists without the other.
-- The worker turns events into runs, then runs each one as agentops_runtime for its own customer.
insert into permissions values
  ('workflows.read', 'View workflows and what they did'),
  ('workflows.write', 'Build, publish and stop workflows'),
  ('approvals.decide', 'Approve or refuse what a workflow asks for');
insert into role_permissions
  select r.key, p.key from roles r cross join (values ('workflows.read'), ('workflows.write'), ('approvals.decide')) p(key)
  where r.is_admin or p.key = 'workflows.read' or (r.key = 'agency_employee' and p.key = 'workflows.write');

create table workflows (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations on delete cascade,
  name text not null check (length(name) between 2 and 120),
  status text not null default 'draft' check (status in ('draft', 'active', 'paused')),
  draft jsonb not null check (pg_column_size(draft) < 300000),
  published_version_id uuid,
  -- Copied from the published version, so finding what an event starts is one index lookup.
  trigger_type text,
  trigger_config jsonb not null default '{}',
  next_run_at timestamptz,
  hook_hash bytea unique,
  hook_secret_encrypted text,
  created_by uuid references users on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (id, org_id),
  check (status = 'draft' or (published_version_id is not null and trigger_type is not null))
);
create index workflows_org_idx on workflows (org_id) where deleted_at is null;
create index workflows_trigger_idx on workflows (org_id, trigger_type) where status = 'active' and deleted_at is null;
create index workflows_due_idx on workflows (next_run_at) where status = 'active' and deleted_at is null and next_run_at is not null;

create table workflow_versions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  workflow_id uuid not null,
  number int not null,
  graph jsonb not null,
  created_by uuid references users on delete set null,
  created_at timestamptz not null default now(),
  unique (workflow_id, number),
  unique (id, workflow_id, org_id),
  foreign key (workflow_id, org_id) references workflows (id, org_id) on delete cascade
);
alter table workflows add foreign key (published_version_id, id, org_id) references workflow_versions (id, workflow_id, org_id) deferrable initially deferred;

create table workflow_events (
  id bigint generated always as identity primary key,
  org_id uuid not null references organizations on delete cascade,
  type text not null,
  -- The same key twice is the same event, so a repeated webhook starts nothing.
  key text not null check (length(key) between 1 and 200),
  -- Set for a webhook or a schedule, which belong to one workflow.
  workflow_id uuid,
  data jsonb not null default '{}',
  subject_id uuid,
  -- How many workflows led to this one. Stops two workflows from setting each other off for ever.
  depth int not null default 0,
  created_at timestamptz not null default now(),
  processed_at timestamptz,
  foreign key (workflow_id, org_id) references workflows (id, org_id) on delete cascade
);
create unique index workflow_events_key on workflow_events (org_id, type, coalesce(workflow_id, '00000000-0000-0000-0000-000000000000'), key);
create index workflow_events_new_idx on workflow_events (id) where processed_at is null;

create table workflow_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  workflow_id uuid not null,
  -- Null for a test, which carries the draft it ran in "graph".
  version_id uuid,
  graph jsonb,
  test boolean not null default false,
  event_id bigint,
  trigger_type text not null,
  subject_id uuid,
  depth int not null default 0,
  replay_of uuid,
  status text not null default 'queued' check (status in ('queued', 'running', 'waiting', 'completed', 'failed', 'cancelled')),
  -- Where the run is: the next step, open loops, and what earlier steps returned.
  state jsonb not null,
  steps_done int not null default 0,
  error text,
  resume_at timestamptz not null default now(),
  -- Goes up each time a worker takes the run. A worker that was replaced finds another number and stops.
  claim int not null default 0,
  started_at timestamptz,
  finished_at timestamptz,
  created_by uuid references users on delete set null,
  created_at timestamptz not null default now(),
  unique (id, org_id),
  unique (workflow_id, event_id),
  foreign key (workflow_id, org_id) references workflows (id, org_id) on delete cascade,
  foreign key (version_id, workflow_id, org_id) references workflow_versions (id, workflow_id, org_id),
  check (test = (version_id is null) and test = (graph is not null))
);
create index workflow_runs_due_idx on workflow_runs (resume_at) where status in ('queued', 'running', 'waiting');
create index workflow_runs_list_idx on workflow_runs (workflow_id, created_at desc);
create index workflow_runs_org_idx on workflow_runs (org_id, created_at desc);
create index workflow_runs_subject_idx on workflow_runs (subject_id) where status in ('queued', 'waiting');

create table workflow_steps (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  run_id uuid not null,
  position int not null,
  node_id text not null,
  node_type text not null,
  status text not null check (status in ('running', 'waiting', 'completed', 'failed')),
  attempts int not null default 1,
  input jsonb not null default '{}',
  output jsonb,
  error text,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (run_id, position),
  unique (id, org_id),
  foreign key (run_id, org_id) references workflow_runs (id, org_id) on delete cascade
);

create table workflow_approvals (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  run_id uuid not null,
  step_id uuid not null unique,
  title text not null check (length(title) between 1 and 200),
  details text not null default '' check (length(details) <= 4000),
  status text not null default 'pending' check (status in ('pending', 'approved', 'refused', 'expired', 'cancelled')),
  expires_at timestamptz not null,
  decided_by uuid references users on delete set null,
  decided_at timestamptz,
  note text not null default '' check (length(note) <= 1000),
  created_at timestamptz not null default now(),
  foreign key (run_id, org_id) references workflow_runs (id, org_id) on delete cascade,
  foreign key (step_id, org_id) references workflow_steps (id, org_id) on delete cascade
);
create index workflow_approvals_open_idx on workflow_approvals (org_id, created_at desc);
create index workflow_approvals_run_idx on workflow_approvals (run_id);

create trigger workflows_touch before update on workflows for each row execute function app.touch();

-- ---------------------------------------------------------------- events
-- Stores nothing unless a live workflow is waiting for this kind of event.
create function app.store_event(p_org uuid, p_type text, p_key text, p_data jsonb, p_subject uuid default null) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into workflow_events (org_id, type, key, data, subject_id, depth)
  select p_org, p_type, p_key, p_data, p_subject, coalesce(nullif(current_setting('app.workflow_depth', true), '')::int, 0)
  where exists (select 1 from workflows where org_id = p_org and trigger_type = p_type and status = 'active' and deleted_at is null)
    and coalesce(current_setting('app.quiet', true), '') <> 'on'
  on conflict do nothing
$$;
-- The same, for code that runs as one customer.
create function app.emit_event(p_type text, p_key text, p_data jsonb, p_subject uuid default null) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if app.tenant_id() is null or app.visitor_id() is not null then raise exception 'no customer' using errcode = 'insufficient_privilege'; end if;
  perform app.store_event(app.tenant_id(), p_type, p_key, p_data, p_subject);
end $$;

create function app.message_event() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare c conversations%rowtype;
begin
  select * into c from conversations where id = new.conversation_id;
  -- On a call every sentence is a message, so calls have their own event.
  if c.channel in ('playground', 'voice') then return new; end if;
  perform app.store_event(new.org_id, 'message', new.id::text, jsonb_build_object('conversationId', c.id, 'messageId', new.id, 'channel', c.channel, 'text', new.content,
    'first', not exists (select 1 from messages m where m.conversation_id = c.id and m.role = 'visitor' and m.id <> new.id)), c.id);
  return new;
end $$;
create trigger messages_event after insert on messages for each row when (new.role = 'visitor') execute function app.message_event();

create function app.call_event() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform app.store_event(new.org_id, 'call', new.id::text, jsonb_build_object('callId', new.id, 'conversationId', new.conversation_id, 'direction', new.direction, 'outcome', coalesce(new.outcome, ''),
    'phone', case when new.direction = 'inbound' then new.from_number else new.to_number end, 'seconds', coalesce(new.duration_seconds, 0)), new.conversation_id);
  return new;
end $$;
create trigger voice_calls_event after update on voice_calls for each row when (new.status = 'completed' and old.status <> 'completed') execute function app.call_event();

create function app.lead_event() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'INSERT' then
    perform app.store_event(new.org_id, 'lead', new.id::text, jsonb_build_object('leadId', new.id, 'contactId', new.contact_id, 'stage', new.stage, 'source', new.source), new.id);
  else
    perform app.store_event(new.org_id, 'lead_stage', gen_random_uuid()::text, jsonb_build_object('leadId', new.id, 'contactId', new.contact_id, 'stage', new.stage, 'from', old.stage), new.id);
  end if;
  return new;
end $$;
create trigger crm_leads_new after insert on crm_leads for each row execute function app.lead_event();
create trigger crm_leads_moved after update on crm_leads for each row when (new.stage is distinct from old.stage) execute function app.lead_event();

-- A reminder waiting for an appointment must not go out for a time that no longer stands.
create function app.appointment_event() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'UPDATE' then
    update workflow_events set processed_at = now() where org_id = new.org_id and type = 'appointment' and subject_id = new.id and processed_at is null;
    update workflow_runs set status = 'cancelled', finished_at = now(), claim = claim + 1, error = 'The appointment was changed or cancelled.'
      where subject_id = new.id and trigger_type = 'appointment' and status in ('queued', 'waiting');
    update workflow_approvals a set status = 'cancelled' from workflow_runs r where r.id = a.run_id and a.status = 'pending' and r.subject_id = new.id and r.trigger_type = 'appointment' and r.status = 'cancelled';
  end if;
  if new.status = 'booked' then
    perform app.store_event(new.org_id, 'appointment', new.id || ':' || extract(epoch from new.starts_at) || ':' || gen_random_uuid(), jsonb_build_object('appointmentId', new.id, 'contactId', new.contact_id, 'title', new.title,
      'startsAt', to_char(new.starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'place', new.place), new.id);
  end if;
  return new;
end $$;
create trigger crm_appointments_new after insert on crm_appointments for each row execute function app.appointment_event();
create trigger crm_appointments_moved after update on crm_appointments for each row when (new.starts_at is distinct from old.starts_at or new.status is distinct from old.status) execute function app.appointment_event();

-- A webhook address holds a secret. This answers only for a live workflow of a working account.
create function app.workflow_hook(p_hash bytea) returns table (workflow_id uuid, org_id uuid, secret_encrypted text)
language sql stable security definer set search_path = public, pg_temp as $$
  select w.id, w.org_id, w.hook_secret_encrypted from workflows w join organizations o on o.id = w.org_id join organizations p on p.id = o.parent_id
  where w.hook_hash = p_hash and w.status = 'active' and w.trigger_type = 'webhook' and w.deleted_at is null and o.status = 'active' and o.deleted_at is null and p.status = 'active' and p.deleted_at is null
$$;
create function app.store_hook(p_hash bytea, p_key text, p_data jsonb) returns boolean
language sql security definer set search_path = public, pg_temp as $$
  with i as (insert into workflow_events (org_id, type, key, workflow_id, data) select h.org_id, 'webhook', p_key, h.workflow_id, p_data from app.workflow_hook(p_hash) h on conflict do nothing returning 1)
  select exists (select 1 from i)
$$;

-- ---------------------------------------------------------------- people
create function app.decide_approval(p_id uuid, p_approve boolean, p_note text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare a workflow_approvals%rowtype;
begin
  update workflow_approvals set status = case when p_approve then 'approved' else 'refused' end, decided_by = app.user_id(), decided_at = now(), note = p_note
    where id = p_id and status = 'pending' and expires_at > now() and org_id in (select app.org_ids('approvals.decide')) returning * into a;
  if not found then return null; end if;
  update workflow_runs set resume_at = now() where id = a.run_id and status = 'waiting';
  return a.org_id;
end $$;
create function app.cancel_run(p_id uuid) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_org uuid;
begin
  update workflow_runs set status = 'cancelled', finished_at = now(), claim = claim + 1, error = 'Stopped by a person.'
    where id = p_id and status in ('queued', 'running', 'waiting') and org_id in (select app.org_ids('workflows.write')) returning org_id into v_org;
  update workflow_approvals set status = 'cancelled' where run_id = p_id and status = 'pending' and v_org is not null;
  return v_org;
end $$;

-- Emails this customer's own team, under the agency's name. With no people given, it goes to whoever may approve.
create function app.notify_team(p_people uuid[], p_subject text, p_text text, p_app_url text default null, p_path text default null) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  if app.tenant_id() is null or app.visitor_id() is not null then raise exception 'no customer' using errcode = 'insufficient_privilege'; end if;
  insert into email_outbox (org_id, to_email, from_name, reply_to, subject, body_text)
  select distinct on (u.id) o.id, u.email, coalesce(b.email_sender_name, b.display_name, p.name), b.support_email, left(regexp_replace(p_subject, '[\r\n]+', ' ', 'g'), 200),
    p_text || coalesce(e'\n' || coalesce(regexp_replace(p_app_url, '^(https?://)[^/:]+', '\1' || app.agency_host(o.id)), p_app_url) || '/portal/' || o.slug || p_path, '')
  from organizations o join organizations p on p.id = o.parent_id join memberships m on m.org_id = o.id or (p_people is not null and m.org_id = p.id)
  join users u on u.id = m.user_id and u.status = 'active' left join white_label_settings b on b.org_id = p.id
  where o.id = app.tenant_id() and (u.id = any(p_people) or (p_people is null and exists (select 1 from role_permissions rp where rp.role_key = m.role_key and rp.permission_key = 'approvals.decide')));
  get diagnostics n = row_count; return n;
end $$;

-- ---------------------------------------------------------------- the worker
-- Accounts that may run workflows now: active, with a live subscription at both levels.
create function app.can_automate(p_org uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from organizations o join organizations p on p.id = o.parent_id
    where o.id = p_org and o.status = 'active' and o.deleted_at is null and p.status = 'active' and p.deleted_at is null
      and (select count(*) from subscriptions s where s.subscriber_org_id in (o.id, p.id) and s.status in ('trialing', 'active', 'past_due')) = 2)
$$;
-- Takes runs that are due, at most three at once for a customer, so one busy customer can't hold up the others.
create function app.claim_runs(p_limit int, p_lease_seconds int) returns table (id uuid, org_id uuid, claim int)
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform pg_advisory_xact_lock(40410001);
  return query
    with due as (
      select r.id, r.org_id, r.resume_at, row_number() over (partition by r.org_id order by r.resume_at, r.id)
        + (select count(*) from workflow_runs b where b.org_id = r.org_id and b.status = 'running' and b.resume_at > now()) place
      from workflow_runs r where r.status in ('queued', 'running', 'waiting') and r.resume_at <= now() and app.can_automate(r.org_id)
    ), pick as (select d.id from due d where d.place <= 3 order by d.resume_at limit p_limit)
    update workflow_runs r set status = 'running', claim = r.claim + 1, resume_at = now() + make_interval(secs => p_lease_seconds), started_at = coalesce(r.started_at, now())
    from pick where r.id = pick.id returning r.id, r.org_id, r.claim;
end $$;

revoke execute on function app.store_event(uuid, text, text, jsonb, uuid), app.emit_event(text, text, jsonb, uuid), app.message_event(), app.call_event(), app.lead_event(), app.appointment_event(),
  app.workflow_hook(bytea), app.store_hook(bytea, text, jsonb), app.decide_approval(uuid, boolean, text), app.cancel_run(uuid), app.notify_team(uuid[], text, text, text, text), app.can_automate(uuid), app.claim_runs(int, int) from public;
grant execute on function app.workflow_hook(bytea), app.store_hook(bytea, text, jsonb), app.decide_approval(uuid, boolean, text), app.cancel_run(uuid) to agentops_app;
grant execute on function app.emit_event(text, text, jsonb, uuid), app.notify_team(uuid[], text, text, text, text) to agentops_runtime;
grant execute on function app.claim_runs(int, int), app.can_automate(uuid) to agentops_worker;

-- ---------------------------------------------------------------- RLS
do $$ declare t text; begin
  foreach t in array array['workflows', 'workflow_versions', 'workflow_events', 'workflow_runs', 'workflow_steps', 'workflow_approvals'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy runtime_all on %I for all to agentops_runtime using (org_id = (select app.tenant_id()) and app.visitor_id() is null) with check (org_id = (select app.tenant_id()) and app.visitor_id() is null)', t);
    if t <> 'workflow_events' then execute format('create policy staff_read on %I for select to agentops_app using (org_id in (select app.org_ids(''workflows.read'')))', t); end if;
  end loop;
end $$;
-- The app can store a webhook's secret but never read it back.
grant select (id, org_id, name, status, draft, published_version_id, trigger_type, trigger_config, next_run_at, created_by, created_at, updated_at, deleted_at), insert, update on workflows to agentops_app;
grant select on workflow_versions, workflow_runs, workflow_steps, workflow_approvals to agentops_app;
grant insert on workflow_versions, workflow_runs to agentops_app;
create policy staff_insert on workflows for insert to agentops_app with check (org_id in (select app.org_ids('workflows.write')));
create policy staff_update on workflows for update to agentops_app using (org_id in (select app.org_ids('workflows.write')));
create policy staff_insert on workflow_versions for insert to agentops_app with check (org_id in (select app.org_ids('workflows.write')));
create policy staff_insert on workflow_runs for insert to agentops_app with check (org_id in (select app.org_ids('workflows.write')) and created_by = app.user_id());

grant select (id, org_id, name, status, published_version_id, trigger_type) on workflows to agentops_runtime;
grant select on workflow_versions, workflow_runs, workflow_steps, workflow_approvals to agentops_runtime;
grant update (status, state, steps_done, error, resume_at, finished_at) on workflow_runs to agentops_runtime;
grant insert, update on workflow_steps to agentops_runtime;
grant insert, update (status) on workflow_approvals to agentops_runtime;

grant select (id, org_id, status, trigger_type, trigger_config, published_version_id, next_run_at, deleted_at), update (next_run_at) on workflows to agentops_worker;
grant select (id, org_id, graph) on workflow_versions to agentops_worker;
grant select, insert, update (processed_at), delete on workflow_events to agentops_worker;
grant select, insert, delete on workflow_runs to agentops_worker;
create policy worker_all on workflows for all to agentops_worker using (true) with check (true);
create policy worker_read on workflow_versions for select to agentops_worker using (true);
create policy worker_all on workflow_events for all to agentops_worker using (true) with check (true);
create policy worker_all on workflow_runs for all to agentops_worker using (true) with check (true);

-- Erasing a contact also erases the copies of their details that runs keep.
create function app.erase_contact_runs() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from workflow_runs where org_id = old.org_id and (state->'vars'->'contact'->>'id' = old.id::text or state->'vars'->'trigger'->>'contactId' = old.id::text);
  delete from workflow_events where org_id = old.org_id and data->>'contactId' = old.id::text;
  return old;
end $$;
revoke execute on function app.erase_contact_runs() from public;
create trigger crm_contacts_erased before delete on crm_contacts for each row execute function app.erase_contact_runs();
