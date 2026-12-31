-- Who can reach which organization. Every RLS policy goes through these functions.
--
-- Three narrow login roles, none of which own tables or bypass RLS:
--   agentops_app     normal requests, always inside a transaction that sets app.user_id
--   agentops_auth    sign-in, sessions, invitations and password resets
--   agentops_worker  background jobs
do $$ declare r text; begin
  foreach r in array array['agentops_app','agentops_auth','agentops_worker'] loop
    if not exists (select 1 from pg_roles where rolname = r) then execute format('create role %I nologin', r); end if;
  end loop;
end $$;
revoke create on schema public from public;
grant usage on schema public, app to agentops_app, agentops_auth, agentops_worker;

create function app.user_id() returns uuid language sql stable as $$
  select nullif(current_setting('app.user_id', true), '')::uuid
$$;

-- Organizations the current user can act on with a permission (null = any membership).
-- Agency members reach their own customers. A suspended agency locks out its members
-- and its customers; a suspended customer locks out its own members only.
create function app.org_ids(perm text default null) returns setof uuid
language sql stable security definer set search_path = public, pg_temp as $$
  with mine as (
    select o.id, o.type
    from memberships m
    join users u on u.id = m.user_id and u.status = 'active'
    join organizations o on o.id = m.org_id and o.status = 'active' and o.deleted_at is null
    left join organizations p on p.id = o.parent_id
    where m.user_id = app.user_id()
      and (p.id is null or (p.status = 'active' and p.deleted_at is null))
      and (perm is null or exists (select 1 from role_permissions rp where rp.role_key = m.role_key and rp.permission_key = perm))
  )
  select id from mine
  union
  select c.id from organizations c join mine on mine.type = 'agency' and c.parent_id = mine.id
  union
  select o.id from organizations o where exists (select 1 from mine where type = 'platform')
$$;

create function app.is_platform_admin() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from memberships m join users u on u.id = m.user_id and u.status = 'active'
                 where m.user_id = app.user_id() and m.role_key = 'super_admin')
$$;

-- Direct membership of an agency: these users may see the platform's own plans.
create function app.is_agency_member() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from memberships m join organizations o on o.id = m.org_id and o.type = 'agency' and o.status = 'active'
                 where m.user_id = app.user_id())
$$;

-- Public branding for a login page or a signed-in customer. Returns nothing private.
create function app.public_branding(p_slug text)
returns table (org_id uuid, slug text, display_name text, primary_color text, secondary_color text, support_email text, login_heading text, logo_version timestamptz, favicon_version timestamptz)
language sql stable security definer set search_path = public, pg_temp as $$
  select a.id, a.slug, coalesce(w.display_name, a.name), coalesce(w.primary_color, '#1f5fd6'), coalesce(w.secondary_color, '#0e7c66'),
         w.support_email, w.login_heading,
         (select created_at from branding_assets b where b.org_id = a.id and b.kind = 'logo'),
         (select created_at from branding_assets b where b.org_id = a.id and b.kind = 'favicon')
  from organizations o
  join organizations a on a.id = case when o.type = 'customer' then o.parent_id else o.id end
  left join white_label_settings w on w.org_id = a.id
  where o.slug = p_slug and a.type = 'agency' and a.status = 'active' and a.deleted_at is null
$$;
create function app.public_brand_asset(p_org uuid, p_kind text) returns table (mime text, bytes bytea)
language sql stable security definer set search_path = public, pg_temp as $$
  select b.mime, b.bytes from branding_assets b join organizations o on o.id = b.org_id and o.status = 'active' and o.deleted_at is null
  where b.org_id = p_org and b.kind = p_kind
$$;

-- Plan limits are enforced in the database, under a lock, so parallel requests cannot pass them.
create function app.enforce_customer_limit() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare lim int; sub subscriptions%rowtype;
begin
  if new.type <> 'customer' then return new; end if;
  perform 1 from organizations where id = new.parent_id for update;
  select * into sub from subscriptions where subscriber_org_id = new.parent_id and status in ('trialing','active','past_due');
  if not found then raise exception 'no_subscription' using errcode = 'P0001'; end if;
  lim := (sub.limits->>'customers')::int;
  if lim is not null and (select count(*) from organizations where parent_id = new.parent_id and deleted_at is null) >= lim then
    raise exception 'customer_limit' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger organizations_customer_limit before insert on organizations for each row execute function app.enforce_customer_limit();

create function app.enforce_seat_limit() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare lim int;
begin
  perform 1 from organizations where id = new.org_id for update;
  select (limits->>'seats')::int into lim from subscriptions where subscriber_org_id = new.org_id and status in ('trialing','active','past_due');
  if lim is not null and (select count(*) from memberships where org_id = new.org_id) >= lim then
    raise exception 'seat_limit' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger memberships_seat_limit before insert on memberships for each row execute function app.enforce_seat_limit();

revoke execute on all functions in schema app from public;
grant execute on function app.user_id(), app.org_ids(text), app.is_platform_admin(), app.is_agency_member() to agentops_app, agentops_auth, agentops_worker;
grant execute on function app.public_branding(text), app.public_brand_asset(uuid, text) to agentops_app;

-- ---------------------------------------------------------------- RLS
do $$ declare t text; begin
  for t in select tablename from pg_tables where schemaname = 'public' and tablename <> 'schema_migrations' loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;

-- reference data
grant select on roles, permissions, role_permissions to agentops_app, agentops_auth;
create policy read_all on roles for select using (true);
create policy read_all on permissions for select using (true);
create policy read_all on role_permissions for select using (true);

-- users: never the password hash
grant select (id, email, full_name, status, last_login_at, created_at) on users to agentops_app;
create policy app_read on users for select to agentops_app
  using (id = app.user_id() or exists (select 1 from memberships m where m.user_id = users.id));

-- organizations
grant select, insert on organizations to agentops_app;
grant update (name, status) on organizations to agentops_app;
-- parent_id is checked too, so a row is visible to the statement that creates it
create policy app_read on organizations for select to agentops_app
  using (id in (select app.org_ids()) or parent_id in (select app.org_ids('customers.read')));
create policy app_insert_agency on organizations for insert to agentops_app
  with check (type = 'agency' and app.is_platform_admin());
create policy app_insert_customer on organizations for insert to agentops_app
  with check (type = 'customer' and parent_id in (select app.org_ids('customers.write')));
create policy app_update on organizations for update to agentops_app
  using ((type = 'agency' and app.is_platform_admin()) or (type = 'customer' and parent_id in (select app.org_ids('customers.write'))));

grant select, insert, update on agencies to agentops_app;
create policy app_all on agencies for all to agentops_app using (app.is_platform_admin()) with check (app.is_platform_admin());

grant select, insert, update on customers to agentops_app;
create policy app_read on customers for select to agentops_app using (agency_id in (select app.org_ids('customers.read')));
create policy app_insert on customers for insert to agentops_app with check (agency_id in (select app.org_ids('customers.write')));
create policy app_update on customers for update to agentops_app using (agency_id in (select app.org_ids('customers.write')));

-- memberships are created only by accepting an invitation (agentops_auth)
grant select, delete on memberships to agentops_app;
grant update (role_key) on memberships to agentops_app;
create policy app_read on memberships for select to agentops_app using (user_id = app.user_id() or org_id in (select app.org_ids('members.read')));
create policy app_update on memberships for update to agentops_app using (org_id in (select app.org_ids('members.write')));
create policy app_delete on memberships for delete to agentops_app using (org_id in (select app.org_ids('members.write')));

grant select (id, org_id, email, role_key, invited_by, expires_at, accepted_at, revoked_at, created_at), insert on invitations to agentops_app;
grant update (revoked_at) on invitations to agentops_app;
create policy app_read on invitations for select to agentops_app using (org_id in (select app.org_ids('members.write')));
create policy app_insert on invitations for insert to agentops_app with check (org_id in (select app.org_ids('members.write')) and invited_by = app.user_id());
create policy app_update on invitations for update to agentops_app using (org_id in (select app.org_ids('members.write')));

-- plans: agencies see the platform's active plans; customers never see wholesale prices
grant select, insert, update on pricing_plans to agentops_app;
create policy app_read on pricing_plans for select to agentops_app using (
  owner_org_id in (select app.org_ids('subscriptions.write'))
  or (is_active and app.is_agency_member() and owner_org_id = (select o.parent_id from organizations o where o.type = 'agency' and o.id in (select app.org_ids()) limit 1)));
create policy app_insert on pricing_plans for insert to agentops_app with check (owner_org_id in (select app.org_ids('plans.write')));
create policy app_update on pricing_plans for update to agentops_app using (owner_org_id in (select app.org_ids('plans.write')));

grant select, insert, update on subscriptions to agentops_app;
create policy app_read on subscriptions for select to agentops_app
  using (seller_org_id in (select app.org_ids('billing.read')) or subscriber_org_id in (select app.org_ids('billing.read')));
create policy app_insert on subscriptions for insert to agentops_app with check (seller_org_id in (select app.org_ids('subscriptions.write')));
create policy app_update on subscriptions for update to agentops_app using (seller_org_id in (select app.org_ids('subscriptions.write')));

grant select, insert on payments to agentops_app;
create policy app_read on payments for select to agentops_app
  using (seller_org_id in (select app.org_ids('billing.read')) or subscriber_org_id in (select app.org_ids('billing.read')));
create policy app_insert on payments for insert to agentops_app
  with check (provider = 'offline' and recorded_by = app.user_id() and seller_org_id in (select app.org_ids('subscriptions.write')));

grant select, insert, update on white_label_settings to agentops_app;
create policy app_read on white_label_settings for select to agentops_app using (org_id in (select app.org_ids()));
create policy app_insert on white_label_settings for insert to agentops_app with check (org_id in (select app.org_ids('branding.write')));
create policy app_update on white_label_settings for update to agentops_app using (org_id in (select app.org_ids('branding.write')));
grant select, insert, delete on branding_assets to agentops_app;
create policy app_all on branding_assets for all to agentops_app
  using (org_id in (select app.org_ids('branding.write'))) with check (org_id in (select app.org_ids('branding.write')));

grant select, insert on audit_logs to agentops_app;
create policy app_read on audit_logs for select to agentops_app using (org_id in (select app.org_ids('audit.read')));
create policy app_insert on audit_logs for insert to agentops_app with check (actor_user_id = app.user_id() and org_id in (select app.org_ids()));

-- write-only for the app: queued mail contains one-time links
grant insert on email_outbox to agentops_app, agentops_auth;
create policy app_insert on email_outbox for insert to agentops_app with check (org_id in (select app.org_ids('members.write')));
create policy auth_insert on email_outbox for insert to agentops_auth with check (true);

-- auth role: identity tables only, no customer, plan or billing data
grant select, insert, update on users to agentops_auth;
grant select, insert, update, delete on sessions, password_resets to agentops_auth;
grant select, insert on memberships to agentops_auth;
grant select on organizations to agentops_auth;
grant select on invitations to agentops_auth;
grant update (accepted_at) on invitations to agentops_auth;
grant insert on audit_logs to agentops_auth;
create policy auth_all on users for all to agentops_auth using (true) with check (true);
create policy auth_all on sessions for all to agentops_auth using (true) with check (true);
create policy auth_all on password_resets for all to agentops_auth using (true) with check (true);
create policy auth_all on memberships for all to agentops_auth using (true) with check (true);
create policy auth_read on organizations for select to agentops_auth using (true);
create policy auth_all on invitations for all to agentops_auth using (true) with check (true);
create policy auth_insert on audit_logs for insert to agentops_auth with check (true);

-- worker role
grant select, update on email_outbox, subscriptions to agentops_worker;
grant select, delete on sessions, password_resets to agentops_worker;
grant insert on audit_logs to agentops_worker;
create policy worker_all on email_outbox for all to agentops_worker using (true) with check (true);
create policy worker_all on subscriptions for all to agentops_worker using (true) with check (true);
create policy worker_all on sessions for all to agentops_worker using (true) with check (true);
create policy worker_all on password_resets for all to agentops_worker using (true) with check (true);
create policy worker_insert on audit_logs for insert to agentops_worker with check (true);
