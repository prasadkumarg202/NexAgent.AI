-- Website chat, conversations and human takeover.
-- visitors, conversations and messages are shared by every channel, so WhatsApp and voice reuse them.
--
-- A visitor has no account. The API checks the visitor's secret token, then opens a transaction as
-- agentops_runtime for that customer. It also sets app.visitor_id, and then sees that one visitor's rows only.
create type conversation_status as enum ('ai', 'waiting', 'human', 'resolved');
create type conversation_channel as enum ('widget', 'playground', 'api', 'whatsapp', 'voice', 'email');

create function app.visitor_id() returns uuid language sql stable as $$
  select nullif(current_setting('app.visitor_id', true), '')::uuid
$$;

create table widget_settings (
  agent_id uuid primary key,
  org_id uuid not null,
  enabled boolean not null default false,
  -- Hosts that may show the widget. "example.com" also covers its subdomains.
  allowed_domains text[] not null default '{}' check (cardinality(allowed_domains) <= 20),
  title text not null check (length(title) between 1 and 60),
  welcome_message text not null default 'Hi! How can I help you today?' check (length(welcome_message) between 1 and 500),
  color text check (color ~ '^#[0-9a-f]{6}$'),
  position text not null default 'right' check (position in ('left', 'right')),
  language text not null default 'auto' check (language in ('auto', 'en', 'hi', 'te', 'ta')),
  ask_name text not null default 'off' check (ask_name in ('off', 'optional', 'required')),
  ask_email text not null default 'off' check (ask_email in ('off', 'optional', 'required')),
  ask_phone text not null default 'off' check (ask_phone in ('off', 'optional', 'required')),
  privacy_url text check (privacy_url ~ '^https?://' and length(privacy_url) <= 500),
  handoff_enabled boolean not null default true,
  files_enabled boolean not null default false,
  alert_emails text[] not null default '{}' check (cardinality(alert_emails) <= 5),
  avatar_mime text check (avatar_mime in ('image/png', 'image/jpeg', 'image/webp')),
  avatar bytea check (octet_length(avatar) <= 524288),
  avatar_version timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (agent_id, org_id) references ai_agents (id, org_id) on delete cascade,
  check (not enabled or cardinality(allowed_domains) > 0)
);
create index widget_settings_org_idx on widget_settings (org_id);

-- Whoever is on the other side: a website visitor, a caller or a WhatsApp user.
create table visitors (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  agent_id uuid not null,
  token_hash bytea unique, -- website visitors only
  name text check (length(name) <= 120),
  email text check (length(email) <= 254),
  phone text check (length(phone) <= 30),
  language text,
  page_url text check (length(page_url) <= 1000),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  unique (id, org_id),
  foreign key (agent_id, org_id) references ai_agents (id, org_id) on delete cascade
);
create index visitors_org_idx on visitors (org_id, created_at desc);
create index visitors_agent_idx on visitors (agent_id);

create table conversations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations on delete cascade,
  agent_id uuid not null,
  channel conversation_channel not null,
  visitor_id uuid,
  status conversation_status not null default 'ai',
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  assigned_to uuid references users on delete set null,
  page_url text check (length(page_url) <= 1000),
  last_message_at timestamptz not null default now(),
  last_message_preview text not null default '',
  last_message_role text,
  -- Held while the AI writes a reply, so two requests never answer the same message.
  ai_lock_until timestamptz,
  resolved_at timestamptz,
  resolved_by uuid references users on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, org_id),
  foreign key (agent_id, org_id) references ai_agents (id, org_id) on delete cascade,
  foreign key (visitor_id, org_id) references visitors (id, org_id) on delete cascade,
  check (channel <> 'widget' or visitor_id is not null)
);
create unique index conversations_one_open on conversations (visitor_id) where status <> 'resolved';
create index conversations_inbox_idx on conversations (org_id, status, last_message_at desc);
create index conversations_visitor_idx on conversations (visitor_id, created_at);
create index conversations_agent_idx on conversations (agent_id);

create table messages (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity unique,
  org_id uuid not null,
  conversation_id uuid not null,
  role text not null check (role in ('visitor', 'agent', 'staff', 'system')),
  -- For role 'system' this is an event name such as 'handoff_requested', so each screen can word it.
  content text not null check (length(content) <= 8000),
  author_user_id uuid references users on delete set null,
  -- First name as the visitor saw it. Visitors can't read the users table.
  author_name text check (length(author_name) <= 120),
  sources jsonb not null default '[]',
  -- Sent by the browser. A repeated send finds the first copy instead of adding another.
  client_id uuid,
  -- The visitor message an AI reply answers. One reply each, whatever is retried.
  reply_to_id uuid references messages on delete set null,
  created_at timestamptz not null default now(),
  unique (id, org_id),
  unique (conversation_id, client_id),
  unique (conversation_id, reply_to_id),
  foreign key (conversation_id, org_id) references conversations (id, org_id) on delete cascade,
  check (role <> 'staff' or client_id is not null)
);
create index messages_conversation_idx on messages (conversation_id, seq);
create index messages_reply_idx on messages (reply_to_id);

create table message_files (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  message_id uuid not null unique,
  name text not null check (length(name) between 1 and 200),
  mime text not null check (mime in ('image/png', 'image/jpeg', 'image/webp', 'application/pdf')),
  size int not null,
  bytes bytea not null check (octet_length(bytes) <= 5242880),
  created_at timestamptz not null default now(),
  foreign key (message_id, org_id) references messages (id, org_id) on delete cascade
);

create table human_handoffs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  conversation_id uuid not null,
  requested_by text not null check (requested_by in ('visitor', 'agent', 'failure', 'staff')),
  reason text not null default '' check (length(reason) <= 500),
  requested_at timestamptz not null default now(),
  accepted_by uuid references users on delete set null,
  accepted_at timestamptz,
  closed_at timestamptz,
  foreign key (conversation_id, org_id) references conversations (id, org_id) on delete cascade
);
create unique index human_handoffs_one_open on human_handoffs (conversation_id) where closed_at is null;
create index human_handoffs_org_idx on human_handoffs (org_id, requested_at desc);

create table conversation_notes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  conversation_id uuid not null,
  author_user_id uuid references users on delete set null,
  body text not null check (length(body) between 1 and 4000),
  created_at timestamptz not null default now(),
  foreign key (conversation_id, org_id) references conversations (id, org_id) on delete cascade
);
create index conversation_notes_idx on conversation_notes (conversation_id, created_at);

create trigger widget_settings_touch before update on widget_settings for each row execute function app.touch();
create trigger conversations_touch before update on conversations for each row execute function app.touch();

create function app.note_message() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.role <> 'system' then
    update conversations set last_message_at = new.created_at, last_message_preview = left(new.content, 140), last_message_role = new.role where id = new.conversation_id;
  end if;
  return new;
end $$;
create trigger messages_note after insert on messages for each row execute function app.note_message();

-- A conversation belongs to its visitor's agent, never moves, and is only assigned to someone who can reply in it.
create function app.check_conversation() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'UPDATE' and (new.org_id, new.agent_id, new.channel, new.visitor_id) is distinct from (old.org_id, old.agent_id, old.channel, old.visitor_id) then
    raise exception 'a conversation cannot be moved' using errcode = 'check_violation';
  end if;
  if tg_op = 'INSERT' and new.visitor_id is not null and not exists (select 1 from visitors v where v.id = new.visitor_id and v.agent_id = new.agent_id) then
    raise exception 'the visitor belongs to another agent' using errcode = 'check_violation';
  end if;
  if new.assigned_to is not null and (tg_op = 'INSERT' or new.assigned_to is distinct from old.assigned_to) and not exists (
    select 1 from memberships m join role_permissions rp on rp.role_key = m.role_key and rp.permission_key = 'conversations.reply'
      join organizations o on o.id = new.org_id
    where m.user_id = new.assigned_to and (m.org_id in (o.id, o.parent_id) or m.role_key = 'super_admin')) then
    raise exception 'that person cannot reply for this account' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger conversations_check before insert or update on conversations for each row execute function app.check_conversation();

-- ---------------------------------------------------------------- permissions
insert into permissions values
  ('conversations.reply', 'Take over, reply to and resolve conversations'),
  ('conversations.delete', 'Delete conversations for good'),
  ('channels.write', 'Set up the website chat and other channels');
insert into role_permissions
  select r.key, p.key from roles r cross join (values ('conversations.reply'), ('conversations.delete'), ('channels.write')) p(key)
  where r.is_admin or p.key = 'conversations.reply' or (r.key = 'agency_employee' and p.key = 'channels.write');

-- ---------------------------------------------------------------- public lookups
-- The only thing an anonymous request can read. Empty unless the agent is published, the chat is on,
-- both accounts are active and both have a live subscription.
create function app.public_widget(p_agent uuid)
returns table (agent_id uuid, org_id uuid, title text, welcome_message text, color text, "position" text, language text, ask_name text, ask_email text, ask_phone text,
  privacy_url text, handoff_enabled boolean, files_enabled boolean, allowed_domains text[], avatar_version timestamptz)
language sql stable security definer set search_path = public, pg_temp as $$
  select w.agent_id, w.org_id, w.title, w.welcome_message, coalesce(w.color, b.primary_color, '#1f5fd6'), w.position, w.language, w.ask_name, w.ask_email, w.ask_phone,
    w.privacy_url, w.handoff_enabled, w.files_enabled, w.allowed_domains, w.avatar_version
  from widget_settings w
  join ai_agents a on a.id = w.agent_id and a.status = 'published' and a.deleted_at is null
  join organizations c on c.id = w.org_id and c.status = 'active' and c.deleted_at is null
  join organizations p on p.id = c.parent_id and p.status = 'active' and p.deleted_at is null
  left join white_label_settings b on b.org_id = p.id
  where w.agent_id = p_agent and w.enabled
    and (select count(*) from subscriptions s where s.subscriber_org_id in (c.id, p.id) and s.status in ('trialing', 'active', 'past_due')) = 2
$$;
create function app.public_widget_avatar(p_agent uuid) returns table (mime text, bytes bytea)
language sql stable security definer set search_path = public, pg_temp as $$
  select w.avatar_mime, w.avatar from widget_settings w where w.agent_id = p_agent and w.avatar is not null and exists (select 1 from app.public_widget(p_agent))
$$;
create function app.visitor_by_token(p_agent uuid, p_hash bytea) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select id from visitors where token_hash = p_hash and agent_id = p_agent
$$;

-- Emails the addresses in the chat's settings, under the agency's name. Works only for the customer the transaction is for.
create function app.queue_handoff_alert(p_conversation uuid, p_app_url text) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into email_outbox (org_id, to_email, from_name, reply_to, subject, body_text)
  select c.org_id, e, coalesce(b.email_sender_name, b.display_name, p.name), b.support_email, 'A visitor is waiting for a person',
    'A visitor on your website chat asked for a person.' || e'\n\n' || 'Open the chat and take over:' || e'\n' || p_app_url || '/portal/' || o.slug || '/inbox?c=' || c.id
  from conversations c join organizations o on o.id = c.org_id join organizations p on p.id = o.parent_id
  left join white_label_settings b on b.org_id = p.id
  join widget_settings w on w.agent_id = c.agent_id cross join unnest(w.alert_emails) e
  where c.id = p_conversation and c.org_id = app.tenant_id()
$$;

revoke execute on function app.visitor_id(), app.note_message(), app.check_conversation(), app.public_widget(uuid), app.public_widget_avatar(uuid), app.visitor_by_token(uuid, bytea), app.queue_handoff_alert(uuid, text) from public;
grant execute on function app.public_widget(uuid), app.public_widget_avatar(uuid), app.visitor_by_token(uuid, bytea) to agentops_app;
grant execute on function app.visitor_id(), app.public_widget(uuid), app.queue_handoff_alert(uuid, text) to agentops_runtime;

-- ---------------------------------------------------------------- RLS
do $$ declare t text; begin
  foreach t in array array['widget_settings', 'visitors', 'conversations', 'messages', 'message_files', 'human_handoffs', 'conversation_notes'] loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;

grant select, insert, update on widget_settings to agentops_app;
create policy staff_read on widget_settings for select to agentops_app using (org_id in (select app.org_ids('agents.read')));
create policy staff_insert on widget_settings for insert to agentops_app with check (org_id in (select app.org_ids('channels.write')));
create policy staff_update on widget_settings for update to agentops_app using (org_id in (select app.org_ids('channels.write')));

-- Never the token hash.
grant select (id, org_id, agent_id, name, email, phone, language, page_url, created_at, last_seen_at), delete on visitors to agentops_app;
create policy staff_read on visitors for select to agentops_app using (org_id in (select app.org_ids('agents.read')));
create policy staff_delete on visitors for delete to agentops_app using (org_id in (select app.org_ids('conversations.delete')));

grant select, delete on conversations to agentops_app;
grant update (status, priority, assigned_to, ai_lock_until, resolved_at, resolved_by) on conversations to agentops_app;
create policy staff_read on conversations for select to agentops_app using (org_id in (select app.org_ids('agents.read')));
create policy staff_update on conversations for update to agentops_app using (org_id in (select app.org_ids('conversations.reply')));
create policy staff_delete on conversations for delete to agentops_app using (org_id in (select app.org_ids('conversations.delete')));

-- No update grant: what was said stays as it was said.
grant select, insert on messages to agentops_app;
create policy staff_read on messages for select to agentops_app using (org_id in (select app.org_ids('agents.read')));
create policy staff_insert on messages for insert to agentops_app
  with check (org_id in (select app.org_ids('conversations.reply')) and role in ('staff', 'system') and author_user_id = app.user_id());

grant select on message_files to agentops_app;
create policy staff_read on message_files for select to agentops_app using (org_id in (select app.org_ids('agents.read')));

grant select, insert, update on human_handoffs to agentops_app;
create policy staff_read on human_handoffs for select to agentops_app using (org_id in (select app.org_ids('agents.read')));
create policy staff_insert on human_handoffs for insert to agentops_app with check (org_id in (select app.org_ids('conversations.reply')));
create policy staff_update on human_handoffs for update to agentops_app using (org_id in (select app.org_ids('conversations.reply')));

grant select, insert on conversation_notes to agentops_app;
create policy staff_read on conversation_notes for select to agentops_app using (org_id in (select app.org_ids('agents.read')));
create policy staff_insert on conversation_notes for insert to agentops_app with check (org_id in (select app.org_ids('conversations.reply')) and author_user_id = app.user_id());

-- The runtime role: one customer, and one visitor when app.visitor_id is set. It can never write as a person,
-- and never sees notes. Channels without a visitor token (voice, WhatsApp) leave app.visitor_id unset.
create function app.sees_visitor(v uuid) returns boolean language sql stable as $$ select app.visitor_id() is null or v = app.visitor_id() $$;
create function app.sees_conversation(c uuid) returns boolean language sql stable as $$ select app.visitor_id() is null or exists (select 1 from public.conversations x where x.id = c and x.visitor_id = app.visitor_id()) $$;
revoke execute on function app.sees_visitor(uuid), app.sees_conversation(uuid) from public;
grant execute on function app.sees_visitor(uuid), app.sees_conversation(uuid) to agentops_runtime;

grant select (id, org_id, agent_id, name, email, phone, language, page_url, created_at, last_seen_at), insert on visitors to agentops_runtime;
grant update (name, email, phone, last_seen_at, page_url) on visitors to agentops_runtime;
create policy runtime_all on visitors for all to agentops_runtime using (org_id = (select app.tenant_id()) and app.sees_visitor(id));
grant select, insert on conversations to agentops_runtime;
grant update (status, ai_lock_until, resolved_at) on conversations to agentops_runtime;
create policy runtime_all on conversations for all to agentops_runtime using (org_id = (select app.tenant_id()) and app.sees_visitor(visitor_id));
grant select, insert on messages, message_files, human_handoffs to agentops_runtime;
create policy runtime_read on messages for select to agentops_runtime using (org_id = (select app.tenant_id()) and app.sees_conversation(conversation_id));
create policy runtime_insert on messages for insert to agentops_runtime
  with check (org_id = (select app.tenant_id()) and role <> 'staff' and author_user_id is null and app.sees_conversation(conversation_id));
create policy runtime_all on message_files for all to agentops_runtime
  using (org_id = (select app.tenant_id()) and exists (select 1 from messages m where m.id = message_id));
create policy runtime_read on human_handoffs for select to agentops_runtime using (org_id = (select app.tenant_id()) and app.sees_conversation(conversation_id));
create policy runtime_insert on human_handoffs for insert to agentops_runtime
  with check (org_id = (select app.tenant_id()) and accepted_by is null and app.sees_conversation(conversation_id));
