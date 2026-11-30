-- Keep supplier reference documents in the private archive without treating them as payables.
create or replace function public.mark_document_candidate_as_support(
  p_organization_id uuid,
  p_document_id uuid,
  p_candidate_index integer
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_document public.documents%rowtype;
  v_candidates jsonb;
  v_candidate jsonb;
  v_page jsonb;
  v_page_number integer;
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

  select * into v_document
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
  if v_candidate is null or jsonb_typeof(v_candidate) <> 'object' then
    raise exception 'CANDIDATE_NOT_FOUND' using errcode = 'P0002';
  end if;
  if coalesce(v_candidate ->> 'status', 'review_required') in ('confirmed', 'rejected') then
    raise exception 'CANDIDATE_ALREADY_RESOLVED' using errcode = '22023';
  end if;
  if v_candidate ? 'source_pages' and jsonb_typeof(v_candidate -> 'source_pages') <> 'array' then
    raise exception 'CANDIDATE_PAGES_INVALID' using errcode = '22023';
  end if;

  v_candidate := v_candidate || jsonb_build_object(
    'status', 'rejected',
    'resolution_reason', 'supplier_information_only',
    'resolved_by', auth.uid(),
    'resolved_at', now()
  );
  v_candidates := jsonb_set(v_candidates, array[p_candidate_index::text], v_candidate, false);

  for v_page in
    select value from jsonb_array_elements(coalesce(v_candidate -> 'source_pages', '[]'::jsonb))
  loop
    if jsonb_typeof(v_page) <> 'object'
      or coalesce(v_page ->> 'page_number', '') !~ '^[1-9][0-9]{0,2}$' then
      continue;
    end if;
    v_page_number := (v_page ->> 'page_number')::integer;
    if v_page_number > 500 then
      continue;
    end if;
    update public.document_pages
       set page_role = 'support', classification_state = 'rejected'
     where organization_id = p_organization_id
       and document_id = p_document_id
       and page_number = v_page_number;
  end loop;

  update public.documents
     set extraction_data = jsonb_set(coalesce(v_document.extraction_data, '{}'::jsonb), '{candidates}', v_candidates, true),
         status = case
           when exists (
             select 1 from jsonb_array_elements(v_candidates) as candidate(value)
              where coalesce(candidate.value ->> 'status', 'review_required') not in ('confirmed', 'rejected')
           ) then 'review_required'::public.document_status
           else 'confirmed'::public.document_status
         end
   where id = p_document_id and organization_id = p_organization_id;

  insert into public.audit_events (organization_id, actor_id, entity_type, entity_id, action, changed_fields)
  values (
    p_organization_id, auth.uid(), 'document', p_document_id,
    'candidate_marked_as_support', array['extraction_data.candidates[' || p_candidate_index::text || '].status']
  );
end;
$function$;

revoke all on function public.mark_document_candidate_as_support(uuid, uuid, integer) from public, anon;
grant execute on function public.mark_document_candidate_as_support(uuid, uuid, integer) to authenticated;
