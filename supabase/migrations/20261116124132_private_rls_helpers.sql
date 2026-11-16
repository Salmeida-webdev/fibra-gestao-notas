-- Move security-definer RLS helpers out of the exposed public schema.
-- Supabase grants EXECUTE on newly created public functions to API roles by default.
-- This migration preserves existing RLS behavior while removing the RPC surface.

begin;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated;

create or replace function private.storage_path_organization_id(object_name text)
returns uuid
language sql
immutable
set search_path = ''
as $function$
  select case
    when split_part(object_name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then split_part(object_name, '/', 1)::uuid
    else null
  end;
$function$;

create or replace function private.user_has_org_access(target_org_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1
    from public.organization_members as member
    where member.organization_id = target_org_id
      and member.user_id = auth.uid()
  );
$function$;

create or replace function private.user_has_org_role(
  target_org_id uuid,
  allowed_roles public.member_role[]
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1
    from public.organization_members as member
    where member.organization_id = target_org_id
      and member.user_id = auth.uid()
      and member.role = any (allowed_roles)
  );
$function$;

revoke all on function private.storage_path_organization_id(text) from public, anon, authenticated, service_role;
revoke all on function private.user_has_org_access(uuid) from public, anon, authenticated, service_role;
revoke all on function private.user_has_org_role(uuid, public.member_role[]) from public, anon, authenticated, service_role;
grant execute on function private.storage_path_organization_id(text) to authenticated;
grant execute on function private.user_has_org_access(uuid) to authenticated;
grant execute on function private.user_has_org_role(uuid, public.member_role[]) to authenticated;

do $policy_migration$
declare
  p record;
  using_expression text;
  check_expression text;
begin
  for p in
    select schemaname, tablename, policyname, qual, with_check
    from pg_policies
    where schemaname in ('public', 'storage')
      and (
        coalesce(qual, '') like '%user_has_org_access(%'
        or coalesce(qual, '') like '%user_has_org_role(%'
        or coalesce(qual, '') like '%storage_path_organization_id(%'
        or coalesce(with_check, '') like '%user_has_org_access(%'
        or coalesce(with_check, '') like '%user_has_org_role(%'
        or coalesce(with_check, '') like '%storage_path_organization_id(%'
      )
  loop
    using_expression := case when p.qual is null then null else
      replace(
        replace(
          replace(p.qual, 'user_has_org_access(', 'private.user_has_org_access('),
          'user_has_org_role(', 'private.user_has_org_role('
        ),
        'storage_path_organization_id(', 'private.storage_path_organization_id('
      )
    end;
    check_expression := case when p.with_check is null then null else
      replace(
        replace(
          replace(p.with_check, 'user_has_org_access(', 'private.user_has_org_access('),
          'user_has_org_role(', 'private.user_has_org_role('
        ),
        'storage_path_organization_id(', 'private.storage_path_organization_id('
      )
    end;

    if using_expression is not null and check_expression is not null then
      execute format(
        'alter policy %I on %I.%I using (%s) with check (%s)',
        p.policyname, p.schemaname, p.tablename, using_expression, check_expression
      );
    elsif using_expression is not null then
      execute format(
        'alter policy %I on %I.%I using (%s)',
        p.policyname, p.schemaname, p.tablename, using_expression
      );
    elsif check_expression is not null then
      execute format(
        'alter policy %I on %I.%I with check (%s)',
        p.policyname, p.schemaname, p.tablename, check_expression
      );
    end if;
  end loop;
end;
$policy_migration$;

revoke all on function public.storage_path_organization_id(text) from public, anon, authenticated, service_role;
revoke all on function public.user_has_org_access(uuid) from public, anon, authenticated, service_role;
revoke all on function public.user_has_org_role(uuid, public.member_role[]) from public, anon, authenticated, service_role;

drop function public.storage_path_organization_id(text);
drop function public.user_has_org_access(uuid);
drop function public.user_has_org_role(uuid, public.member_role[]);

alter default privileges for role postgres in schema public
  revoke execute on functions from public, anon, authenticated, service_role;

commit;
