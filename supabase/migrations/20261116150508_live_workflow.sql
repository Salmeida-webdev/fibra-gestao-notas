-- Persist structured extraction candidates and confirm a reviewed obligation atomically.
begin;

alter table public.documents
  add column if not exists extraction_data jsonb
  check (extraction_data is null or jsonb_typeof(extraction_data) = 'object');

create or replace function public.confirm_document_candidate(
  p_organization_id uuid,
  p_document_id uuid,
  p_candidate_index integer,
  p_supplier_name text,
  p_document_kind text,
  p_document_number text,
  p_order_number text,
  p_issue_date date,
  p_installments jsonb
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_document public.documents%rowtype;
  v_candidates jsonb;
  v_candidate jsonb;
  v_installment jsonb;
  v_source_page jsonb;
  v_page_id uuid;
  v_page_number integer;
  v_supplier_id uuid;
  v_obligation_id uuid;
  v_total numeric := 0;
  v_due_text text;
  v_amount_text text;
  v_count integer;
  v_index integer := 0;
  v_label text;
  v_link_kind text;
  v_has_payable_page boolean;
begin
  if auth.uid() is null then
    raise exception 'AUTHENTICATION_REQUIRED' using errcode = '42501';
  end if;
  if p_organization_id is null or p_document_id is null or p_candidate_index is null or p_candidate_index < 0 then
    raise exception 'INVALID_DOCUMENT_REFERENCE' using errcode = '22023';
  end if;
  if not private.user_has_org_role(
    p_organization_id,
    array['administrator', 'operator']::public.member_role[]
  ) then
    raise exception 'ORGANIZATION_PERMISSION_REQUIRED' using errcode = '42501';
  end if;
  if p_supplier_name is null or length(trim(p_supplier_name)) not between 1 and 240 then
    raise exception 'SUPPLIER_REQUIRED' using errcode = '22023';
  end if;
  if p_document_kind is null or p_document_kind not in ('nfe', 'nfse', 'cte', 'invoice', 'payment_slip', 'unknown') then
    raise exception 'INVALID_DOCUMENT_KIND' using errcode = '22023';
  end if;
  if p_installments is null or jsonb_typeof(p_installments) <> 'array' then
    raise exception 'INSTALLMENTS_REQUIRED' using errcode = '22023';
  end if;
  v_count := jsonb_array_length(p_installments);
  if v_count < 1 or v_count > 48 then
    raise exception 'INVALID_INSTALLMENT_COUNT' using errcode = '22023';
  end if;

  for v_installment in select value from jsonb_array_elements(p_installments)
  loop
    v_due_text := nullif(trim(v_installment ->> 'due_date'), '');
    v_amount_text := nullif(trim(v_installment ->> 'amount_cents'), '');
    if v_due_text is null or v_due_text !~ '^\d{4}-\d{2}-\d{2}$' then
      raise exception 'INVALID_INSTALLMENT_DATE' using errcode = '22007';
    end if;
    begin
      if to_char(v_due_text::date, 'YYYY-MM-DD') <> v_due_text then
        raise exception 'INVALID_INSTALLMENT_DATE';
      end if;
    exception when others then
      raise exception 'INVALID_INSTALLMENT_DATE' using errcode = '22007';
    end;
    if v_amount_text is null or v_amount_text !~ '^\d+$' then
      raise exception 'INVALID_INSTALLMENT_AMOUNT' using errcode = '22023';
    end if;
    if v_amount_text::numeric <= 0 or v_amount_text::numeric > 9223372036854775807 then
      raise exception 'INVALID_INSTALLMENT_AMOUNT' using errcode = '22023';
    end if;
    v_total := v_total + v_amount_text::numeric;
  end loop;

  if v_total > 9223372036854775807 then
    raise exception 'TOTAL_OUT_OF_RANGE' using errcode = '22003';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(p_installments) with ordinality as item(value, ordinal)
    group by lower(coalesce(nullif(trim(item.value ->> 'installment_number'), ''), item.ordinal::text))
    having count(*) > 1
  ) then
    raise exception 'DUPLICATE_INSTALLMENT_NUMBER' using errcode = '22023';
  end if;

  select *
    into v_document
    from public.documents as document
   where document.id = p_document_id
     and document.organization_id = p_organization_id
   for update;
  if not found then
    raise exception 'DOCUMENT_NOT_FOUND' using errcode = 'P0002';
  end if;

  v_candidates := coalesce(v_document.extraction_data -> 'candidates', '[]'::jsonb);
  if jsonb_typeof(v_candidates) <> 'array' then
    raise exception 'CANDIDATE_LIST_INVALID' using errcode = '22023';
  end if;
  v_candidate := v_candidates -> p_candidate_index;
  if v_candidate is null then
    raise exception 'CANDIDATE_NOT_FOUND' using errcode = 'P0002';
  end if;
  if jsonb_typeof(v_candidate) <> 'object' then
    raise exception 'CANDIDATE_INVALID' using errcode = '22023';
  end if;
  if coalesce(v_candidate ->> 'status', 'review_required') in ('confirmed', 'rejected') then
    raise exception 'CANDIDATE_ALREADY_RESOLVED' using errcode = '22023';
  end if;
  if v_candidate ? 'source_pages' and jsonb_typeof(v_candidate -> 'source_pages') <> 'array' then
    raise exception 'CANDIDATE_PAGES_INVALID' using errcode = '22023';
  end if;

  v_has_payable_page := exists (
    select 1
    from jsonb_array_elements(coalesce(v_candidate -> 'source_pages', '[]'::jsonb)) as source(value)
    where source.value ->> 'role' in ('financial_title', 'payment_slip', 'unknown', 'continuation')
  );
  if jsonb_array_length(coalesce(v_candidate -> 'source_pages', '[]'::jsonb)) > 0 and not v_has_payable_page then
    raise exception 'SUPPORT_ONLY_CANDIDATE_CANNOT_BE_CONFIRMED' using errcode = '22023';
  end if;

  insert into public.suppliers (organization_id, display_name)
  values (p_organization_id, trim(p_supplier_name))
  on conflict (organization_id, display_name)
  do update set updated_at = now()
  returning id into v_supplier_id;

  insert into public.obligations (
    organization_id, supplier_id, supplier_name, document_kind, document_number,
    order_number, issue_date, total_cents, status, confirmed_by, confirmed_at, created_by
  ) values (
    p_organization_id, v_supplier_id, trim(p_supplier_name), p_document_kind,
    nullif(trim(p_document_number), ''), nullif(trim(p_order_number), ''),
    p_issue_date, v_total::bigint, 'confirmed', auth.uid(), now(), auth.uid()
  )
  returning id into v_obligation_id;

  for v_installment in select value from jsonb_array_elements(p_installments)
  loop
    v_index := v_index + 1;
    v_label := nullif(trim(v_installment ->> 'installment_number'), '');
    if v_label is null then
      v_label := lpad(v_index::text, 2, '0') || '/' || lpad(v_count::text, 2, '0');
    end if;
    insert into public.installments (
      organization_id, obligation_id, installment_number, amount_cents, due_date,
      status, updated_by
    ) values (
      p_organization_id, v_obligation_id, v_label,
      (v_installment ->> 'amount_cents')::bigint,
      (v_installment ->> 'due_date')::date, 'open', auth.uid()
    );
  end loop;

  for v_source_page in
    select value from jsonb_array_elements(coalesce(v_candidate -> 'source_pages', '[]'::jsonb))
  loop
    if jsonb_typeof(v_source_page) <> 'object'
      or coalesce(v_source_page ->> 'page_number', '') !~ '^[1-9][0-9]{0,2}$' then
      continue;
    end if;
    v_page_number := (v_source_page ->> 'page_number')::integer;
    if v_page_number > 500 then
      continue;
    end if;
    select page.id
      into v_page_id
      from public.document_pages as page
     where page.organization_id = p_organization_id
       and page.document_id = p_document_id
       and page.page_number = v_page_number;
    if v_page_id is null then
      continue;
    end if;
    v_link_kind := case v_source_page ->> 'role'
      when 'financial_title' then 'title'
      when 'payment_slip' then 'payment_slip'
      when 'continuation' then 'continuation'
      when 'support' then 'support'
      else 'title'
    end;
    insert into public.document_links (
      organization_id, document_page_id, obligation_id, relation_kind, evidence_kind,
      evidence_unique, state, confirmed_by, confirmed_at
    ) values (
      p_organization_id, v_page_id, v_obligation_id, v_link_kind,
      nullif(v_source_page ->> 'evidence_kind', ''),
      (v_source_page -> 'evidence_unique') = 'true'::jsonb,
      'confirmed', auth.uid(), now()
    )
    on conflict (document_page_id, obligation_id)
    do update set relation_kind = excluded.relation_kind,
      evidence_kind = excluded.evidence_kind,
      evidence_unique = excluded.evidence_unique,
      state = 'confirmed',
      confirmed_by = auth.uid(),
      confirmed_at = now();

    update public.document_pages
       set classification_state = 'confirmed'
     where id = v_page_id
       and organization_id = p_organization_id;
    update public.document_extractions
       set confirmed_by = auth.uid(), confirmed_at = now()
     where document_page_id = v_page_id
       and organization_id = p_organization_id;
  end loop;

  v_candidate := v_candidate || jsonb_build_object(
    'status', 'confirmed',
    'confirmed_obligation_id', v_obligation_id,
    'confirmed_by', auth.uid(),
    'confirmed_at', now(),
    'supplier', trim(p_supplier_name),
    'document_kind', p_document_kind,
    'document_number', nullif(trim(p_document_number), ''),
    'order_number', nullif(trim(p_order_number), ''),
    'issue_date', p_issue_date,
    'total_cents', v_total::bigint,
    'installments', p_installments
  );
  v_candidates := jsonb_set(v_candidates, array[p_candidate_index::text], v_candidate, false);

  update public.documents
     set extraction_data = jsonb_set(coalesce(v_document.extraction_data, '{}'::jsonb), '{candidates}', v_candidates, true),
         status = case
           when exists (
             select 1
               from jsonb_array_elements(v_candidates) as candidate(value)
              where coalesce(candidate.value ->> 'status', 'review_required') not in ('confirmed', 'rejected')
           ) then 'review_required'::public.document_status
           else 'confirmed'::public.document_status
         end
   where id = p_document_id
     and organization_id = p_organization_id;

  return v_obligation_id;
end;
$function$;

revoke all on function public.confirm_document_candidate(uuid, uuid, integer, text, text, text, text, date, jsonb) from public, anon;
grant execute on function public.confirm_document_candidate(uuid, uuid, integer, text, text, text, text, date, jsonb) to authenticated;

create or replace function public.save_due_soon_days(
  p_organization_id uuid,
  p_due_soon_days integer
)
returns void
language plpgsql
security invoker
set search_path = ''
as $function$
begin
  if auth.uid() is null then
    raise exception 'AUTHENTICATION_REQUIRED' using errcode = '42501';
  end if;
  if p_due_soon_days < 0 or p_due_soon_days > 90 then
    raise exception 'INVALID_DUE_SOON_DAYS' using errcode = '22023';
  end if;
  if not private.user_has_org_role(
    p_organization_id,
    array['administrator']::public.member_role[]
  ) then
    raise exception 'ADMINISTRATOR_PERMISSION_REQUIRED' using errcode = '42501';
  end if;
  insert into public.organization_settings (organization_id, due_soon_days, updated_at, updated_by)
  values (p_organization_id, p_due_soon_days, now(), auth.uid())
  on conflict (organization_id)
  do update set due_soon_days = excluded.due_soon_days,
    updated_at = excluded.updated_at,
    updated_by = excluded.updated_by;
end;
$function$;

revoke all on function public.save_due_soon_days(uuid, integer) from public, anon;
grant execute on function public.save_due_soon_days(uuid, integer) to authenticated;

drop policy if exists "administrators insert settings" on public.organization_settings;
create policy "administrators insert settings" on public.organization_settings
  for insert to authenticated
  with check (private.user_has_org_role(organization_id, array['administrator']::public.member_role[]));

create or replace function private.audit_installment_payment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if old.status is distinct from new.status and new.status = 'paid' then
    if auth.uid() is null or new.updated_by is distinct from auth.uid() then
      raise exception 'PAYMENT_ACTOR_REQUIRED' using errcode = '42501';
    end if;
    insert into public.audit_events (
      organization_id, actor_id, entity_type, entity_id, action, changed_fields
    ) values (
      new.organization_id, auth.uid(), 'installment', new.id, 'payment_marked',
      array['status', 'paid_at']
    );
  end if;
  return new;
end;
$function$;

revoke all on function private.audit_installment_payment() from public, anon, authenticated, service_role;

create or replace function private.audit_obligation_confirmation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if auth.uid() is null or new.confirmed_by is distinct from auth.uid() then
    raise exception 'CONFIRMATION_ACTOR_REQUIRED' using errcode = '42501';
  end if;
  insert into public.audit_events (
    organization_id, actor_id, entity_type, entity_id, action, changed_fields
  ) values (
    new.organization_id, auth.uid(), 'obligation', new.id, 'confirmed',
    array['supplier_name', 'document_kind', 'document_number', 'order_number', 'issue_date', 'installments']
  );
  return new;
end;
$function$;

revoke all on function private.audit_obligation_confirmation() from public, anon, authenticated, service_role;
drop trigger if exists audit_installment_payment on public.installments;
create trigger audit_installment_payment
after update of status on public.installments
for each row
execute function private.audit_installment_payment();

drop trigger if exists audit_obligation_confirmation on public.obligations;
create trigger audit_obligation_confirmation
after insert on public.obligations
for each row
when (new.status = 'confirmed' and new.confirmed_by is not null)
execute function private.audit_obligation_confirmation();

commit;
