begin;

create or replace function private.user_can_access_work(target_org uuid, target_work uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.user_has_org_access(target_org) and (
    private.user_has_org_role(target_org, array['administrator']::public.member_role[])
    or (target_work is not null and exists (
      select 1 from public.work_unit_members m
      where m.organization_id = target_org and m.work_unit_id = target_work and m.user_id = auth.uid()
    ))
  );
$$;

create or replace function private.user_can_write_work(target_org uuid, target_work uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.user_has_org_access(target_org) and (
    private.user_has_org_role(target_org, array['administrator']::public.member_role[])
    or (target_work is not null and exists (
      select 1 from public.work_unit_members m
      where m.organization_id = target_org and m.work_unit_id = target_work and m.user_id = auth.uid()
        and m.role in ('manager', 'finance', 'operator')
    ))
  );
$$;

create or replace function private.user_can_approve_work(target_org uuid, target_work uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.user_has_org_access(target_org) and (
    private.user_has_org_role(target_org, array['administrator']::public.member_role[])
    or (target_work is not null and exists (
      select 1 from public.work_unit_members m
      where m.organization_id = target_org and m.work_unit_id = target_work and m.user_id = auth.uid()
        and m.role = 'manager'
    ))
  );
$$;

create or replace function private.user_can_reconcile_work(target_org uuid, target_work uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.user_has_org_access(target_org) and (
    private.user_has_org_role(target_org, array['administrator']::public.member_role[])
    or (target_work is not null and exists (
      select 1 from public.work_unit_members m
      where m.organization_id = target_org and m.work_unit_id = target_work and m.user_id = auth.uid()
        and m.role = 'finance'
    ))
  );
$$;

commit;
