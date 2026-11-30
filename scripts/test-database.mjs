import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'

const organizationA = '00000000-0000-4000-8000-000000000001'
const organizationB = '00000000-0000-4000-8000-000000000002'
const userA = '10000000-0000-4000-8000-000000000001'
const userB = '10000000-0000-4000-8000-000000000002'
const obligationB = '30000000-0000-4000-8000-000000000002'
const documentA = '40000000-0000-4000-8000-000000000001'
const documentSupport = '40000000-0000-4000-8000-000000000002'
const documentExclude = '40000000-0000-4000-8000-000000000003'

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
    create role service_role;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated;
    grant execute on function auth.uid() to authenticated;
    grant usage on schema public to authenticated;
    grant select, insert, update, delete on all tables in schema public to authenticated;
    grant usage, select on all sequences in schema public to authenticated;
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

  for (const file of [
    '20261116122740_initial_schema.sql',
    '20261116124132_private_rls_helpers.sql',
    '20261116150508_live_workflow.sql',
    '20261130173040_mark_support_candidates.sql',
    '20261130181729_exclude_document_candidate.sql',
  ]) {
    const migration = await readFile(new URL('../supabase/migrations/' + file, import.meta.url), 'utf8')
    await database.exec(migration)
  }

  await database.exec(`
    grant usage on schema public to authenticated;
    grant select, insert, update, delete on all tables in schema public to authenticated;
    grant usage, select on all sequences in schema public to authenticated;
  `)

  await database.exec(`
    insert into auth.users (id) values ('${userA}'), ('${userB}');
    insert into public.organizations (id, name) values ('${organizationA}', 'Organização Sintética A'), ('${organizationB}', 'Organização Sintética B');
    insert into public.organization_members (organization_id, user_id, role)
      values ('${organizationA}', '${userA}', 'administrator'), ('${organizationB}', '${userB}', 'administrator');
    insert into public.obligations (id, organization_id, supplier_name, document_kind, total_cents, created_by)
      values ('${obligationB}', '${organizationB}', 'Fornecedor Sintético B', 'invoice', 10000, '${userB}');
    insert into public.documents (
      id, organization_id, uploaded_by, original_name, storage_path, sha256, mime_type,
      size_bytes, status, extraction_data
    ) values
      ('${documentA}', '${organizationA}', '${userA}', 'documento-sintetico.pdf', '${organizationA}/${documentA}/documento-sintetico.pdf',
       repeat('a', 64), 'application/pdf', 100, 'review_required',
       '{"schema_version":1,"source":"ocr","candidates":[{"document_kind":"invoice","supplier":"Fornecedor Sintético A","document_number":"DOC-SINT-1","order_number":null,"issue_date":"2026-11-01","total_cents":10000,"warnings":[],"source_pages":[{"page_number":1,"role":"financial_title","relation_kind":"title","evidence_kind":null,"evidence_unique":false}],"installments":[{"installment_number":"01","due_date":"2026-12-01","amount_cents":10000}],"status":"review_required"}]}'::jsonb),
      ('${documentSupport}', '${organizationA}', '${userA}', 'apoio-sintetico.pdf', '${organizationA}/${documentSupport}/apoio-sintetico.pdf',
       repeat('b', 64), 'application/pdf', 100, 'review_required',
       '{"schema_version":1,"source":"ocr","candidates":[{"document_kind":"invoice","supplier":"Fornecedor Sintético A","document_number":null,"order_number":null,"issue_date":null,"total_cents":10000,"warnings":[],"source_pages":[{"page_number":1,"role":"support","relation_kind":"support","evidence_kind":null,"evidence_unique":false}],"installments":[{"installment_number":"01","due_date":"2026-12-01","amount_cents":10000}],"status":"review_required"}]}'::jsonb),
      ('${documentExclude}', '${organizationA}', '${userA}', 'nao-contabilizar-sintetico.pdf', '${organizationA}/${documentExclude}/nao-contabilizar-sintetico.pdf',
       repeat('c', 64), 'application/pdf', 100, 'review_required',
       '{"schema_version":1,"source":"ocr","candidates":[{"document_kind":"invoice","supplier":"Fornecedor Sintético A","document_number":null,"order_number":null,"issue_date":null,"total_cents":10000,"warnings":[],"source_pages":[{"page_number":1,"role":"financial_title","relation_kind":"title","evidence_kind":null,"evidence_unique":false}],"installments":[{"installment_number":"01","due_date":"2026-12-01","amount_cents":10000}],"status":"review_required"}]}'::jsonb);
    insert into public.document_pages (
      organization_id, document_id, page_number, page_role, document_kind, classification_state
    ) values
      ('${organizationA}', '${documentA}', 1, 'financial_title', 'invoice', 'proposed'),
      ('${organizationA}', '${documentSupport}', 1, 'support', 'invoice', 'proposed'),
      ('${organizationA}', '${documentExclude}', 1, 'financial_title', 'invoice', 'proposed');
  `)

  await database.exec(`set role authenticated; set request.jwt.claim.sub = '${userA}';`)
  const visibleOrganizations = await database.query('select id from public.organizations')
  assert(visibleOrganizations.rows.length === 1 && visibleOrganizations.rows[0].id === organizationA, 'RLS must restrict organizations to the signed-in membership')

  await expectRejected(
    () => database.exec(`insert into public.suppliers (organization_id, display_name) values ('${organizationB}', 'Fornecedor Sintético C')`),
    'RLS must reject a write into another organization',
  )
  await expectRejected(
    () => database.exec(`insert into storage.objects (bucket_id, name) values ('financial-documents', '${organizationB}/documento.pdf')`),
    'Storage RLS must reject another organization path',
  )
  await database.exec(`insert into storage.objects (bucket_id, name) values ('financial-documents', '${organizationA}/documento.pdf')`)

  const confirmation = await database.query(`
    select public.confirm_document_candidate(
      '${organizationA}', '${documentA}', 0, 'Fornecedor Sintético A', 'invoice',
      'DOC-SINT-1', null, '2026-11-01', '[{"installment_number":"01","due_date":"2026-12-01","amount_cents":10000}]'::jsonb
    ) as id
  `)
  const confirmedId = confirmation.rows[0].id
  const saved = await database.query(`
    select obligation.status as status, obligation.total_cents::int as total_cents,
           count(installment.id)::int as installment_count,
           count(link.id)::int as linked_page_count
      from public.obligations as obligation
      join public.installments as installment on installment.obligation_id = obligation.id
      left join public.document_links as link on link.obligation_id = obligation.id
     where obligation.id = '${confirmedId}'
     group by obligation.id
  `)
  assert(saved.rows[0].status === 'confirmed' && saved.rows[0].total_cents === 10000, 'Review confirmation must atomically save a confirmed obligation')
  assert(saved.rows[0].installment_count === 1 && saved.rows[0].linked_page_count === 1, 'Review confirmation must save installments and the source page')
  const updatedDocument = await database.query(`select status from public.documents where id = '${documentA}'`)
  assert(updatedDocument.rows[0].status === 'confirmed', 'Confirmed candidate must update the document state')
  const installment = await database.query(`select id from public.installments where obligation_id = '${confirmedId}'`)
  await database.query(`update public.installments set status = 'paid', paid_at = '2026-11-16', updated_by = '${userA}' where id = '${installment.rows[0].id}'`)
  const paymentAudit = await database.query(`select count(*)::int as count from public.audit_events where entity_type = 'installment' and action = 'payment_marked' and entity_id = '${installment.rows[0].id}'`)
  assert(paymentAudit.rows[0].count === 1, 'Marking an installment as paid must create one private audit record')

  await database.query(`select public.mark_document_candidate_as_support('${organizationA}', '${documentSupport}', 0)`)
  const markedSupport = await database.query(`
    select status, extraction_data #>> '{candidates,0,resolution_reason}' as reason
      from public.documents where id = '${documentSupport}'
  `)
  assert(markedSupport.rows[0].status === 'confirmed' && markedSupport.rows[0].reason === 'supplier_information_only', 'Marking supplier information must resolve the review while preserving its file record')
  const supportPage = await database.query(`select page_role, classification_state from public.document_pages where document_id = '${documentSupport}'`)
  assert(supportPage.rows[0].page_role === 'support' && supportPage.rows[0].classification_state === 'rejected', 'Marked supplier pages must stay classified as support')
  const supportAudit = await database.query(`select count(*)::int as count from public.audit_events where entity_id = '${documentSupport}' and action = 'candidate_marked_as_support'`)
  assert(supportAudit.rows[0].count === 1, 'Marking supplier information must create an audit record')
  await expectRejected(
    () => database.query(`select public.confirm_document_candidate(
      '${organizationA}', '${documentSupport}', 0, 'Fornecedor Sintético A', 'invoice',
      null, null, null, '[{"installment_number":"01","due_date":"2026-12-01","amount_cents":10000}]'::jsonb
    )`),
    'A support-only candidate must never become a payable obligation',
  )
  const obligationCount = await database.query(`select count(*)::int as count from public.obligations where organization_id = '${organizationA}'`)
  assert(obligationCount.rows[0].count === 1, 'Rejected support confirmation must not create an obligation')

  await database.query(`select public.exclude_document_candidate('${organizationA}', '${documentExclude}', 0)`)
  const excluded = await database.query(`
    select status, extraction_data #>> '{candidates,0,status}' as candidate_status,
           extraction_data #>> '{candidates,0,resolution_reason}' as reason
      from public.documents where id = '${documentExclude}'
  `)
  assert(excluded.rows[0].status === 'confirmed' && excluded.rows[0].candidate_status === 'rejected' && excluded.rows[0].reason === 'not_to_be_accounted', 'Excluding a candidate must remove it from accounting review and retain its source')
  const rejectedPage = await database.query(`select classification_state from public.document_pages where document_id = '${documentExclude}'`)
  assert(rejectedPage.rows[0].classification_state === 'rejected', 'Excluded source pages must leave the active review queue')
  const excludeAudit = await database.query(`select count(*)::int as count from public.audit_events where entity_id = '${documentExclude}' and action = 'candidate_excluded_from_accounting'`)
  assert(excludeAudit.rows[0].count === 1, 'Excluding a candidate must create an audit record')
  const obligationCountAfterExclude = await database.query(`select count(*)::int as count from public.obligations where organization_id = '${organizationA}'`)
  assert(obligationCountAfterExclude.rows[0].count === 1, 'Excluding a candidate must not create an obligation')

  await database.query(`select public.save_due_soon_days('${organizationA}', 15)`)
  const savedSettings = await database.query(`select due_soon_days from public.organization_settings where organization_id = '${organizationA}'`)
  assert(savedSettings.rows[0].due_soon_days === 15, 'Administrator must be able to save the alert window')
  await expectRejected(
    () => database.query(`select public.save_due_soon_days('${organizationA}', 91)`),
    'The alert window must reject values outside the allowed range',
  )

  await database.exec('reset role; reset request.jwt.claim.sub;')
  await expectRejected(
    () => database.exec(`insert into public.installments (organization_id, obligation_id, amount_cents) values ('${organizationA}', '${obligationB}', 10000)`),
    'Composite foreign keys must reject cross-organization relationships',
  )

  const tableCount = await database.query(`select count(*)::int as count from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`)
  console.log(`DATABASE_WORKFLOW_OK; public_tables=${tableCount.rows[0].count}; org_rls=passed; storage_rls=passed; review_confirmation=passed; payment_audit=passed; support_dismissal=passed; review_exclusion=passed; no_excluded_obligation=passed; settings=passed; cross_org_fk=passed`)
} catch (error) {
  console.error(`DATABASE_WORKFLOW_FAILED; ${String(error).split('\n')[0]}`)
  process.exitCode = 1
} finally {
  await database.close()
}

