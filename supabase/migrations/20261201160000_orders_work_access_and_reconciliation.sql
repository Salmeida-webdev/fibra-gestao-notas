begin;

do $$ begin
  create type public.work_unit_kind as enum ('work', 'headquarters');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.workflow_decision as enum ('approved', 'rejected');
exception when duplicate_object then null; end $$;

create table if not exists public.work_units (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 160),
  kind public.work_unit_kind not null default 'work',
  active boolean not null default true,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  unique (id, organization_id),
  unique (organization_id, name)
);

create table if not exists public.work_unit_members (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  work_unit_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('manager', 'finance', 'operator', 'viewer')),
  created_at timestamptz not null default now(),
  primary key (work_unit_id, user_id),
  foreign key (work_unit_id, organization_id) references public.work_units(id, organization_id) on delete cascade
);

insert into public.work_units (organization_id, name, kind)
select id, 'Sede', 'headquarters'::public.work_unit_kind from public.organizations
on conflict (organization_id, name) do nothing;

create table if not exists public.purchase_orders (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  work_unit_id uuid not null,
  order_number text not null check (length(trim(order_number)) between 1 and 100),
  supplier_name text not null check (length(trim(supplier_name)) between 1 and 240),
  description text,
  amount_cents bigint check (amount_cents is null or amount_cents >= 0),
  billing_type text not null check (billing_type in ('fibra', 'direct')),
  status text not null default 'open' check (status in ('open', 'partially_billed', 'billed', 'cancelled')),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  unique (organization_id, work_unit_id, order_number),
  foreign key (work_unit_id, organization_id) references public.work_units(id, organization_id)
);
create index if not exists purchase_orders_unit_created_idx on public.purchase_orders (work_unit_id, created_at desc);

alter table public.documents add column if not exists work_unit_id uuid;
alter table public.documents add column if not exists purchase_order_id uuid;
alter table public.documents add column if not exists billing_type text check (billing_type is null or billing_type in ('fibra', 'direct'));
alter table public.documents add column if not exists approval_status text not null default 'not_required'
  check (approval_status in ('not_required', 'pending', 'approved', 'rejected'));
alter table public.documents add constraint documents_work_unit_org_fk
  foreign key (work_unit_id, organization_id) references public.work_units(id, organization_id) not valid;
alter table public.documents add constraint documents_purchase_order_org_fk
  foreign key (purchase_order_id, organization_id) references public.purchase_orders(id, organization_id) not valid;

alter table public.obligations add column if not exists work_unit_id uuid;
alter table public.obligations add column if not exists purchase_order_id uuid;
alter table public.obligations add column if not exists billing_type text check (billing_type is null or billing_type in ('fibra', 'direct'));
alter table public.obligations add constraint obligations_work_unit_org_fk
  foreign key (work_unit_id, organization_id) references public.work_units(id, organization_id) not valid;
alter table public.obligations add constraint obligations_purchase_order_org_fk
  foreign key (purchase_order_id, organization_id) references public.purchase_orders(id, organization_id) not valid;
alter table public.installments add column if not exists paid_cents bigint not null default 0 check (paid_cents >= 0);
alter table public.installments add constraint installments_id_org_unique unique (id, organization_id);
alter table public.audit_events add column if not exists work_unit_id uuid;

create table if not exists public.workflow_approvals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  work_unit_id uuid not null,
  purchase_order_id uuid,
  document_id uuid not null,
  actor_id uuid not null references auth.users(id),
  decision public.workflow_decision not null,
  comment text,
  document_sha256 text not null check (document_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  foreign key (work_unit_id, organization_id) references public.work_units(id, organization_id),
  foreign key (purchase_order_id, organization_id) references public.purchase_orders(id, organization_id),
  foreign key (document_id, organization_id) references public.documents(id, organization_id)
);
create index if not exists workflow_approvals_document_idx on public.workflow_approvals (document_id, created_at desc);

create table if not exists public.payment_import_batches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  work_unit_id uuid not null,
  original_name text not null,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  row_count integer not null default 0 check (row_count >= 0),
  imported_by uuid not null references auth.users(id),
  imported_at timestamptz not null default now(),
  foreign key (work_unit_id, organization_id) references public.work_units(id, organization_id),
  unique (organization_id, sha256)
);

create table if not exists public.payment_transactions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  work_unit_id uuid not null,
  batch_id uuid not null references public.payment_import_batches(id) on delete cascade,
  transaction_date date not null,
  amount_cents bigint not null check (amount_cents > 0),
  description text not null,
  reference text,
  status text not null default 'unmatched' check (status in ('unmatched', 'reconciled', 'ignored')),
  installment_id uuid,
  imported_by uuid not null references auth.users(id),
  reconciled_by uuid references auth.users(id),
  reconciled_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (work_unit_id, organization_id) references public.work_units(id, organization_id),
  foreign key (installment_id, organization_id) references public.installments(id, organization_id)
);
create index if not exists payment_transactions_unit_date_idx on public.payment_transactions (work_unit_id, transaction_date desc);

create or replace function private.user_can_access_work(target_org uuid, target_work uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.user_has_org_role(target_org, array['administrator']::public.member_role[])
    or (target_work is not null and exists (
      select 1 from public.work_unit_members m
      where m.organization_id = target_org and m.work_unit_id = target_work and m.user_id = auth.uid()
    ));
$$;
create or replace function private.user_can_write_work(target_org uuid, target_work uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.user_has_org_role(target_org, array['administrator']::public.member_role[])
    or (target_work is not null and exists (
      select 1 from public.work_unit_members m
      where m.organization_id = target_org and m.work_unit_id = target_work and m.user_id = auth.uid()
        and m.role in ('manager', 'finance', 'operator')
    ));
$$;
create or replace function private.user_can_approve_work(target_org uuid, target_work uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.user_has_org_role(target_org, array['administrator']::public.member_role[])
    or (target_work is not null and exists (
      select 1 from public.work_unit_members m
      where m.organization_id = target_org and m.work_unit_id = target_work and m.user_id = auth.uid()
        and m.role = 'manager'
    ));
$$;
create or replace function private.user_can_reconcile_work(target_org uuid, target_work uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.user_has_org_role(target_org, array['administrator']::public.member_role[])
    or (target_work is not null and exists (
      select 1 from public.work_unit_members m
      where m.organization_id = target_org and m.work_unit_id = target_work and m.user_id = auth.uid()
        and m.role = 'finance'
    ));
$$;
revoke all on function private.user_can_access_work(uuid, uuid) from public, anon, authenticated;
revoke all on function private.user_can_write_work(uuid, uuid) from public, anon, authenticated;
revoke all on function private.user_can_approve_work(uuid, uuid) from public, anon, authenticated;
revoke all on function private.user_can_reconcile_work(uuid, uuid) from public, anon, authenticated;
grant execute on function private.user_can_access_work(uuid, uuid) to authenticated;
grant execute on function private.user_can_write_work(uuid, uuid) to authenticated;
grant execute on function private.user_can_approve_work(uuid, uuid) to authenticated;
grant execute on function private.user_can_reconcile_work(uuid, uuid) to authenticated;

alter table public.work_units enable row level security;
alter table public.work_unit_members enable row level security;
alter table public.purchase_orders enable row level security;
alter table public.workflow_approvals enable row level security;
alter table public.payment_import_batches enable row level security;
alter table public.payment_transactions enable row level security;

create policy work_units_read on public.work_units for select to authenticated
  using (private.user_can_access_work(organization_id, id) or private.user_has_org_role(organization_id, array['administrator']::public.member_role[]));
create policy work_units_admin_manage on public.work_units for all to authenticated
  using (private.user_has_org_role(organization_id, array['administrator']::public.member_role[]))
  with check (private.user_has_org_role(organization_id, array['administrator']::public.member_role[]));
create policy work_unit_members_read on public.work_unit_members for select to authenticated
  using (private.user_can_access_work(organization_id, work_unit_id));
create policy work_unit_members_admin_manage on public.work_unit_members for all to authenticated
  using (private.user_has_org_role(organization_id, array['administrator']::public.member_role[]))
  with check (private.user_has_org_role(organization_id, array['administrator']::public.member_role[]));
create policy purchase_orders_read on public.purchase_orders for select to authenticated
  using (private.user_can_access_work(organization_id, work_unit_id));
create policy purchase_orders_manage on public.purchase_orders for all to authenticated
  using (private.user_can_write_work(organization_id, work_unit_id))
  with check (private.user_can_write_work(organization_id, work_unit_id) and created_by = auth.uid());

create or replace function private.refresh_purchase_order_status()
returns trigger language plpgsql security definer set search_path = '' as $$
declare target_order uuid; total_billed numeric; ordered_amount bigint;
begin
  target_order := coalesce(new.purchase_order_id, old.purchase_order_id);
  if target_order is null then return coalesce(new, old); end if;
  select amount_cents into ordered_amount from public.purchase_orders where id = target_order;
  select coalesce(sum(total_cents),0) into total_billed from public.obligations
    where purchase_order_id = target_order and status = 'confirmed';
  update public.purchase_orders set status = case
    when total_billed = 0 then 'open'
    when ordered_amount is not null and total_billed < ordered_amount then 'partially_billed'
    else 'billed' end, updated_at = now()
  where id = target_order and status <> 'cancelled';
  return coalesce(new, old);
end;
$$;
drop trigger if exists refresh_purchase_order_status on public.obligations;
create trigger refresh_purchase_order_status after insert or update of purchase_order_id, total_cents, status or delete
on public.obligations for each row execute function private.refresh_purchase_order_status();
create policy approvals_read on public.workflow_approvals for select to authenticated
  using (private.user_can_access_work(organization_id, work_unit_id));
create policy approvals_append on public.workflow_approvals for insert to authenticated
  with check (private.user_can_approve_work(organization_id, work_unit_id) and actor_id = auth.uid());
create policy payment_batches_read on public.payment_import_batches for select to authenticated
  using (private.user_can_access_work(organization_id, work_unit_id));
create policy payment_batches_insert on public.payment_import_batches for insert to authenticated
  with check (private.user_can_reconcile_work(organization_id, work_unit_id) and imported_by = auth.uid());
create policy payment_transactions_read on public.payment_transactions for select to authenticated
  using (private.user_can_access_work(organization_id, work_unit_id));
create policy payment_transactions_insert on public.payment_transactions for insert to authenticated
  with check (private.user_can_reconcile_work(organization_id, work_unit_id) and imported_by = auth.uid());
create policy payment_transactions_update on public.payment_transactions for update to authenticated
  using (private.user_can_reconcile_work(organization_id, work_unit_id))
  with check (private.user_can_reconcile_work(organization_id, work_unit_id));

-- Existing records without an explicit work assignment remain administrator-only.
drop policy if exists "members read documents" on public.documents;
drop policy if exists "operators manage documents" on public.documents;
drop policy if exists "operators update documents" on public.documents;
drop policy if exists "administrators delete documents" on public.documents;
create policy documents_scoped_read on public.documents for select to authenticated
  using (private.user_can_access_work(organization_id, work_unit_id));
create policy documents_scoped_insert on public.documents for insert to authenticated
  with check (private.user_can_write_work(organization_id, work_unit_id) and uploaded_by = auth.uid());
create policy documents_scoped_update on public.documents for update to authenticated
  using (private.user_can_write_work(organization_id, work_unit_id))
  with check (private.user_can_write_work(organization_id, work_unit_id));
create policy documents_admin_delete on public.documents for delete to authenticated
  using (private.user_has_org_role(organization_id, array['administrator']::public.member_role[]));

drop policy if exists "members read obligations" on public.obligations;
drop policy if exists "operators create obligations" on public.obligations;
drop policy if exists "operators update obligations" on public.obligations;
drop policy if exists "administrators delete obligations" on public.obligations;
create policy obligations_scoped_read on public.obligations for select to authenticated
  using (private.user_can_access_work(organization_id, work_unit_id));
create policy obligations_scoped_insert on public.obligations for insert to authenticated
  with check (private.user_can_write_work(organization_id, work_unit_id) and created_by = auth.uid());
create policy obligations_scoped_update on public.obligations for update to authenticated
  using (private.user_can_write_work(organization_id, work_unit_id))
  with check (private.user_can_write_work(organization_id, work_unit_id));
create policy obligations_admin_delete on public.obligations for delete to authenticated
  using (private.user_has_org_role(organization_id, array['administrator']::public.member_role[]));

drop policy if exists "members read installments" on public.installments;
drop policy if exists "operators manage installments" on public.installments;
create policy installments_scoped_read on public.installments for select to authenticated
  using (exists (select 1 from public.obligations o where o.id = obligation_id and o.organization_id = installments.organization_id
    and private.user_can_access_work(o.organization_id, o.work_unit_id)));
create policy installments_scoped_manage on public.installments for all to authenticated
  using (exists (select 1 from public.obligations o where o.id = obligation_id and o.organization_id = installments.organization_id
    and private.user_can_write_work(o.organization_id, o.work_unit_id)))
  with check (exists (select 1 from public.obligations o where o.id = obligation_id and o.organization_id = installments.organization_id
    and private.user_can_write_work(o.organization_id, o.work_unit_id)));

drop policy if exists "members read document pages" on public.document_pages;
drop policy if exists "operators manage document pages" on public.document_pages;
create policy document_pages_scoped_read on public.document_pages for select to authenticated
  using (exists (select 1 from public.documents d where d.id = document_id and d.organization_id = document_pages.organization_id
    and private.user_can_access_work(d.organization_id, d.work_unit_id)));
create policy document_pages_scoped_manage on public.document_pages for all to authenticated
  using (exists (select 1 from public.documents d where d.id = document_id and d.organization_id = document_pages.organization_id
    and private.user_can_write_work(d.organization_id, d.work_unit_id)))
  with check (exists (select 1 from public.documents d where d.id = document_id and d.organization_id = document_pages.organization_id
    and private.user_can_write_work(d.organization_id, d.work_unit_id)));

drop policy if exists "members read extracted fields" on public.document_extractions;
drop policy if exists "operators manage extracted fields" on public.document_extractions;
create policy document_extractions_scoped_read on public.document_extractions for select to authenticated
  using (exists (select 1 from public.document_pages p join public.documents d on d.id = p.document_id
    where p.id = document_page_id and p.organization_id = document_extractions.organization_id
      and private.user_can_access_work(d.organization_id, d.work_unit_id)));
create policy document_extractions_scoped_manage on public.document_extractions for all to authenticated
  using (exists (select 1 from public.document_pages p join public.documents d on d.id = p.document_id
    where p.id = document_page_id and p.organization_id = document_extractions.organization_id
      and private.user_can_write_work(d.organization_id, d.work_unit_id)))
  with check (exists (select 1 from public.document_pages p join public.documents d on d.id = p.document_id
    where p.id = document_page_id and p.organization_id = document_extractions.organization_id
      and private.user_can_write_work(d.organization_id, d.work_unit_id)));

drop policy if exists "members read document links" on public.document_links;
drop policy if exists "operators manage document links" on public.document_links;
create policy document_links_scoped_read on public.document_links for select to authenticated
  using (exists (select 1 from public.obligations o where o.id = obligation_id and o.organization_id = document_links.organization_id
    and private.user_can_access_work(o.organization_id, o.work_unit_id)));
create policy document_links_scoped_manage on public.document_links for all to authenticated
  using (exists (select 1 from public.obligations o where o.id = obligation_id and o.organization_id = document_links.organization_id
    and private.user_can_write_work(o.organization_id, o.work_unit_id)))
  with check (exists (select 1 from public.obligations o where o.id = obligation_id and o.organization_id = document_links.organization_id
    and private.user_can_write_work(o.organization_id, o.work_unit_id)));

drop policy if exists "operators read OCR jobs" on public.ocr_jobs;
drop policy if exists "operators create OCR jobs" on public.ocr_jobs;
drop policy if exists "operators update OCR jobs" on public.ocr_jobs;
create policy ocr_jobs_scoped_read on public.ocr_jobs for select to authenticated
  using (exists (select 1 from public.documents d where d.id = document_id and d.organization_id = ocr_jobs.organization_id
    and private.user_can_access_work(d.organization_id, d.work_unit_id)));
create policy ocr_jobs_scoped_insert on public.ocr_jobs for insert to authenticated
  with check (created_by = auth.uid() and exists (select 1 from public.documents d where d.id = document_id
    and d.organization_id = ocr_jobs.organization_id and private.user_can_write_work(d.organization_id, d.work_unit_id)));
create policy ocr_jobs_scoped_update on public.ocr_jobs for update to authenticated
  using (exists (select 1 from public.documents d where d.id = document_id and d.organization_id = ocr_jobs.organization_id
    and private.user_can_write_work(d.organization_id, d.work_unit_id)))
  with check (exists (select 1 from public.documents d where d.id = document_id and d.organization_id = ocr_jobs.organization_id
    and private.user_can_write_work(d.organization_id, d.work_unit_id)));
create policy scoped_audit_insert on public.audit_events for insert to authenticated
  with check (actor_id = auth.uid() and work_unit_id is not null
    and private.user_can_access_work(organization_id, work_unit_id));

-- Restrict access to files using the first two segments: organization/work/document/file.
create or replace function private.storage_path_work_unit_id(object_name text)
returns uuid language sql immutable set search_path = '' as $$
  select case when split_part(object_name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then split_part(object_name, '/', 2)::uuid else null end;
$$;
create or replace function private.storage_path_org_id(object_name text)
returns uuid language sql immutable set search_path = '' as $$
  select private.storage_path_organization_id(object_name);
$$;
drop policy if exists "members read private financial documents" on storage.objects;
drop policy if exists "operators upload private financial documents" on storage.objects;
drop policy if exists "operators update private financial documents" on storage.objects;
drop policy if exists "administrators delete private financial documents" on storage.objects;
create policy scoped_read_private_financial_documents on storage.objects for select to authenticated
  using (bucket_id = 'financial-documents' and private.user_can_access_work(
    private.storage_path_org_id(name), private.storage_path_work_unit_id(name)));
create policy scoped_upload_private_financial_documents on storage.objects for insert to authenticated
  with check (bucket_id = 'financial-documents' and private.user_can_write_work(
    private.storage_path_org_id(name), private.storage_path_work_unit_id(name)));
create policy scoped_update_private_financial_documents on storage.objects for update to authenticated
  using (bucket_id = 'financial-documents' and private.user_can_write_work(
    private.storage_path_org_id(name), private.storage_path_work_unit_id(name)))
  with check (bucket_id = 'financial-documents' and private.user_can_write_work(
    private.storage_path_org_id(name), private.storage_path_work_unit_id(name)));
create policy scoped_delete_private_financial_documents on storage.objects for delete to authenticated
  using (bucket_id = 'financial-documents' and private.user_has_org_role(
    private.storage_path_org_id(name), array['administrator']::public.member_role[]));

create or replace function public.record_workflow_approval(
  p_document_id uuid, p_decision public.workflow_decision, p_comment text default null
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare d public.documents%rowtype; a uuid;
begin
  select * into d from public.documents where id = p_document_id for update;
  if not found or d.work_unit_id is null then raise exception 'DOCUMENT_OR_WORK_NOT_FOUND' using errcode = 'P0002'; end if;
  if not private.user_can_approve_work(d.organization_id, d.work_unit_id) then
    raise exception 'WORK_MANAGER_PERMISSION_REQUIRED' using errcode = '42501';
  end if;
  if d.status <> 'confirmed' or d.purchase_order_id is null then
    raise exception 'DOCUMENT_NOT_READY_FOR_APPROVAL' using errcode = '22023';
  end if;
  insert into public.workflow_approvals (organization_id, work_unit_id, purchase_order_id, document_id,
    actor_id, decision, comment, document_sha256)
  values (d.organization_id, d.work_unit_id, d.purchase_order_id, d.id, auth.uid(), p_decision,
    nullif(trim(p_comment), ''), d.sha256) returning id into a;
  update public.documents set approval_status = p_decision::text where id = d.id;
  insert into public.audit_events (organization_id, actor_id, entity_type, entity_id, action, changed_fields, work_unit_id)
  values (d.organization_id, auth.uid(), 'document', d.id, 'manager_' || p_decision::text,
    array['approval_status','approved_by','approved_at','document_sha256'], d.work_unit_id);
  return a;
end;
$$;
revoke all on function public.record_workflow_approval(uuid, public.workflow_decision, text) from public, anon;
grant execute on function public.record_workflow_approval(uuid, public.workflow_decision, text) to authenticated;

create or replace function public.attach_confirmed_obligation_to_order(
  p_obligation_id uuid, p_document_id uuid, p_purchase_order_id uuid
) returns void language plpgsql security invoker set search_path = '' as $$
declare o public.obligations%rowtype; d public.documents%rowtype; po public.purchase_orders%rowtype;
begin
  select * into o from public.obligations where id = p_obligation_id for update;
  select * into d from public.documents where id = p_document_id for update;
  select * into po from public.purchase_orders where id = p_purchase_order_id;
  if o.id is null or d.id is null or po.id is null or o.organization_id <> d.organization_id
    or o.organization_id <> po.organization_id or d.status <> 'confirmed'
    or not private.user_can_write_work(o.organization_id, po.work_unit_id) then
    raise exception 'ORDER_LINK_NOT_ALLOWED' using errcode = '42501';
  end if;
  update public.documents set work_unit_id = po.work_unit_id, purchase_order_id = po.id,
    billing_type = po.billing_type, approval_status = 'pending'
  where id = d.id and organization_id = po.organization_id;
  update public.obligations set work_unit_id = po.work_unit_id, purchase_order_id = po.id,
    billing_type = po.billing_type
  where id = o.id and organization_id = po.organization_id;
  insert into public.audit_events (organization_id, actor_id, entity_type, entity_id, action, changed_fields, work_unit_id)
  values (o.organization_id, auth.uid(), 'obligation', o.id, 'linked_to_purchase_order',
    array['purchase_order_id','work_unit_id','billing_type'], po.work_unit_id);
end;
$$;
revoke all on function public.attach_confirmed_obligation_to_order(uuid, uuid, uuid) from public, anon;
grant execute on function public.attach_confirmed_obligation_to_order(uuid, uuid, uuid) to authenticated;

create or replace function private.assign_order_to_new_obligation()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare d public.documents%rowtype;
begin
  if current_setting('app.fibra_document_id', true) is null or current_setting('app.fibra_document_id', true) = '' then return new; end if;
  select * into d from public.documents
   where id = current_setting('app.fibra_document_id', true)::uuid
     and organization_id = new.organization_id;
  if not found or d.purchase_order_id is null or d.work_unit_id is null then
    raise exception 'DOCUMENT_PURCHASE_ORDER_REQUIRED' using errcode = '22023';
  end if;
  if not private.user_can_write_work(d.organization_id, d.work_unit_id) then
    raise exception 'WORK_ACCESS_REQUIRED' using errcode = '42501';
  end if;
  new.work_unit_id := d.work_unit_id;
  new.purchase_order_id := d.purchase_order_id;
  new.billing_type := d.billing_type;
  return new;
end;
$$;
drop trigger if exists assign_order_to_new_obligation on public.obligations;
create trigger assign_order_to_new_obligation before insert on public.obligations
  for each row execute function private.assign_order_to_new_obligation();

create or replace function public.confirm_order_document_candidate(
  p_organization_id uuid, p_document_id uuid, p_candidate_index integer,
  p_supplier_name text, p_document_kind text, p_document_number text,
  p_order_number text, p_issue_date date, p_installments jsonb
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare d public.documents%rowtype; result_id uuid;
begin
  select * into d from public.documents where id = p_document_id and organization_id = p_organization_id for update;
  if not found or d.purchase_order_id is null or d.work_unit_id is null then
    raise exception 'DOCUMENT_PURCHASE_ORDER_REQUIRED' using errcode = '22023';
  end if;
  if not private.user_can_write_work(d.organization_id, d.work_unit_id) then
    raise exception 'WORK_ACCESS_REQUIRED' using errcode = '42501';
  end if;
  perform set_config('app.fibra_document_id', d.id::text, true);
  result_id := public.confirm_document_candidate(p_organization_id, p_document_id, p_candidate_index,
    p_supplier_name, p_document_kind, p_document_number, p_order_number, p_issue_date, p_installments);
  perform set_config('app.fibra_document_id', '', true);
  update public.documents set approval_status = 'pending' where id = p_document_id;
  return result_id;
exception when others then
  perform set_config('app.fibra_document_id', '', true);
  raise;
end;
$$;
revoke all on function public.confirm_order_document_candidate(uuid, uuid, integer, text, text, text, text, date, jsonb) from public, anon;
grant execute on function public.confirm_order_document_candidate(uuid, uuid, integer, text, text, text, text, date, jsonb) to authenticated;

create or replace function public.reconcile_payment_transaction(
  p_transaction_id uuid, p_installment_id uuid
) returns void language plpgsql security invoker set search_path = '' as $$
declare t public.payment_transactions%rowtype; i public.installments%rowtype; remaining bigint;
begin
  select * into t from public.payment_transactions where id = p_transaction_id for update;
  select * into i from public.installments where id = p_installment_id for update;
  if t.id is null or i.id is null or t.organization_id <> i.organization_id or t.status <> 'unmatched'
    or not private.user_can_reconcile_work(t.organization_id, t.work_unit_id) then
    raise exception 'PAYMENT_RECONCILIATION_NOT_ALLOWED' using errcode = '42501';
  end if;
  if not exists (select 1 from public.obligations o where o.id = i.obligation_id and o.work_unit_id = t.work_unit_id) then
    raise exception 'INSTALLMENT_WORK_MISMATCH' using errcode = '22023';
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
revoke all on function public.reconcile_payment_transaction(uuid, uuid) from public, anon;
grant execute on function public.reconcile_payment_transaction(uuid, uuid) to authenticated;

grant select, insert, update, delete on public.work_units, public.work_unit_members, public.purchase_orders to authenticated;
grant select, insert on public.workflow_approvals to authenticated;
grant select, insert on public.payment_import_batches to authenticated;
grant select, insert, update on public.payment_transactions to authenticated;
grant execute on function private.storage_path_work_unit_id(text) to authenticated;
grant execute on function private.storage_path_org_id(text) to authenticated;

commit;
