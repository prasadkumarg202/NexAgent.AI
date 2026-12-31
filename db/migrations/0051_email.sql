-- Email: mailboxes, sorting of incoming mail, and support tickets.
create table email_accounts (
  connection_id uuid primary key,
  org_id uuid not null,
  username text not null check (length(username) between 1 and 254),
  imap_host text not null, imap_port int not null check (imap_port in (993)),
  smtp_host text not null, smtp_port int not null check (smtp_port in (465, 587)),
  sort_messages boolean not null default true,
  -- Where reading got to. A new uid_validity means the server renumbered the mailbox.
  uid_validity bigint not null,
  last_uid bigint not null,
  failures int not null default 0,
  next_poll_at timestamptz not null default now(),
  foreign key (connection_id, org_id) references channel_connections (id, org_id) on delete cascade
);
create index email_accounts_due_idx on email_accounts (next_poll_at);

-- What the AI made of an incoming email. It is a guess, and screens say so.
create table message_triage (
  message_id uuid primary key,
  org_id uuid not null,
  conversation_id uuid not null,
  category text not null check (category in ('question', 'support', 'complaint', 'sales', 'spam', 'other', 'unsorted')),
  urgent boolean not null default false,
  summary text not null default '' check (length(summary) <= 500),
  -- Only details that appear word for word in the message.
  details jsonb not null default '{}',
  created_at timestamptz not null default now(),
  foreign key (message_id, org_id) references messages (id, org_id) on delete cascade,
  foreign key (conversation_id, org_id) references conversations (id, org_id) on delete cascade
);
create index message_triage_conversation_idx on message_triage (conversation_id, created_at desc);

create table support_tickets (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations on delete cascade,
  number int not null,
  conversation_id uuid,
  subject text not null check (length(subject) between 1 and 300),
  summary text not null default '' check (length(summary) <= 2000),
  category text not null default 'support' check (category in ('question', 'support', 'complaint', 'sales', 'other')),
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  status text not null default 'open' check (status in ('open', 'pending', 'solved')),
  created_by text not null check (created_by in ('ai', 'staff')),
  created_by_user uuid references users on delete set null,
  solved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, number),
  -- A ticket outlives its chat, without the chat's words.
  foreign key (conversation_id) references conversations (id) on delete set null
);
create unique index support_tickets_one_open on support_tickets (conversation_id) where status <> 'solved';
create index support_tickets_org_idx on support_tickets (org_id, status, created_at desc);
create trigger support_tickets_touch before update on support_tickets for each row execute function app.touch();

-- Opens a ticket for a chat, or returns the one already open.
create function app.open_ticket(p_conversation uuid, p_subject text, p_summary text, p_category text, p_priority text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_org uuid; v_id uuid; v_user uuid := app.user_id();
begin
  select org_id into v_org from conversations where id = p_conversation;
  if v_org is null or not (case when v_user is not null then v_org in (select app.org_ids('conversations.reply')) else v_org is not distinct from app.tenant_id() end) then
    raise exception 'not your chat' using errcode = 'insufficient_privilege';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ticket:' || v_org, 0));
  select id into v_id from support_tickets where conversation_id = p_conversation and status <> 'solved';
  if v_id is not null then return v_id; end if;
  insert into support_tickets (org_id, number, conversation_id, subject, summary, category, priority, created_by, created_by_user)
  values (v_org, (select coalesce(max(number), 0) + 1 from support_tickets where org_id = v_org), p_conversation, left(coalesce(nullif(trim(p_subject), ''), 'No subject'), 300), left(coalesce(p_summary, ''), 2000), p_category, p_priority,
          case when v_user is null then 'ai' else 'staff' end, v_user) returning id into v_id;
  return v_id;
end $$;
revoke execute on function app.open_ticket(uuid, text, text, text, text) from public;
grant execute on function app.open_ticket(uuid, text, text, text, text) to agentops_app, agentops_runtime;

do $$ declare t text; begin
  foreach t in array array['email_accounts', 'message_triage', 'support_tickets'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy staff_read on %I for select to agentops_app using (org_id in (select app.org_ids(''agents.read'')))', t);
    execute format('create policy runtime_all on %I for all to agentops_runtime using (org_id = (select app.tenant_id())) with check (org_id = (select app.tenant_id()))', t);
    execute format('create policy worker_all on %I for all to agentops_worker using (true) with check (true)', t);
    execute format('grant select on %I to agentops_app, agentops_runtime, agentops_worker', t);
  end loop;
end $$;
grant insert, update on email_accounts to agentops_app;
create policy staff_insert on email_accounts for insert to agentops_app with check (org_id in (select app.org_ids('channels.write')));
create policy staff_update on email_accounts for update to agentops_app using (org_id in (select app.org_ids('channels.write')));
grant update on email_accounts to agentops_worker;
grant insert on message_triage to agentops_runtime;
grant update (status, priority, solved_at) on support_tickets to agentops_app;
create policy staff_update on support_tickets for update to agentops_app using (org_id in (select app.org_ids('conversations.reply')));

-- Email replies get their own line in the usage report.
alter table usage_records drop constraint usage_records_source_check;
alter table usage_records add constraint usage_records_source_check check (source in ('playground', 'widget', 'api', 'whatsapp', 'voice', 'email', 'embedding'));
