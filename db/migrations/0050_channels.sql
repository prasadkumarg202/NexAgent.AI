-- Channels that carry messages in and out: WhatsApp here, email in 0051.
-- People and chats stay in visitors, conversations and messages (0010). This file adds how a message travels.
--
-- Sending is a rule of the database: an 'agent' or 'staff' message stored in a WhatsApp or email chat is queued here,
-- whoever stored it (the AI, a person in the inbox, or a workflow). The worker then delivers it.

-- ---------------------------------------------------------------- connections
create table channel_connections (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations on delete cascade,
  agent_id uuid not null,
  kind text not null check (kind in ('whatsapp', 'email')),
  name text not null check (length(name) between 2 and 80),
  -- What people write to: +919876543210 or desk@example.com.
  address text not null check (length(address) <= 254),
  -- The provider's own id. One live connection may own it, so a message can't reach two customers.
  external_id text not null check (length(external_id) between 1 and 254),
  -- pending: saved, but the provider doesn't send to us yet. error: the provider refused us, see last_error.
  status text not null default 'pending' check (status in ('pending', 'connected', 'error')),
  last_error text check (length(last_error) <= 500),
  enabled boolean not null default true,
  -- The AI writes a draft, and a person sends it.
  approve_replies boolean not null default false,
  handoff_enabled boolean not null default true,
  alert_emails text[] not null default '{}' check (cardinality(alert_emails) <= 5),
  -- Access tokens and passwords as one encrypted value. Emptied when the connection is removed.
  secret_encrypted text not null,
  last_event_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (id, org_id),
  foreign key (agent_id, org_id) references ai_agents (id, org_id) on delete cascade
);
create unique index channel_connections_live_key on channel_connections (kind, external_id) where deleted_at is null;
create index channel_connections_org_idx on channel_connections (org_id) where deleted_at is null;
create index channel_connections_agent_idx on channel_connections (agent_id);
create trigger channel_connections_touch before update on channel_connections for each row execute function app.touch();

create table whatsapp_accounts (
  connection_id uuid primary key,
  org_id uuid not null,
  waba_id text not null check (waba_id ~ '^[0-9]{5,25}$'),
  phone_number_id text not null check (phone_number_id ~ '^[0-9]{5,25}$'),
  verified_name text,
  quality_rating text,
  -- Meta repeats this back when it checks our address. It gives no access to anything.
  verify_token text not null,
  templates_synced_at timestamptz,
  foreign key (connection_id, org_id) references channel_connections (id, org_id) on delete cascade
);

create table whatsapp_templates (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  connection_id uuid not null,
  meta_id text not null,
  name text not null,
  language text not null,
  category text not null,
  status text not null,
  body text not null default '',
  -- In order. Numbers as text for positional templates, names for named ones.
  variables text[] not null default '{}',
  named boolean not null default false,
  -- Null when we can send it. Otherwise what we don't support in it yet.
  unsupported text,
  updated_at timestamptz not null default now(),
  unique (connection_id, name, language),
  foreign key (connection_id, org_id) references channel_connections (id, org_id) on delete cascade
);

-- Which visitor an address on a connection is. WhatsApp people with a username may have no visible phone number, only Meta's user id.
create table channel_contacts (
  visitor_id uuid primary key,
  org_id uuid not null,
  connection_id uuid not null,
  agent_id uuid not null,
  address text check (length(address) <= 254),
  user_id text check (length(user_id) <= 200),
  -- WhatsApp allows free text only for 24 hours after this.
  last_inbound_at timestamptz,
  created_at timestamptz not null default now(),
  check (address is not null or user_id is not null),
  unique (connection_id, agent_id, address),
  unique (connection_id, agent_id, user_id),
  foreign key (visitor_id, org_id) references visitors (id, org_id) on delete cascade,
  foreign key (connection_id, org_id) references channel_connections (id, org_id) on delete cascade
);

-- People who wrote STOP. Kept when their chats are deleted, so that they stay unwritten to.
create table channel_optouts (
  org_id uuid not null,
  connection_id uuid not null,
  address text not null check (length(address) <= 254),
  created_at timestamptz not null default now(),
  primary key (connection_id, address),
  foreign key (connection_id, org_id) references channel_connections (id, org_id) on delete cascade
);

-- What a provider sent us, kept until the worker has dealt with it. The unique key drops repeated webhooks.
create table channel_events (
  id bigint generated always as identity primary key,
  org_id uuid not null,
  connection_id uuid not null,
  event_key text not null check (length(event_key) between 1 and 600),
  payload jsonb,
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  processed_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  unique (connection_id, event_key),
  foreign key (connection_id, org_id) references channel_connections (id, org_id) on delete cascade
);
create index channel_events_due_idx on channel_events (id) where processed_at is null;

-- ---------------------------------------------------------------- messages in transit
-- What to send when it isn't plain text. WhatsApp: {"id": <template>, "params": ["..."]}. Email: {"subject": "..."}.
alter table messages add column template jsonb check (template is null or role in ('agent', 'staff'));

create table channel_messages (
  message_id uuid primary key,
  seq bigint generated always as identity,
  org_id uuid not null,
  conversation_id uuid not null,
  connection_id uuid not null,
  direction text not null check (direction in ('in', 'out')),
  -- WhatsApp's message id, or an email's Message-ID.
  external_id text check (length(external_id) <= 998),
  status text not null check (status in ('received', 'queued', 'sending', 'sent', 'delivered', 'read', 'failed')),
  error text check (length(error) <= 500),
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  claimed_at timestamptz,
  sent_at timestamptz,
  delivered_at timestamptz,
  read_at timestamptz,
  -- Meta's price category, for the usage figures. Meta bills the owner of the WhatsApp account.
  price_category text check (length(price_category) <= 60),
  price_type text check (length(price_type) <= 60),
  subject text check (length(subject) <= 500),
  in_reply_to text check (length(in_reply_to) <= 998),
  created_at timestamptz not null default now(),
  unique (connection_id, external_id),
  check ((direction = 'in') = (status = 'received')),
  foreign key (message_id, org_id) references messages (id, org_id) on delete cascade,
  foreign key (conversation_id, org_id) references conversations (id, org_id) on delete cascade,
  foreign key (connection_id, org_id) references channel_connections (id, org_id) on delete cascade
);
create index channel_messages_due_idx on channel_messages (seq) where status in ('queued', 'sending');
create index channel_messages_conversation_idx on channel_messages (conversation_id, seq);
create index channel_messages_stats_idx on channel_messages (connection_id, created_at);
create index conversations_channel_due_idx on conversations (last_message_at) where channel in ('whatsapp', 'email') and status in ('ai', 'waiting') and last_message_role = 'visitor';

create table reply_drafts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  conversation_id uuid not null,
  reply_to_id uuid not null unique,
  body text not null check (length(body) between 1 and 8000),
  sources jsonb not null default '[]',
  -- replaced: a newer message or a person's own reply made it out of date.
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'replaced')),
  decided_by uuid references users on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (conversation_id, org_id) references conversations (id, org_id) on delete cascade,
  foreign key (reply_to_id, org_id) references messages (id, org_id) on delete cascade
);
create unique index reply_drafts_one_pending on reply_drafts (conversation_id) where status = 'pending';
create index reply_drafts_org_idx on reply_drafts (org_id, created_at desc);

-- Queues every outgoing message, or refuses it with a reason the caller can show.
create function app.queue_channel_message() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_channel conversation_channel; ct channel_contacts%rowtype; cn channel_connections%rowtype; t whatsapp_templates%rowtype; last_in channel_messages%rowtype; v_subject text; n int;
begin
  if new.role not in ('agent', 'staff') then return new; end if;
  select channel into v_channel from conversations where id = new.conversation_id;
  if v_channel not in ('whatsapp', 'email') then return new; end if;
  select c.* into ct from channel_contacts c join conversations v on v.visitor_id = c.visitor_id where v.id = new.conversation_id;
  select * into cn from channel_connections where id = ct.connection_id and deleted_at is null and enabled;
  if cn.id is null then raise exception 'channel_off' using errcode = 'P0001'; end if;

  if cn.kind = 'whatsapp' then
    if new.template is null then
      if length(new.content) > 4096 then raise exception 'message_too_long' using errcode = 'P0001'; end if;
      if ct.last_inbound_at is null or ct.last_inbound_at < now() - interval '24 hours' then raise exception 'window_closed' using errcode = 'P0001'; end if;
    else
      select * into t from whatsapp_templates where id = (new.template->>'id')::uuid and connection_id = cn.id;
      n := case when jsonb_typeof(new.template->'params') = 'array' then jsonb_array_length(new.template->'params') else 0 end;
      if t.id is null or t.status <> 'APPROVED' or t.unsupported is not null or n <> cardinality(t.variables) then raise exception 'template_unusable' using errcode = 'P0001'; end if;
      if exists (select 1 from channel_optouts o where o.connection_id = cn.id and o.address in (ct.address, ct.user_id)) then raise exception 'opted_out' using errcode = 'P0001'; end if;
    end if;
  else
    select * into last_in from channel_messages where conversation_id = new.conversation_id and direction = 'in' and external_id is not null order by seq desc limit 1;
    if new.template ? 'subject' then v_subject := left(regexp_replace(new.template->>'subject', '[\r\n]+', ' ', 'g'), 500);
    elsif last_in.message_id is not null then v_subject := case when last_in.subject ~* '^\s*re:' then last_in.subject else left('Re: ' || coalesce(nullif(last_in.subject, ''), 'your message'), 500) end;
    else raise exception 'subject_needed' using errcode = 'P0001'; end if;
  end if;

  insert into channel_messages (message_id, org_id, conversation_id, connection_id, direction, status, subject, in_reply_to)
  values (new.id, new.org_id, new.conversation_id, cn.id, 'out', 'queued', v_subject, last_in.external_id);
  -- A person has answered, so a waiting draft is out of date.
  if new.role = 'staff' then update reply_drafts set status = 'replaced', decided_at = now() where conversation_id = new.conversation_id and status = 'pending'; end if;
  return new;
end $$;
create trigger messages_deliver after insert on messages for each row execute function app.queue_channel_message();

-- ---------------------------------------------------------------- lookups
-- For a webhook, before we know the customer. The caller must check the signature with this secret before it trusts anything.
create function app.channel_webhook(p_connection uuid) returns table (org_id uuid, secret_encrypted text, verify_token text, external_id text)
language sql stable security definer set search_path = public, pg_temp as $$
  select c.org_id, c.secret_encrypted, w.verify_token, c.external_id from channel_connections c join whatsapp_accounts w on w.connection_id = c.id
  where c.id = p_connection and c.deleted_at is null
$$;
-- Stores a checked webhook. True when it is new.
create function app.store_channel_event(p_connection uuid, p_key text, p_payload jsonb) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  insert into channel_events (org_id, connection_id, event_key, payload) select org_id, id, p_key, p_payload from channel_connections where id = p_connection and deleted_at is null on conflict do nothing;
  get diagnostics n = row_count;
  return n = 1;
end $$;
-- The secret, for someone who may change the connection. Used on the server to talk to the provider, never returned by the API.
create function app.channel_secret(p_connection uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select secret_encrypted from channel_connections where id = p_connection and deleted_at is null and org_id in (select app.org_ids('channels.write'))
$$;
-- How a chat should be answered, whatever its channel.
create function app.chat_rules(p_conversation uuid) returns table (handoff_enabled boolean, approve_replies boolean)
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(case when c.channel = 'widget' then (select w.handoff_enabled from app.public_widget(c.agent_id) w) else k.handoff_enabled end, false), coalesce(k.approve_replies, false)
  from conversations c left join channel_contacts t on t.visitor_id = c.visitor_id left join channel_connections k on k.id = t.connection_id and k.deleted_at is null
  where c.id = p_conversation and c.org_id = app.tenant_id()
$$;
create function app.queue_channel_alert(p_conversation uuid, p_app_url text) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into email_outbox (org_id, to_email, from_name, reply_to, subject, body_text)
  select c.org_id, e, coalesce(b.email_sender_name, b.display_name, p.name), b.support_email, 'Someone is waiting for a person',
    'A chat on ' || k.name || ' (' || case k.kind when 'whatsapp' then 'WhatsApp' else 'email' end || ') needs a person.' || e'\n\n' || 'Open the chat and take over:' || e'\n' || p_app_url || '/portal/' || o.slug || '/inbox?c=' || c.id
  from conversations c join organizations o on o.id = c.org_id join organizations p on p.id = o.parent_id left join white_label_settings b on b.org_id = p.id
  join channel_contacts t on t.visitor_id = c.visitor_id join channel_connections k on k.id = t.connection_id cross join unnest(k.alert_emails) e
  where c.id = p_conversation and c.org_id = app.tenant_id() and lower(e) <> lower(k.address)
$$;

revoke execute on function app.queue_channel_message(), app.channel_webhook(uuid), app.store_channel_event(uuid, text, jsonb), app.channel_secret(uuid), app.chat_rules(uuid), app.queue_channel_alert(uuid, text) from public;
grant execute on function app.channel_webhook(uuid), app.store_channel_event(uuid, text, jsonb), app.channel_secret(uuid) to agentops_app;
grant execute on function app.chat_rules(uuid), app.queue_channel_alert(uuid, text) to agentops_runtime;

-- ---------------------------------------------------------------- RLS
do $$ declare t text; begin
  foreach t in array array['channel_connections', 'whatsapp_accounts', 'whatsapp_templates', 'channel_contacts', 'channel_optouts', 'channel_events', 'channel_messages', 'reply_drafts'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy worker_all on %I for all to agentops_worker using (true) with check (true)', t);
    execute format('grant select, insert, update, delete on %I to agentops_worker', t);
  end loop;
  -- Events hold raw messages and are for the worker alone.
  foreach t in array array['channel_connections', 'whatsapp_accounts', 'whatsapp_templates', 'channel_contacts', 'channel_optouts', 'channel_messages', 'reply_drafts'] loop
    execute format('create policy staff_read on %I for select to agentops_app using (org_id in (select app.org_ids(''agents.read'')))', t);
    execute format('create policy runtime_read on %I for select to agentops_runtime using (org_id = (select app.tenant_id()))', t);
  end loop;
  foreach t in array array['channel_connections', 'whatsapp_accounts', 'whatsapp_templates'] loop
    execute format('create policy staff_insert on %I for insert to agentops_app with check (org_id in (select app.org_ids(''channels.write'')))', t);
    execute format('create policy staff_update on %I for update to agentops_app using (org_id in (select app.org_ids(''channels.write'')))', t);
  end loop;
end $$;
-- The worker finds unanswered chats and reads what it has to send.
grant select on visitors, conversations, messages, ai_agents to agentops_worker;
create policy worker_read on visitors for select to agentops_worker using (true);
create policy worker_read on conversations for select to agentops_worker using (true);
create policy worker_read on messages for select to agentops_worker using (true);
create policy worker_read on ai_agents for select to agentops_worker using (true);

-- Everything except the secret.
grant select (id, org_id, agent_id, kind, name, address, external_id, status, last_error, enabled, approve_replies, handoff_enabled, alert_emails, last_event_at, created_at, updated_at, deleted_at) on channel_connections to agentops_app, agentops_runtime;
grant insert, update on channel_connections to agentops_app;
grant select, insert, update on whatsapp_accounts to agentops_app;
grant select, insert, update, delete on whatsapp_templates to agentops_app;
create policy staff_delete on whatsapp_templates for delete to agentops_app using (org_id in (select app.org_ids('channels.write')));
grant select on channel_contacts, channel_optouts, channel_messages, reply_drafts to agentops_app;
-- A person may ask for a failed message to be tried again.
grant update (status, error, attempts, next_attempt_at) on channel_messages to agentops_app;
create policy staff_retry on channel_messages for update to agentops_app using (org_id in (select app.org_ids('conversations.reply')) and direction = 'out' and status = 'failed') with check (status = 'queued');
grant update (status, decided_by, decided_at) on reply_drafts to agentops_app;
create policy staff_decide on reply_drafts for update to agentops_app using (org_id in (select app.org_ids('conversations.reply')) and status = 'pending') with check (decided_by = app.user_id());

grant select on whatsapp_templates, channel_optouts to agentops_runtime;
grant select, insert, update on channel_contacts, channel_messages, reply_drafts to agentops_runtime;
grant insert, delete on channel_optouts to agentops_runtime;
do $$ declare t text; begin
  foreach t in array array['channel_contacts', 'channel_optouts', 'channel_messages', 'reply_drafts'] loop
    execute format('create policy runtime_write on %I for all to agentops_runtime using (org_id = (select app.tenant_id())) with check (org_id = (select app.tenant_id()))', t);
  end loop;
end $$;
grant update (priority) on conversations to agentops_runtime;
