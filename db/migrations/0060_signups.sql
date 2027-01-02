-- People without an account ask for one on the platform's own site. A Super Admin approves or declines.
-- org_id is always the platform. Agencies and customers never see these rows.
create table signup_requests (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations on delete cascade,
  business_name text not null check (length(business_name) between 2 and 120),
  contact_name text not null check (length(contact_name) between 2 and 120),
  email text not null check (email = lower(email) and length(email) <= 254),
  phone text check (length(phone) <= 30),
  message text check (length(message) <= 1000),
  status text not null default 'pending' check (status in ('pending', 'approved', 'declined')),
  agency_id uuid references organizations on delete set null,
  decided_by uuid references users on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'pending') = (decided_at is null))
);
create unique index signup_requests_waiting_key on signup_requests (email) where status = 'pending';
create index signup_requests_org_idx on signup_requests (org_id, created_at desc);
create index signup_requests_agency_idx on signup_requests (agency_id);
create trigger signup_requests_touch before update on signup_requests for each row execute function app.touch();

alter table signup_requests enable row level security;
grant select, delete on signup_requests to agentops_app;
grant update (status, agency_id, decided_by, decided_at) on signup_requests to agentops_app;
create policy app_read on signup_requests for select to agentops_app using (org_id in (select app.org_ids('platform.manage')));
create policy app_update on signup_requests for update to agentops_app using (org_id in (select app.org_ids('platform.manage')));
create policy app_delete on signup_requests for delete to agentops_app using (org_id in (select app.org_ids('platform.manage')));

-- The only way in for someone without an account. It can add a waiting request and nothing else.
-- A second request from the same address changes nothing and says nothing, so it reveals no one.
-- p_link is null when no mail server is set, so that no mail piles up.
create function app.request_signup(p_business text, p_name text, p_email text, p_phone text, p_message text, p_from text, p_link text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare platform uuid;
begin
  select id into platform from organizations where type = 'platform';
  if (select count(*) from signup_requests where status = 'pending') >= 500 then raise exception 'signups_full' using errcode = 'P0001'; end if;
  insert into signup_requests (org_id, business_name, contact_name, email, phone, message) values (platform, p_business, p_name, p_email, p_phone, p_message)
    on conflict (email) where status = 'pending' do nothing;
  if found and p_link is not null then
    insert into email_outbox (org_id, to_email, from_name, reply_to, subject, body_text)
    select platform, u.email, p_from, null, 'New sign-up request',
      'Someone asked for an account. See who it is, then approve or decline:' || e'\n' || p_link
    from memberships m join users u on u.id = m.user_id and u.status = 'active' where m.org_id = platform and m.role_key = 'super_admin';
  end if;
end $$;
revoke execute on function app.request_signup(text, text, text, text, text, text, text) from public;
grant execute on function app.request_signup(text, text, text, text, text, text, text) to agentops_app;
