-- FIBRA Gestão de Notas — schema inicial, criado do zero.
-- Não armazena texto OCR bruto. Extrações são propostas e só viram obrigações após confirmação.

create type public.member_role as enum ('administrator', 'operator', 'viewer');
create type public.document_status as enum ('uploaded', 'processing', 'review_required', 'confirmed', 'failed', 'duplicate');
create type public.page_role as enum ('financial_title', 'payment_slip', 'continuation', 'support', 'unknown');
create type public.obligation_status as enum ('pending_review', 'confirmed', 'cancelled');
create type public.installment_status as enum ('open', 'paid', 'cancelled');
create type public.ocr_job_status as enum ('queued', 'submitted', 'processing', 'succeeded', 'failed', 'needs_review');

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 160),
  logo_storage_path text,
  brand_primary_color text,
  created_at timestamptz not null default now()
);

create table public.organization_members (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role public.member_role not null default 'operator',
  created_at timestamptz not null default now(),
  primary key (organization_id, user_id)
);

create or replace function public.user_has_org_access(target_org_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.organization_members member
    where member.organization_id = target_org_id
      and member.user_id = auth.uid()
  );
$$;

create or replace function public.user_has_org_role(target_org_id uuid, allowed_roles public.member_role[])
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.organization_members member
    where member.organization_id = target_org_id
      and member.user_id = auth.uid()
      and member.role = any (allowed_roles)
  );
$$;

revoke all on function public.user_has_org_access(uuid) from public;
revoke all on function public.user_has_org_role(uuid, public.member_role[]) from public;
grant execute on function public.user_has_org_access(uuid) to authenticated;
grant execute on function public.user_has_org_role(uuid, public.member_role[]) to authenticated;

create table public.organization_settings (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  due_soon_days integer not null default 7 check (due_soon_days between 0 and 90),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id)
);

create table public.suppliers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  display_name text not null check (length(trim(display_name)) between 1 and 240),
  tax_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, display_name),
  unique (id, organization_id)
);

create table public.documents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  uploaded_by uuid not null references auth.users(id),
  original_name text not null check (length(original_name) between 1 and 255),
  storage_path text not null,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  mime_type text not null,
  size_bytes bigint not null check (size_bytes > 0),
  page_count integer check (page_count is null or page_count > 0),
  status public.document_status not null default 'uploaded',
  imported_at timestamptz not null default now(),
  duplicate_of uuid references public.documents(id),
  created_at timestamptz not null default now(),
  unique (organization_id, sha256),
  unique (id, organization_id),
  foreign key (duplicate_of, organization_id) references public.documents(id, organization_id)
);

create index documents_org_imported_idx on public.documents (organization_id, imported_at desc);
create index documents_org_status_idx on public.documents (organization_id, status);

create table public.document_pages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  document_id uuid not null references public.documents(id) on delete cascade,
  page_number integer not null check (page_number > 0),
  page_role public.page_role not null default 'unknown',
  document_kind text,
  classification_state text not null default 'needs_review'
    check (classification_state in ('proposed', 'confirmed', 'needs_review', 'rejected')),
  created_at timestamptz not null default now(),
  unique (document_id, page_number),
  unique (id, organization_id),
  foreign key (document_id, organization_id) references public.documents(id, organization_id) on delete cascade
);

create table public.document_extractions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  document_page_id uuid not null references public.document_pages(id) on delete cascade,
  field_key text not null check (field_key in (
    'supplier', 'document_number', 'order_number', 'issue_date', 'due_date', 'amount',
    'installment_number', 'our_number', 'payment_line', 'service_period'
  )),
  normalized_value text,
  field_state text not null check (field_state in ('present', 'not_detected', 'ambiguous', 'not_in_document')),
  confidence numeric(5,4) check (confidence is null or confidence between 0 and 1),
  evidence_kind text,
  evidence_unique boolean not null default false,
  confirmed_by uuid references auth.users(id),
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (document_page_id, field_key),
  foreign key (document_page_id, organization_id) references public.document_pages(id, organization_id) on delete cascade
);

create table public.obligations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  supplier_id uuid,
  supplier_name text not null,
  document_kind text not null,
  document_number text,
  order_number text,
  issue_date date,
  total_cents bigint not null check (total_cents >= 0),
  status public.obligation_status not null default 'pending_review',
  confirmed_by uuid references auth.users(id),
  confirmed_at timestamptz,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (supplier_id, organization_id) references public.suppliers(id, organization_id),
  updated_at timestamptz not null default now()
);

create index obligations_org_created_idx on public.obligations (organization_id, created_at desc);
create index obligations_org_status_idx on public.obligations (organization_id, status);
create index obligations_org_supplier_idx on public.obligations (organization_id, supplier_name);

create table public.installments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  obligation_id uuid not null,
  installment_number text,
  amount_cents bigint not null check (amount_cents >= 0),
  due_date date,
  status public.installment_status not null default 'open',
  paid_at date,
  payment_note text,
  updated_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (obligation_id, organization_id) references public.obligations(id, organization_id) on delete cascade,
  check ((status = 'paid' and paid_at is not null) or status <> 'paid')
);

create index installments_org_due_idx on public.installments (organization_id, due_date) where status = 'open';
create index installments_obligation_idx on public.installments (obligation_id);

create table public.document_links (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  document_page_id uuid not null,
  obligation_id uuid not null,
  relation_kind text not null check (relation_kind in ('title', 'payment_slip', 'continuation', 'support')),
  evidence_kind text,
  evidence_unique boolean not null default false,
  state text not null default 'needs_review' check (state in ('proposed', 'confirmed', 'needs_review', 'rejected')),
  confirmed_by uuid references auth.users(id),
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (document_page_id, obligation_id),
  foreign key (document_page_id, organization_id) references public.document_pages(id, organization_id) on delete cascade,
  foreign key (obligation_id, organization_id) references public.obligations(id, organization_id) on delete cascade
);

create table public.ocr_jobs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  document_id uuid not null,
  provider text not null,
  model text not null,
  status public.ocr_job_status not null default 'queued',
  requested_pages text,
  provider_operation_id text,
  attempts integer not null default 0 check (attempts >= 0),
  error_code text,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (document_id, organization_id) references public.documents(id, organization_id) on delete cascade
);

create table public.audit_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  actor_id uuid references auth.users(id),
  entity_type text not null,
  entity_id uuid not null,
  action text not null,
  changed_fields text[] not null default '{}',
  created_at timestamptz not null default now()
);

create index audit_events_org_created_idx on public.audit_events (organization_id, created_at desc);

alter table public.organizations enable row level security;
alter table public.organization_members enable row level security;
alter table public.organization_settings enable row level security;
alter table public.suppliers enable row level security;
alter table public.documents enable row level security;
alter table public.document_pages enable row level security;
alter table public.document_extractions enable row level security;
alter table public.obligations enable row level security;
alter table public.installments enable row level security;
alter table public.document_links enable row level security;
alter table public.ocr_jobs enable row level security;
alter table public.audit_events enable row level security;

create policy "members read their organizations" on public.organizations
  for select to authenticated using (public.user_has_org_access(id));

create policy "members read membership" on public.organization_members
  for select to authenticated using (public.user_has_org_access(organization_id));

create policy "administrators manage membership" on public.organization_members
  for all to authenticated
  using (public.user_has_org_role(organization_id, array['administrator']::public.member_role[]))
  with check (public.user_has_org_role(organization_id, array['administrator']::public.member_role[]));

create policy "members read settings" on public.organization_settings
  for select to authenticated using (public.user_has_org_access(organization_id));
create policy "administrators update settings" on public.organization_settings
  for update to authenticated
  using (public.user_has_org_role(organization_id, array['administrator']::public.member_role[]))
  with check (public.user_has_org_role(organization_id, array['administrator']::public.member_role[]));

create policy "members read suppliers" on public.suppliers
  for select to authenticated using (public.user_has_org_access(organization_id));
create policy "operators manage suppliers" on public.suppliers
  for all to authenticated
  using (public.user_has_org_role(organization_id, array['administrator', 'operator']::public.member_role[]))
  with check (public.user_has_org_role(organization_id, array['administrator', 'operator']::public.member_role[]));

create policy "members read documents" on public.documents
  for select to authenticated using (public.user_has_org_access(organization_id));
create policy "operators manage documents" on public.documents
  for insert to authenticated
  with check (public.user_has_org_role(organization_id, array['administrator', 'operator']::public.member_role[])
    and uploaded_by = auth.uid());
create policy "operators update documents" on public.documents
  for update to authenticated
  using (public.user_has_org_role(organization_id, array['administrator', 'operator']::public.member_role[]))
  with check (public.user_has_org_role(organization_id, array['administrator', 'operator']::public.member_role[]));
create policy "administrators delete documents" on public.documents
  for delete to authenticated
  using (public.user_has_org_role(organization_id, array['administrator']::public.member_role[]));

create policy "members read document pages" on public.document_pages
  for select to authenticated using (public.user_has_org_access(organization_id));
create policy "operators manage document pages" on public.document_pages
  for all to authenticated
  using (public.user_has_org_role(organization_id, array['administrator', 'operator']::public.member_role[]))
  with check (public.user_has_org_role(organization_id, array['administrator', 'operator']::public.member_role[]));

create policy "members read extracted fields" on public.document_extractions
  for select to authenticated using (public.user_has_org_access(organization_id));
create policy "operators manage extracted fields" on public.document_extractions
  for all to authenticated
  using (public.user_has_org_role(organization_id, array['administrator', 'operator']::public.member_role[]))
  with check (public.user_has_org_role(organization_id, array['administrator', 'operator']::public.member_role[]));

create policy "members read obligations" on public.obligations
  for select to authenticated using (public.user_has_org_access(organization_id));
create policy "operators create obligations" on public.obligations
  for insert to authenticated
  with check (public.user_has_org_role(organization_id, array['administrator', 'operator']::public.member_role[])
    and created_by = auth.uid());
create policy "operators update obligations" on public.obligations
  for update to authenticated
  using (public.user_has_org_role(organization_id, array['administrator', 'operator']::public.member_role[]))
  with check (public.user_has_org_role(organization_id, array['administrator', 'operator']::public.member_role[]));
create policy "administrators delete obligations" on public.obligations
  for delete to authenticated
  using (public.user_has_org_role(organization_id, array['administrator']::public.member_role[]));

create policy "members read installments" on public.installments
  for select to authenticated using (public.user_has_org_access(organization_id));
create policy "operators manage installments" on public.installments
  for all to authenticated
  using (public.user_has_org_role(organization_id, array['administrator', 'operator']::public.member_role[]))
  with check (public.user_has_org_role(organization_id, array['administrator', 'operator']::public.member_role[]));

create policy "members read document links" on public.document_links
  for select to authenticated using (public.user_has_org_access(organization_id));
create policy "operators manage document links" on public.document_links
  for all to authenticated
  using (public.user_has_org_role(organization_id, array['administrator', 'operator']::public.member_role[]))
  with check (public.user_has_org_role(organization_id, array['administrator', 'operator']::public.member_role[]));

create policy "operators read OCR jobs" on public.ocr_jobs
  for select to authenticated
  using (public.user_has_org_role(organization_id, array['administrator', 'operator']::public.member_role[]));
create policy "operators create OCR jobs" on public.ocr_jobs
  for insert to authenticated
  with check (public.user_has_org_role(organization_id, array['administrator', 'operator']::public.member_role[])
    and created_by = auth.uid());
create policy "operators update OCR jobs" on public.ocr_jobs
  for update to authenticated
  using (public.user_has_org_role(organization_id, array['administrator', 'operator']::public.member_role[]))
  with check (public.user_has_org_role(organization_id, array['administrator', 'operator']::public.member_role[]));

create policy "administrators read audit events" on public.audit_events
  for select to authenticated
  using (public.user_has_org_role(organization_id, array['administrator']::public.member_role[]));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('financial-documents', 'financial-documents', false, 52428800, array['application/pdf', 'application/xml', 'text/xml', 'image/jpeg', 'image/png', 'image/tiff'])
on conflict (id) do nothing;

create or replace function public.storage_path_organization_id(object_name text)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select case
    when split_part(object_name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then split_part(object_name, '/', 1)::uuid
    else null
  end;
$$;

revoke all on function public.storage_path_organization_id(text) from public;
grant execute on function public.storage_path_organization_id(text) to authenticated;

create policy "members read private financial documents" on storage.objects
  for select to authenticated
  using (bucket_id = 'financial-documents' and public.user_has_org_access(public.storage_path_organization_id(name)));
create policy "operators upload private financial documents" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'financial-documents'
    and public.user_has_org_role(public.storage_path_organization_id(name), array['administrator', 'operator']::public.member_role[])
  );
create policy "operators update private financial documents" on storage.objects
  for update to authenticated
  using (
    bucket_id = 'financial-documents'
    and public.user_has_org_role(public.storage_path_organization_id(name), array['administrator', 'operator']::public.member_role[])
  )
  with check (
    bucket_id = 'financial-documents'
    and public.user_has_org_role(public.storage_path_organization_id(name), array['administrator', 'operator']::public.member_role[])
  );
create policy "administrators delete private financial documents" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'financial-documents'
    and public.user_has_org_role(public.storage_path_organization_id(name), array['administrator']::public.member_role[])
  );

grant usage on schema public to authenticated;
grant select on public.organizations to authenticated;
grant select, insert, update, delete on public.organization_members to authenticated;
grant select, update on public.organization_settings to authenticated;
grant select, insert, update, delete on public.suppliers to authenticated;
grant select, insert, update, delete on public.documents to authenticated;
grant select, insert, update, delete on public.document_pages to authenticated;
grant select, insert, update, delete on public.document_extractions to authenticated;
grant select, insert, update, delete on public.obligations to authenticated;
grant select, insert, update, delete on public.installments to authenticated;
grant select, insert, update, delete on public.document_links to authenticated;
grant select, insert, update on public.ocr_jobs to authenticated;
grant select on public.audit_events to authenticated;

