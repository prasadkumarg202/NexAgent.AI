-- Finishes 0020 and 0021, which were already on main.

-- A seller can waive a usage bill or drop a credit request. A plan's bill goes away by changing or cancelling the plan.
create function app.void_invoice(p_invoice uuid, p_reason text) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from invoices where id = p_invoice and app.may(seller_org_id, 'subscriptions.write')) then raise exception 'not the seller' using errcode = 'insufficient_privilege'; end if;
  update invoices set status = 'void', voided_at = now(), void_reason = p_reason where id = p_invoice and status = 'open' and kind <> 'subscription';
  if not found then raise exception 'invoice_closed' using errcode = 'P0001'; end if;
end $$;
revoke execute on function app.void_invoice(uuid, text) from public;
grant execute on function app.void_invoice(uuid, text) to agentops_app;

grant select on credit_entries to agentops_worker;
create policy worker_read on credit_entries for select to agentops_worker using (true);

-- Payments go through the billing functions only.
drop policy app_insert on payments;
revoke insert on payments from agentops_app;

-- Chat alerts link to the agency's own address.
grant execute on function app.agency_host(uuid, text) to agentops_runtime;
