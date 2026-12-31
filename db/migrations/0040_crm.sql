-- CRM: contacts, leads, follow-ups and appointments, with a history that can't be edited.
create extension if not exists btree_gist;

insert into permissions values
  ('crm.read', 'View contacts, leads and appointments'),
  ('crm.write', 'Add and edit contacts, leads and appointments'),
  ('crm.delete', 'Delete contacts, export them and change CRM settings');
insert into role_permissions
  select r.key, p.key from roles r cross join (values ('crm.read'), ('crm.write'), ('crm.delete')) p(key)
  where r.is_admin or p.key <> 'crm.delete';

create table crm_settings (
  org_id uuid primary key references organizations on delete cascade,
  -- Saves the email address and phone number a visitor gives in a chat. Uses no AI.
  capture_contacts boolean not null default true,
  -- Has the AI read each finished chat and note what the person wants. Each one counts as an AI message.
  ai_notes boolean not null default false,
  updated_at timestamptz not null default now()
);

create table crm_fields (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations on delete cascade,
  key text not null check (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label text not null check (length(label) between 1 and 60),
  kind text not null check (kind in ('text', 'number', 'date', 'choice')),
  choices text[] not null default '{}' check (cardinality(choices) <= 50),
  created_at timestamptz not null default now(),
  unique (org_id, key),
  check ((kind = 'choice') = (cardinality(choices) > 0))
);

create table crm_contacts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations on delete cascade,
  name text check (length(name) between 1 and 120),
  email text check (email = lower(email) and length(email) <= 254),
  phone text check (phone ~ '^\+?[0-9]{6,15}$'),
  company text check (length(company) <= 120),
  tags text[] not null default '{}' check (cardinality(tags) <= 30),
  custom jsonb not null default '{}' check (jsonb_typeof(custom) = 'object' and pg_column_size(custom) < 20000),
  source text not null default 'manual' check (source in ('manual', 'import', 'website', 'whatsapp', 'voice', 'email', 'workflow', 'api')),
  owner_user_id uuid references users on delete set null,
  -- Fields a person has set by hand. Automation never overwrites these.
  edited_fields text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, org_id),
  check (name is not null or email is not null or phone is not null)
);
create unique index crm_contacts_email_key on crm_contacts (org_id, email);
create unique index crm_contacts_phone_key on crm_contacts (org_id, phone);
create index crm_contacts_recent_idx on crm_contacts (org_id, updated_at desc);
create index crm_contacts_tags_idx on crm_contacts using gin (tags);

-- Which website visitor, caller or WhatsApp user is which contact. One person may have several.
create table crm_contact_visitors (
  visitor_id uuid primary key,
  contact_id uuid not null,
  org_id uuid not null,
  foreign key (visitor_id, org_id) references visitors (id, org_id) on delete cascade,
  foreign key (contact_id, org_id) references crm_contacts (id, org_id) on delete cascade
);
create index crm_contact_visitors_contact_idx on crm_contact_visitors (contact_id);

create table crm_leads (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  contact_id uuid not null,
  title text not null check (length(title) between 1 and 160),
  stage text not null default 'new' check (stage in ('new', 'contacted', 'qualified', 'appointment', 'converted', 'lost')),
  score int check (score between 0 and 100),
  value_minor bigint check (value_minor between 0 and 1000000000000),
  currency text not null default 'INR' check (currency ~ '^[A-Z]{3}$'),
  source text not null default 'manual' check (source in ('manual', 'import', 'website', 'whatsapp', 'voice', 'email', 'workflow', 'api')),
  summary text not null default '' check (length(summary) <= 2000),
  lost_reason text check (length(lost_reason) <= 300),
  owner_user_id uuid references users on delete set null,
  conversation_id uuid,
  edited_fields text[] not null default '{}',
  stage_changed_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, org_id),
  unique (id, contact_id, org_id),
  foreign key (contact_id, org_id) references crm_contacts (id, org_id) on delete cascade,
  foreign key (conversation_id, org_id) references conversations (id, org_id) on delete set null (conversation_id)
);
create index crm_leads_stage_idx on crm_leads (org_id, stage, stage_changed_at desc);
create index crm_leads_contact_idx on crm_leads (contact_id);
create index crm_leads_conversation_idx on crm_leads (conversation_id);

create table crm_appointments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  contact_id uuid not null,
  lead_id uuid,
  title text not null check (length(title) between 1 and 160),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status text not null default 'booked' check (status in ('booked', 'completed', 'cancelled', 'no_show')),
  place text not null default '' check (length(place) <= 300),
  notes text not null default '' check (length(notes) <= 2000),
  assigned_to uuid references users on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, org_id),
  foreign key (contact_id, org_id) references crm_contacts (id, org_id) on delete cascade,
  foreign key (lead_id, contact_id, org_id) references crm_leads (id, contact_id, org_id) on delete set null (lead_id),
  check (ends_at > starts_at and ends_at <= starts_at + interval '24 hours'),
  -- One person can't be in two places. Two bookings with nobody assigned may overlap.
  constraint crm_appointments_overlap exclude using gist (assigned_to with =, tstzrange(starts_at, ends_at) with &&) where (status = 'booked' and assigned_to is not null)
);
create index crm_appointments_when_idx on crm_appointments (org_id, starts_at);
create index crm_appointments_contact_idx on crm_appointments (contact_id);
create index crm_appointments_lead_idx on crm_appointments (lead_id);

create table crm_reminders (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  contact_id uuid not null,
  title text not null check (length(title) between 1 and 200),
  due_at timestamptz not null,
  assigned_to uuid references users on delete set null,
  done_at timestamptz,
  done_by uuid references users on delete set null,
  notified_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (contact_id, org_id) references crm_contacts (id, org_id) on delete cascade
);
create index crm_reminders_open_idx on crm_reminders (org_id, due_at) where done_at is null;
create index crm_reminders_due_idx on crm_reminders (due_at) where done_at is null and notified_at is null;
create index crm_reminders_contact_idx on crm_reminders (contact_id);

-- Notes and history. Rows are only added. They go when the contact is erased.
create table crm_activities (
  id bigint generated always as identity primary key,
  org_id uuid not null,
  contact_id uuid not null,
  lead_id uuid,
  kind text not null check (kind in ('created', 'changed', 'stage', 'note', 'reminder', 'appointment', 'chat')),
  actor text not null check (actor in ('person', 'visitor', 'ai', 'workflow', 'import')),
  actor_user_id uuid references users on delete set null,
  body text not null default '' check (length(body) <= 4000),
  -- {"field": [before, after]}
  changes jsonb not null default '{}',
  conversation_id uuid,
  created_at timestamptz not null default now(),
  foreign key (contact_id, org_id) references crm_contacts (id, org_id) on delete cascade,
  foreign key (lead_id, contact_id, org_id) references crm_leads (id, contact_id, org_id) on delete set null (lead_id),
  foreign key (conversation_id, org_id) references conversations (id, org_id) on delete set null (conversation_id),
  check ((actor = 'person') or actor_user_id is null)
);
create index crm_activities_contact_idx on crm_activities (contact_id, id desc);
create index crm_activities_lead_idx on crm_activities (lead_id);
create index crm_activities_conversation_idx on crm_activities (conversation_id);

do $$ declare t text; begin
  foreach t in array array['crm_settings', 'crm_contacts', 'crm_leads', 'crm_appointments'] loop
    execute format('create trigger %I before update on %I for each row execute function app.touch()', t || '_touch', t);
  end loop;
end $$;

-- Someone given a lead or an appointment must be able to open it.
create function app.check_crm_person() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare who uuid; old_who uuid;
begin
  who := (to_jsonb(new)->>tg_argv[0])::uuid;
  if tg_op = 'UPDATE' then old_who := (to_jsonb(old)->>tg_argv[0])::uuid; end if;
  if who is not null and who is distinct from old_who and not exists (
    select 1 from memberships m join role_permissions rp on rp.role_key = m.role_key and rp.permission_key = 'crm.write' join organizations o on o.id = new.org_id
    where m.user_id = who and m.org_id in (o.id, o.parent_id)) then
    raise exception 'that person cannot work in this account' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger crm_contacts_person before insert or update on crm_contacts for each row execute function app.check_crm_person('owner_user_id');
create trigger crm_leads_person before insert or update on crm_leads for each row execute function app.check_crm_person('owner_user_id');
create trigger crm_appointments_person before insert or update on crm_appointments for each row execute function app.check_crm_person('assigned_to');
create trigger crm_reminders_person before insert or update on crm_reminders for each row execute function app.check_crm_person('assigned_to');

create function app.note_stage() returns trigger language plpgsql as $$
begin if new.stage is distinct from old.stage then new.stage_changed_at := now(); end if; return new; end $$;
create trigger crm_leads_stage before update on crm_leads for each row execute function app.note_stage();

-- Which chats still need reading into the CRM. A chat is read once it has been quiet for ten minutes or is closed,
-- and again only if the visitor has written since.
create table crm_chat_reads (
  conversation_id uuid primary key,
  org_id uuid not null,
  read_to bigint not null,
  read_at timestamptz not null default now(),
  foreign key (conversation_id, org_id) references conversations (id, org_id) on delete cascade
);

revoke execute on function app.check_crm_person(), app.note_stage() from public;

-- ---------------------------------------------------------------- RLS
-- Visitors use the runtime role too, so it sees the CRM only when no visitor is set.
do $$ declare t text; begin
  foreach t in array array['crm_settings', 'crm_fields', 'crm_contacts', 'crm_contact_visitors', 'crm_leads', 'crm_appointments', 'crm_reminders', 'crm_activities', 'crm_chat_reads'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy runtime_all on %I for all to agentops_runtime using (org_id = (select app.tenant_id()) and app.visitor_id() is null) with check (org_id = (select app.tenant_id()) and app.visitor_id() is null)', t);
    if t <> 'crm_chat_reads' then
      execute format('grant select on %I to agentops_app, agentops_runtime', t);
      execute format('create policy staff_read on %I for select to agentops_app using (org_id in (select app.org_ids(''crm.read'')))', t);
    end if;
  end loop;
  foreach t in array array['crm_contacts', 'crm_leads', 'crm_appointments', 'crm_reminders'] loop
    execute format('grant insert, update on %I to agentops_app, agentops_runtime', t);
    execute format('create policy staff_insert on %I for insert to agentops_app with check (org_id in (select app.org_ids(''crm.write'')))', t);
    execute format('create policy staff_update on %I for update to agentops_app using (org_id in (select app.org_ids(''crm.write'')))', t);
  end loop;
  foreach t in array array['crm_contacts', 'crm_leads'] loop
    execute format('grant delete on %I to agentops_app', t);
    execute format('create policy staff_delete on %I for delete to agentops_app using (org_id in (select app.org_ids(''crm.delete'')))', t);
  end loop;
  foreach t in array array['crm_settings', 'crm_fields'] loop
    execute format('grant insert, update, delete on %I to agentops_app', t);
    execute format('create policy staff_write on %I for all to agentops_app using (org_id in (select app.org_ids(''crm.delete''))) with check (org_id in (select app.org_ids(''crm.delete'')))', t);
  end loop;
end $$;
grant insert on crm_contact_visitors to agentops_runtime;
grant select, insert, update on crm_chat_reads to agentops_runtime;

-- No update or delete grant, so history stays as it was written. A person can only write as themselves.
grant insert on crm_activities to agentops_app, agentops_runtime;
create policy staff_insert on crm_activities for insert to agentops_app
  with check (org_id in (select app.org_ids('crm.write')) and ((actor = 'person' and actor_user_id = app.user_id()) or (actor = 'import' and actor_user_id is null)));
create policy runtime_not_person on crm_activities as restrictive for insert to agentops_runtime with check (actor <> 'person');

-- ---------------------------------------------------------------- the worker
-- Finds work across customers and learns only ids. The work itself runs as agentops_runtime for one customer.
create function app.chats_to_read(p_limit int) returns table (org_id uuid, conversation_id uuid)
language sql stable security definer set search_path = public, pg_temp as $$
  select c.org_id, c.id from conversations c
  join organizations o on o.id = c.org_id and o.status = 'active' and o.deleted_at is null
  join organizations p on p.id = o.parent_id and p.status = 'active' and p.deleted_at is null
  left join crm_chat_reads r on r.conversation_id = c.id
  where c.channel <> 'playground' and c.last_message_at > now() - interval '7 days'
    and (c.status = 'resolved' or c.last_message_at < now() - interval '10 minutes')
    and exists (select 1 from messages m where m.conversation_id = c.id and m.role = 'visitor' and m.seq > coalesce(r.read_to, 0))
  order by c.last_message_at limit p_limit
$$;
create index conversations_recent_idx on conversations (last_message_at);

-- Emails whoever a follow-up is for, once, when it falls due.
create function app.send_due_reminders(p_app_url text) returns int
language sql security definer set search_path = public, pg_temp as $$
  with due as (
    select r.id from crm_reminders r join organizations o on o.id = r.org_id and o.status = 'active' and o.deleted_at is null
    where r.done_at is null and r.notified_at is null and r.assigned_to is not null and r.due_at <= now() order by r.due_at limit 100 for update of r skip locked
  ), marked as (update crm_reminders r set notified_at = now() from due where r.id = due.id returning r.*),
  sent as (insert into email_outbox (org_id, to_email, from_name, reply_to, subject, body_text)
    select m.org_id, u.email, coalesce(b.email_sender_name, b.display_name, p.name), b.support_email, 'Follow up: ' || replace(replace(m.title, chr(10), ' '), chr(13), ' '),
      m.title || e'\n\nWith: ' || coalesce(c.name, c.email, c.phone) || e'\n\n' || coalesce(regexp_replace(p_app_url, '^(https?://)[^/:]+', '\1' || app.agency_host(o.id)), p_app_url) || '/portal/' || o.slug || '/contacts/' || c.id
    from marked m join users u on u.id = m.assigned_to and u.status = 'active' join crm_contacts c on c.id = m.contact_id join organizations o on o.id = m.org_id join organizations p on p.id = o.parent_id
    left join white_label_settings b on b.org_id = p.id returning 1)
  select count(*)::int from marked
$$;
revoke execute on function app.chats_to_read(int), app.send_due_reminders(text) from public;
grant execute on function app.chats_to_read(int), app.send_due_reminders(text) to agentops_worker;
