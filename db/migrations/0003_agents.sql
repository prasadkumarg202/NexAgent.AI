-- Phase 2: AI providers, models, agents and versions, and the role that runs agents for visitors.

-- agentops_runtime serves people who have no account (widget visitors, callers, WhatsApp users).
-- Each transaction names one customer in app.tenant_id, and sees that customer's rows only.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'agentops_runtime') then create role agentops_runtime nologin; end if;
end $$;
grant usage on schema public, app to agentops_runtime;

create function app.tenant_id() returns uuid language sql stable security definer set search_path = public, pg_temp as $$
  -- Null when the customer or its agency is suspended or deleted, so every policy below then returns nothing.
  select c.id from organizations c join organizations a on a.id = c.parent_id
  where c.id = nullif(current_setting('app.tenant_id', true), '')::uuid and c.type = 'customer'
    and c.status = 'active' and c.deleted_at is null and a.status = 'active' and a.deleted_at is null
$$;
revoke execute on function app.tenant_id() from public;
grant execute on function app.tenant_id() to agentops_runtime;

insert into permissions values
  ('agents.read', 'View agents, knowledge and conversations'),
  ('agents.write', 'Create, edit, test and publish agents and knowledge'),
  ('providers.write', 'Manage AI providers and their keys');
insert into role_permissions values
  ('super_admin', 'agents.read'), ('super_admin', 'agents.write'), ('super_admin', 'providers.write'),
  ('agency_admin', 'agents.read'), ('agency_admin', 'agents.write'), ('agency_admin', 'providers.write'),
  ('agency_employee', 'agents.read'), ('agency_employee', 'agents.write'),
  ('customer_admin', 'agents.read'), ('customer_admin', 'agents.write'), ('customer_admin', 'providers.write'),
  ('customer_employee', 'agents.read');

-- ---------------------------------------------------------------- providers
create table ai_providers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations on delete cascade,
  kind text not null check (kind in ('ollama', 'groq', 'openrouter', 'deepseek', 'gemini', 'openai', 'anthropic', 'custom')),
  name text not null check (length(name) between 2 and 80),
  base_url text not null check (base_url ~ '^https?://'),
  key_encrypted text,
  key_hint text,
  enabled boolean not null default true,
  -- Shared providers can be used by every account below the owner.
  shared boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (id, org_id)
);
create index ai_providers_org_idx on ai_providers (org_id);
create table ai_models (
  id uuid primary key default gen_random_uuid(),
  provider_id uuid not null,
  org_id uuid not null,
  model text not null check (length(model) between 1 and 200),
  label text not null check (length(label) between 1 and 120),
  -- US dollar micros per million tokens. Zero for free models.
  input_usd_micros bigint not null default 0 check (input_usd_micros >= 0),
  output_usd_micros bigint not null default 0 check (output_usd_micros >= 0),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider_id, model),
  foreign key (provider_id, org_id) references ai_providers (id, org_id) on delete cascade
);

-- ---------------------------------------------------------------- agents
create table ai_agents (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations on delete cascade,
  name text not null check (length(name) between 2 and 120),
  type text not null,
  status text not null default 'draft' check (status in ('draft', 'published', 'paused')),
  draft jsonb not null,
  published_version_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (id, org_id),
  check (status <> 'published' or published_version_id is not null)
);
create index ai_agents_org_idx on ai_agents (org_id, created_at desc) where deleted_at is null;
create table agent_versions (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null,
  org_id uuid not null,
  number int not null,
  config jsonb not null,
  created_by uuid references users on delete set null,
  created_at timestamptz not null default now(),
  unique (agent_id, number),
  unique (id, agent_id),
  foreign key (agent_id, org_id) references ai_agents (id, org_id) on delete cascade
);
alter table ai_agents add foreign key (published_version_id, id) references agent_versions (id, agent_id);

create function app.check_agent_owner() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'UPDATE' and new.org_id <> old.org_id then raise exception 'an agent cannot be moved' using errcode = 'check_violation'; end if;
  if not exists (select 1 from organizations where id = new.org_id and type = 'customer') then
    raise exception 'agents belong to customers' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger ai_agents_owner before insert or update on ai_agents for each row execute function app.check_agent_owner();
create function app.enforce_agent_limit() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare lim int;
begin
  perform 1 from organizations where id = new.org_id for update;
  select (limits->>'agents')::int into lim from subscriptions where subscriber_org_id = new.org_id and status in ('trialing','active','past_due');
  if lim is not null and (select count(*) from ai_agents where org_id = new.org_id and deleted_at is null) >= lim then
    raise exception 'agent_limit' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger ai_agents_limit before insert on ai_agents for each row execute function app.enforce_agent_limit();
create trigger ai_providers_touch before update on ai_providers for each row execute function app.touch();
create trigger ai_models_touch before update on ai_models for each row execute function app.touch();
create trigger ai_agents_touch before update on ai_agents for each row execute function app.touch();

-- Models one customer may use: its own, then shared ones of its agency, then shared ones of the platform.
-- The encrypted key goes to the runtime role only.
create function app.models_for(customer uuid) returns table (model_id uuid, provider_id uuid, owner_org_id uuid, owner_type org_type, kind text, provider_name text, base_url text, key_encrypted text, model text, label text, input_usd_micros bigint, output_usd_micros bigint)
language sql stable security definer set search_path = public, pg_temp as $$
  select m.id, p.id, p.org_id, o.type, p.kind, p.name, p.base_url, p.key_encrypted, m.model, m.label, m.input_usd_micros, m.output_usd_micros
  from organizations c
  join organizations a on a.id = c.parent_id
  join ai_providers p on p.org_id = c.id or (p.shared and p.org_id in (a.id, a.parent_id))
  join organizations o on o.id = p.org_id
  join ai_models m on m.provider_id = p.id and m.enabled
  where c.id = customer and c.type = 'customer' and p.enabled and p.deleted_at is null
$$;
create function app.usable_models(customer uuid) returns table (model_id uuid, owner_type org_type, provider_name text, kind text, model text, label text, free boolean)
language sql stable security definer set search_path = public, pg_temp as $$
  select model_id, owner_type, provider_name, kind, model, label, input_usd_micros = 0 and output_usd_micros = 0
  from app.models_for(customer) where customer in (select app.org_ids('agents.read')) order by owner_type desc, provider_name, label
$$;
create function app.tenant_models() returns table (model_id uuid, provider_id uuid, owner_org_id uuid, owner_type org_type, kind text, provider_name text, base_url text, key_encrypted text, model text, label text, input_usd_micros bigint, output_usd_micros bigint)
language sql stable security definer set search_path = public, pg_temp as $$ select * from app.models_for(app.tenant_id()) $$;
revoke execute on function app.models_for(uuid), app.usable_models(uuid), app.tenant_models(), app.check_agent_owner(), app.enforce_agent_limit() from public;
grant execute on function app.usable_models(uuid) to agentops_app;
grant execute on function app.tenant_models() to agentops_runtime;

alter table ai_providers enable row level security;
alter table ai_models enable row level security;
alter table ai_agents enable row level security;
alter table agent_versions enable row level security;

-- The app can save a key but never read one back, even encrypted.
grant select (id, org_id, kind, name, base_url, key_hint, enabled, shared, created_at, updated_at, deleted_at), insert, update on ai_providers to agentops_app;
create policy app_all on ai_providers for all to agentops_app using (org_id in (select app.org_ids('providers.write'))) with check (org_id in (select app.org_ids('providers.write')));
grant select, insert, update, delete on ai_models to agentops_app;
create policy app_all on ai_models for all to agentops_app using (org_id in (select app.org_ids('providers.write'))) with check (org_id in (select app.org_ids('providers.write')));

grant select, insert on ai_agents, agent_versions to agentops_app;
grant update (name, type, status, draft, published_version_id, deleted_at) on ai_agents to agentops_app;
create policy app_read on ai_agents for select to agentops_app using (org_id in (select app.org_ids('agents.read')));
create policy app_insert on ai_agents for insert to agentops_app with check (org_id in (select app.org_ids('agents.write')));
create policy app_update on ai_agents for update to agentops_app using (org_id in (select app.org_ids('agents.write')));
create policy app_read on agent_versions for select to agentops_app using (org_id in (select app.org_ids('agents.read')));
create policy app_insert on agent_versions for insert to agentops_app with check (org_id in (select app.org_ids('agents.write')) and created_by = app.user_id());

grant select on ai_agents, agent_versions to agentops_runtime;
create policy runtime_read on ai_agents for select to agentops_runtime using (org_id = (select app.tenant_id()) and deleted_at is null);
create policy runtime_read on agent_versions for select to agentops_runtime using (org_id = (select app.tenant_id()));
