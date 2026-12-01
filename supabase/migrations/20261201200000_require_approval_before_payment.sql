begin;

create or replace function public.reconcile_payment_transaction(
  p_transaction_id uuid, p_installment_id uuid
) returns void language plpgsql security invoker set search_path = '' as $$
declare t public.payment_transactions%rowtype; i public.installments%rowtype; remaining bigint;
begin
  select * into t from public.payment_transactions where id = p_transaction_id for update;
  select * into i from public.installments where id = p_installment_id for update;
  if t.id is null or i.id is null or t.organization_id <> i.organization_id or t.status <> 'unmatched'
    or i.status <> 'open' or not private.user_can_reconcile_work(t.organization_id, t.work_unit_id) then
    raise exception 'PAYMENT_RECONCILIATION_NOT_ALLOWED' using errcode = '42501';
  end if;
  if not exists (select 1 from public.obligations o where o.id = i.obligation_id
      and o.work_unit_id = t.work_unit_id and (o.purchase_order_id is null or exists (
        select 1 from public.documents d where d.purchase_order_id = o.purchase_order_id and d.approval_status = 'approved'
      ))) then
    raise exception 'INVOICE_APPROVAL_REQUIRED_OR_WORK_MISMATCH' using errcode = '22023';
  end if;
  remaining := greatest(i.amount_cents - i.paid_cents, 0);
  if remaining = 0 or t.amount_cents > remaining then raise exception 'PAYMENT_AMOUNT_MISMATCH' using errcode = '22023'; end if;
  update public.installments set paid_cents = paid_cents + t.amount_cents,
    status = case when paid_cents + t.amount_cents >= amount_cents then 'paid'::public.installment_status else status end,
    paid_at = case when paid_cents + t.amount_cents >= amount_cents then t.transaction_date else paid_at end,
    payment_note = coalesce(payment_note || E'\n', '') || 'Conciliação ' || t.id::text,
    updated_by = auth.uid(), updated_at = now()
  where id = i.id;
  update public.payment_transactions set status = 'reconciled', installment_id = i.id,
    reconciled_by = auth.uid(), reconciled_at = now() where id = t.id;
  insert into public.audit_events (organization_id, actor_id, entity_type, entity_id, action, changed_fields, work_unit_id)
  values (t.organization_id, auth.uid(), 'payment_transaction', t.id, 'payment_reconciled',
    array['status','installment_id','reconciled_by','reconciled_at'], t.work_unit_id);
end;
$$;

create or replace function public.mark_installment_paid(
  p_installment_id uuid, p_paid_at date
) returns void language plpgsql security invoker set search_path = '' as $$
declare i public.installments%rowtype;
begin
  select * into i from public.installments where id = p_installment_id for update;
  if not found or i.status <> 'open' then raise exception 'INSTALLMENT_NOT_OPEN' using errcode = '22023'; end if;
  if not private.user_can_reconcile_work(i.organization_id, (
    select o.work_unit_id from public.obligations o where o.id = i.obligation_id
  )) then raise exception 'FINANCE_PERMISSION_REQUIRED' using errcode = '42501'; end if;
  if exists (select 1 from public.obligations o where o.id = i.obligation_id and o.purchase_order_id is not null)
    and not exists (select 1 from public.obligations o join public.documents d on d.purchase_order_id = o.purchase_order_id
      where o.id = i.obligation_id and d.approval_status = 'approved') then
    raise exception 'INVOICE_APPROVAL_REQUIRED' using errcode = '22023';
  end if;
  update public.installments set status = 'paid', paid_at = p_paid_at, paid_cents = amount_cents,
    updated_by = auth.uid(), updated_at = now() where id = i.id;
end;
$$;
revoke all on function public.mark_installment_paid(uuid, date) from public, anon;
grant execute on function public.mark_installment_paid(uuid, date) to authenticated;

commit;
