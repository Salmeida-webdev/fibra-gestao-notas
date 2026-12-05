begin;

create table if not exists public.purchase_order_imports (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  work_unit_id uuid not null,
  created_by uuid not null references auth.users(id),
  original_name text not null check (length(trim(original_name)) between 1 and 255),
  storage_path text not null,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes bigint not null check (size_bytes > 0 and size_bytes <= 52428800),
  billing_type text not null check (billing_type in ('fibra', 'direct')),
  status text not null default 'uploaded'
    check (status in ('uploaded', 'processing', 'review_required', 'created', 'failed')),
  provider_operation_id text,
  extraction_data jsonb not null default '{}'::jsonb,
  error_code text,
  created_count integer not null default 0 check (created_count >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  unique (organization_id, sha256),
  foreign key (work_unit_id, organization_id)
    references public.work_units(id, organization_id)
);

create index if not exists purchase_order_imports_unit_created_idx
  on public.purchase_order_imports (organization_id, work_unit_id, created_at desc);

alter table public.purchase_order_imports enable row level security;

create policy purchase_order_imports_read on public.purchase_order_imports
  for select to authenticated
  using (private.user_can_access_work(organization_id, work_unit_id));

create policy purchase_order_imports_create on public.purchase_order_imports
  for insert to authenticated
  with check (
    private.user_can_write_work(organization_id, work_unit_id)
    and created_by = auth.uid()
  );

create policy purchase_order_imports_update on public.purchase_order_imports
  for update to authenticated
  using (private.user_can_write_work(organization_id, work_unit_id) and created_by = auth.uid())
  with check (private.user_can_write_work(organization_id, work_unit_id) and created_by = auth.uid());

grant select, insert, update on public.purchase_order_imports to authenticated;

commit;
