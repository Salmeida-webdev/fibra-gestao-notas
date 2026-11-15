import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'

const organizationA = '00000000-0000-4000-8000-000000000001'
const organizationB = '00000000-0000-4000-8000-000000000002'
const userA = '10000000-0000-4000-8000-000000000001'
const userB = '10000000-0000-4000-8000-000000000002'
const supplierA = '20000000-0000-4000-8000-000000000001'
const supplierB = '20000000-0000-4000-8000-000000000002'
const obligationA = '30000000-0000-4000-8000-000000000001'
const obligationB = '30000000-0000-4000-8000-000000000002'

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function expectRejected(action, message) {
  try {
    await action()
  } catch {
    return
  }
  throw new Error(message)
}

const database = new PGlite()
try {
  await database.exec(`
    create role authenticated;
    create role anon;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create schema storage;
    create table storage.buckets (
      id text primary key,
      name text not null,
      public boolean not null default false,
      file_size_limit bigint,
      allowed_mime_types text[]
    );
    create table storage.objects (
      id uuid primary key default gen_random_uuid(),
      bucket_id text not null,
      name text not null
    );
    alter table storage.objects enable row level security;
    grant usage on schema storage to authenticated;
    grant select, insert, update, delete on storage.objects to authenticated;
  `)

  const migration = await readFile(new URL('../supabase/migrations/202611150001_initial_schema.sql', import.meta.url), 'utf8')
  await database.exec(migration)

  await database.exec(`
    insert into auth.users (id) values ('${userA}'), ('${userB}');
    insert into public.organizations (id, name) values ('${organizationA}', 'Org de Teste A'), ('${organizationB}', 'Org de Teste B');
    insert into public.organization_members (organization_id, user_id, role)
      values ('${organizationA}', '${userA}', 'administrator'), ('${organizationB}', '${userB}', 'administrator');
    insert into public.suppliers (id, organization_id, display_name)
      values ('${supplierA}', '${organizationA}', 'Fornecedor Sintético A'), ('${supplierB}', '${organizationB}', 'Fornecedor Sintético B');
    insert into public.obligations (id, organization_id, supplier_id, supplier_name, document_kind, total_cents, created_by)
      values
        ('${obligationA}', '${organizationA}', '${supplierA}', 'Fornecedor Sintético A', 'invoice', 10000, '${userA}'),
        ('${obligationB}', '${organizationB}', '${supplierB}', 'Fornecedor Sintético B', 'invoice', 10000, '${userB}');
  `)

  await database.exec(`set role authenticated; set request.jwt.claim.sub = '${userA}';`)
  const visibleSuppliers = await database.query('select id from public.suppliers')
  assert(visibleSuppliers.rows.length === 1 && visibleSuppliers.rows[0].id === supplierA, 'RLS must return only the signed-in organization rows')

  await expectRejected(
    () => database.exec(`insert into public.suppliers (organization_id, display_name) values ('${organizationB}', 'Fornecedor Sintético C')`),
    'RLS must reject a write into another organization',
  )
  await expectRejected(
    () => database.exec(`insert into storage.objects (bucket_id, name) values ('financial-documents', '${organizationB}/doc.pdf')`),
    'Storage RLS must reject another organization path',
  )

  await database.exec(`insert into storage.objects (bucket_id, name) values ('financial-documents', '${organizationA}/doc.pdf')`)
  await database.exec('reset role; reset request.jwt.claim.sub;')
  await expectRejected(
    () => database.exec(`insert into public.installments (organization_id, obligation_id, amount_cents) values ('${organizationA}', '${obligationB}', 10000)`),
    'Composite foreign keys must reject cross-organization relationships',
  )

  const tableCount = await database.query(`select count(*)::int as count from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`)
  console.log(`DATABASE_MIGRATION_OK; public_tables=${tableCount.rows[0].count}; rls_isolation=passed; storage_isolation=passed; cross_org_fk=passed`)
} catch (error) {
  console.error(`DATABASE_MIGRATION_FAILED; ${String(error).split('\n')[0]}`)
  process.exitCode = 1
} finally {
  await database.close()
}
