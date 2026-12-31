-- An agency's own web addresses. A name counts only after its owner proves control through DNS.
create table custom_domains (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations on delete cascade,
  hostname text not null check (hostname = lower(hostname) and length(hostname) <= 253 and hostname ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$'),
  kind text not null check (kind in ('portal', 'chat')),
  token text not null,
  status text not null default 'pending' check (status in ('pending', 'verified', 'failed')),
  verified_at timestamptz,
  checked_at timestamptz,
  failing_since timestamptz,
  problem text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, hostname)
);
-- Several accounts may claim a name, but only one can hold it. A claim alone can't block the real owner.
create unique index custom_domains_one_holder on custom_domains (hostname) where status = 'verified';
create unique index custom_domains_one_per_kind on custom_domains (org_id, kind) where status = 'verified';
create trigger custom_domains_touch before update on custom_domains for each row execute function app.touch();

create function app.check_domain_owner() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from organizations where id = new.org_id and type = 'agency') then raise exception 'only an agency can add a domain' using errcode = 'check_violation'; end if;
  return new;
end $$;
create trigger custom_domains_owner before insert on custom_domains for each row execute function app.check_domain_owner();

-- The agency behind a verified name, or null.
create function app.domain_org(p_host text) returns uuid language sql stable security definer set search_path = public, pg_temp as $$
  select d.org_id from custom_domains d join organizations o on o.id = d.org_id and o.status = 'active' and o.deleted_at is null where d.hostname = lower(p_host) and d.status = 'verified' $$;
create function app.domain_brand(p_host text) returns table (org_id uuid, slug text, kind text) language sql stable security definer set search_path = public, pg_temp as $$
  select o.id, o.slug, d.kind from custom_domains d join organizations o on o.id = d.org_id and o.status = 'active' and o.deleted_at is null where d.hostname = lower(p_host) and d.status = 'verified' $$;
-- The verified name to use in links for an agency or one of its customers.
create function app.agency_host(p_org uuid, p_kind text default 'portal') returns text language sql stable security definer set search_path = public, pg_temp as $$
  select d.hostname from custom_domains d join organizations o on d.org_id in (o.id, o.parent_id) where o.id = p_org and d.status = 'verified' and d.kind = p_kind limit 1 $$;
create function app.live_hosts() returns setof text language sql stable security definer set search_path = public, pg_temp as $$
  select d.hostname from custom_domains d join organizations o on o.id = d.org_id and o.status = 'active' and o.deleted_at is null where d.status = 'verified' order by 1 $$;

revoke execute on function app.check_domain_owner(), app.domain_org(text), app.domain_brand(text), app.agency_host(uuid, text), app.live_hosts() from public;
grant execute on function app.domain_org(text), app.domain_brand(text), app.agency_host(uuid, text) to agentops_app, agentops_auth, agentops_worker;
grant execute on function app.live_hosts() to agentops_app;

alter table custom_domains enable row level security;
grant select, insert, delete on custom_domains to agentops_app;
grant update (status, verified_at, checked_at, failing_since, problem) on custom_domains to agentops_app, agentops_worker;
grant select on custom_domains to agentops_worker;
create policy app_all on custom_domains for all to agentops_app using (org_id in (select app.org_ids('branding.write'))) with check (org_id in (select app.org_ids('branding.write')));
create policy worker_all on custom_domains for all to agentops_worker using (true) with check (true);
