-- Exclude a review candidate from accounting while retaining its source file.
create or replace function private.audit_document_candidate_exclusion()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_old_candidates jsonb;
  v_new_candidates jsonb;
  v_old_candidate jsonb;
  v_new_candidate jsonb;
  v_candidate_index integer;
begin
  v_old_candidates := coalesce(old.extraction_data -> 'candidates', '[]'::jsonb);
  v_new_candidates := coalesce(new.extraction_data -> 'candidates', '[]'::jsonb);
  if jsonb_typeof(v_old_candidates) <> 'array' or jsonb_typeof(v_new_candidates) <> 'array' then
    return new;
  end if;

  if jsonb_array_length(v_new_candidates) = 0 then
    return new;
  end if;
  for v_candidate_index in 0..jsonb_array_length(v_new_candidates) - 1 loop
    v_old_candidate := v_old_candidates -> v_candidate_index;
    v_new_candidate := v_new_candidates -> v_candidate_index;
    if jsonb_typeof(v_new_candidate) = 'object'
      and coalesce(v_new_candidate ->> 'status', '') = 'rejected'
      and coalesce(v_new_candidate ->> 'resolution_reason', '') = 'not_to_be_accounted'
      and coalesce(v_old_candidate ->> 'status', 'review_required') not in ('confirmed', 'rejected') then
      if auth.uid() is null or not private.user_has_org_role(
        new.organization_id,
        array['administrator', 'operator']::public.member_role[]
      ) then
        raise exception 'ORGANIZATION_PERMISSION_REQUIRED' using errcode = '42501';
      end if;
      insert into public.audit_events (organization_id, actor_id, entity_type, entity_id, action, changed_fields)
      values (
        new.organization_id, auth.uid(), 'document', new.id,
        'candidate_excluded_from_accounting',
        array['extraction_data.candidates[' || v_candidate_index::text || '].status']
      );
    end if;
  end loop;
  return new;
end;
$function$;

revoke all on function private.audit_document_candidate_exclusion() from public, anon, authenticated, service_role;

create trigger audit_document_candidate_exclusion
  after update of extraction_data on public.documents
  for each row execute function private.audit_document_candidate_exclusion();

create or replace function public.exclude_document_candidate(
  p_organization_id uuid,
  p_document_id uuid,
  p_candidate_index integer
)
returns void
language plpgsql
security invoker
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
    'resolution_reason', 'not_to_be_accounted',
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
       set classification_state = 'rejected'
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

end;
$function$;

revoke all on function public.exclude_document_candidate(uuid, uuid, integer) from public, anon;
grant execute on function public.exclude_document_candidate(uuid, uuid, integer) to authenticated;
