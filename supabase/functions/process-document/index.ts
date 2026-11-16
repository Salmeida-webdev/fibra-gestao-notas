import { createClient } from 'npm:@supabase/supabase-js@2'

type Json = Record<string, unknown>
type RefKind = 'document_number' | 'order_reference' | 'service_period' | 'our_number' | 'payment_line'
type PageRole = 'financial_title' | 'payment_slip' | 'continuation' | 'support' | 'unknown'
type DocumentKind = 'nfe' | 'nfse' | 'cte' | 'invoice' | 'payment_slip' | 'unknown'

const ALLOWED_ORIGINS = new Set([
  'https://fibraengenharia.netlify.app',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
])
const MAX_FILE_BYTES = 50 * 1024 * 1024
const MAX_PAGES = 500
const LLAMA_API = 'https://api.cloud.llamaindex.ai'

const refSchema = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['document_number', 'order_reference', 'service_period', 'our_number', 'payment_line'] },
    value: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    explicitly_labelled: { type: 'boolean' },
    legible: { type: 'boolean' },
    unique_on_page: { type: 'boolean' },
  },
  required: ['kind', 'value', 'explicitly_labelled', 'legible', 'unique_on_page'],
}
const nullableRef = { anyOf: [refSchema, { type: 'null' }] }
const nullableString = { anyOf: [{ type: 'string' }, { type: 'null' }] }
const dataSchema = {
  type: 'object',
  properties: {
    pages: {
      type: 'array',
      description: 'One record per page; never turn support/measurement pages into payable titles.',
      items: {
        type: 'object',
        properties: {
          page_number: { type: 'integer', description: 'One-based original PDF page number.' },
          role: { type: 'string', enum: ['financial_title', 'payment_slip', 'continuation', 'support', 'unknown'] },
          document_kind: { type: 'string', enum: ['nfe', 'nfse', 'cte', 'invoice', 'payment_slip', 'unknown'] },
          supplier: nullableString,
          document_number: nullableString,
          order_number: nullableString,
          issue_date: nullableString,
          due_date: nullableString,
          total_amount: nullableString,
          installment_number: nullableString,
          installments: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                installment_number: nullableString,
                due_date: nullableString,
                amount: nullableString,
              },
              required: ['installment_number', 'due_date', 'amount'],
            },
          },
          document_number_evidence: nullableRef,
          linked_reference: nullableRef,
          order_reference: nullableRef,
          service_period: nullableRef,
          our_number: nullableRef,
          payment_line: nullableRef,
        },
        required: [
          'page_number', 'role', 'document_kind', 'supplier', 'document_number',
          'order_number', 'issue_date', 'due_date', 'total_amount', 'installment_number',
          'installments', 'document_number_evidence', 'linked_reference',
          'order_reference', 'service_period', 'our_number', 'payment_line',
        ],
      },
    },
  },
  required: ['pages'],
}

function corsHeaders(origin: string | null): Record<string, string> {
  const allowed = origin && (ALLOWED_ORIGINS.has(origin)
    || /^https:\/\/deploy-preview-\d+--fibraengenharia\.netlify\.app$/.test(origin))
  return {
    'Access-Control-Allow-Origin': allowed ? origin : 'https://fibraengenharia.netlify.app',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  }
}

function response(status: number, body: Json, origin: string | null): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(origin), 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}

function safeString(value: unknown, max = 500): string | null {
  if (typeof value !== 'string') return null
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  return cleaned ? cleaned.slice(0, max) : null
}

function enumValue<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && allowed.includes(value as T) ? value as T : fallback
}

function safeReference(value: unknown, fallbackKind: RefKind) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const ref = value as Json
  const text = safeString(ref.value, 300)
  if (!text) return null
  return {
    kind: enumValue(ref.kind, ['document_number', 'order_reference', 'service_period', 'our_number', 'payment_line'] as const, fallbackKind),
    value: text,
    explicitly_labelled: ref.explicitly_labelled === true,
    legible: ref.legible === true,
    unique_on_page: ref.unique_on_page === true,
  }
}

function safeDate(value: unknown): string | null {
  const text = safeString(value, 20)
  if (!text) return null
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  const br = text.match(/^(\d{2})\/(\d{2})\/(\d{4})$/)
  const parts = iso ? [Number(iso[1]), Number(iso[2]), Number(iso[3])] : br
    ? [Number(br[3]), Number(br[2]), Number(br[1])]
    : null
  if (!parts) return null
  const [year, month, day] = parts
  const date = new Date(0)
  date.setUTCHours(0, 0, 0, 0)
  date.setUTCFullYear(year, month - 1, day)
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  return String(year).padStart(4, '0') + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0')
}

function sanitizePages(extractResult: unknown) {
  let root: unknown = extractResult
  if (typeof root === 'string') {
    try { root = JSON.parse(root) } catch { return [] }
  }
  if (!root || typeof root !== 'object' || Array.isArray(root)) return []
  const value = root as Json
  const wrapped = value.data && typeof value.data === 'object' && !Array.isArray(value.data) ? value.data as Json : value
  const possiblePages = Array.isArray(wrapped.pages)
    ? wrapped.pages
    : Array.isArray((wrapped.result as Json | undefined)?.pages) ? ((wrapped.result as Json).pages as unknown[]) : []
  return possiblePages.slice(0, MAX_PAGES).flatMap((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return []
    const page = item as Json
    const pageNumber = Number(page.page_number)
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > MAX_PAGES) return []
    const installments = Array.isArray(page.installments) ? page.installments.slice(0, 48).map((raw) => {
      const installment = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Json : {}
      return {
        installment_number: safeString(installment.installment_number, 40),
        due_date: safeDate(installment.due_date),
        amount: safeString(installment.amount, 60),
      }
    }) : []
    const confidence = Number(page.confidence)
    return [{
      page_number: pageNumber,
      role: enumValue(page.role, ['financial_title', 'payment_slip', 'continuation', 'support', 'unknown'] as const, 'unknown'),
      document_kind: enumValue(page.document_kind, ['nfe', 'nfse', 'cte', 'invoice', 'payment_slip', 'unknown'] as const, 'unknown'),
      supplier: safeString(page.supplier),
      document_number: safeString(page.document_number, 200),
      order_number: safeString(page.order_number, 200),
      issue_date: safeDate(page.issue_date),
      due_date: safeDate(page.due_date),
      total_amount: safeString(page.total_amount, 60),
      installment_number: safeString(page.installment_number, 40),
      installments,
      confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : null,
      document_number_evidence: safeReference(page.document_number_evidence, 'document_number'),
      linked_reference: safeReference(page.linked_reference, 'document_number'),
      order_reference: safeReference(page.order_reference, 'order_reference'),
      service_period: safeReference(page.service_period, 'service_period'),
      our_number: safeReference(page.our_number, 'our_number'),
      payment_line: safeReference(page.payment_line, 'payment_line'),
    }]
  })
}

async function llamaRequest(path: string, apiKey: string, init: RequestInit) {
  return await fetch(LLAMA_API + path, {
    ...init,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json',
      ...init.headers,
    },
    signal: AbortSignal.timeout(45_000),
  })
}

async function startJob(input: {
  supabase: ReturnType<typeof createClient>
  organizationId: string
  userId: string
  document: Json
  apiKey: string
  projectId: string
  origin: string | null
}) {
  const documentId = String(input.document.id)
  if (String(input.document.status) === 'confirmed' || String(input.document.status) === 'review_required') {
    return response(200, { status: 'already_processed' }, input.origin)
  }
  const latest = await input.supabase.from('ocr_jobs')
    .select('id, status, provider_operation_id')
    .eq('organization_id', input.organizationId)
    .eq('document_id', documentId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (latest.error) return response(500, { error_code: 'OCR_JOB_LOOKUP_FAILED' }, input.origin)
  if (latest.data && ['queued', 'submitted', 'processing'].includes(latest.data.status)) {
    return response(200, { status: 'processing' }, input.origin)
  }
  if (latest.data?.status === 'succeeded' && latest.data.provider_operation_id) {
    return pollJob({
      supabase: input.supabase,
      organizationId: input.organizationId,
      documentId,
      job: latest.data,
      apiKey: input.apiKey,
      projectId: input.projectId,
      origin: input.origin,
    })
  }

  const jobInsert = await input.supabase.from('ocr_jobs').insert({
    organization_id: input.organizationId,
    document_id: documentId,
    provider: 'llamaparse',
    model: 'extract-v2.5-cost-effective',
    status: 'queued',
    created_by: input.userId,
    attempts: 0,
  }).select('id').single()
  if (jobInsert.error) return response(500, { error_code: 'OCR_JOB_CREATE_FAILED' }, input.origin)

  const storagePath = String(input.document.storage_path)
  const storedFile = await input.supabase.storage.from('financial-documents').download(storagePath)
  if (storedFile.error || !storedFile.data) {
    await input.supabase.from('ocr_jobs').update({ status: 'failed', error_code: 'SOURCE_DOWNLOAD_FAILED' }).eq('id', jobInsert.data.id)
    return response(502, { error_code: 'SOURCE_DOWNLOAD_FAILED' }, input.origin)
  }
  const blob = storedFile.data
  if (blob.size <= 0 || blob.size > MAX_FILE_BYTES) {
    await input.supabase.from('ocr_jobs').update({ status: 'failed', error_code: 'SOURCE_SIZE_NOT_ALLOWED' }).eq('id', jobInsert.data.id)
    return response(413, { error_code: 'SOURCE_SIZE_NOT_ALLOWED' }, input.origin)
  }
  const form = new FormData()
  form.append('purpose', 'extract')
  form.append('file', blob, safeString(input.document.original_name, 240) ?? 'financial-document.pdf')
  const upload = await llamaRequest('/api/v1/beta/files', input.apiKey, { method: 'POST', body: form })
  if (!upload.ok) {
    await input.supabase.from('ocr_jobs').update({ status: 'failed', error_code: `LLAMA_UPLOAD_HTTP_${upload.status}` }).eq('id', jobInsert.data.id)
    return response(502, { error_code: 'LLAMA_UPLOAD_FAILED' }, input.origin)
  }
  let fileResponse: Json
  try { fileResponse = await upload.json() as Json } catch {
    await input.supabase.from('ocr_jobs').update({ status: 'failed', error_code: 'LLAMA_UPLOAD_INVALID_RESPONSE' }).eq('id', jobInsert.data.id)
    return response(502, { error_code: 'LLAMA_UPLOAD_INVALID_RESPONSE' }, input.origin)
  }
  const fileId = safeString(fileResponse.id, 200)
  if (!fileId) {
    await input.supabase.from('ocr_jobs').update({ status: 'failed', error_code: 'LLAMA_FILE_ID_MISSING' }).eq('id', jobInsert.data.id)
    return response(502, { error_code: 'LLAMA_FILE_ID_MISSING' }, input.origin)
  }

  const created = await llamaRequest(`/api/v2/extract?project_id=${encodeURIComponent(input.projectId)}`, input.apiKey, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      file_input: fileId,
      configuration: {
        data_schema: dataSchema,
        extraction_target: 'per_doc',
        tier: 'cost_effective',
        version: '2.5',
        cite_sources: false,
        confidence_scores: false,
        system_prompt: 'Leia documentos financeiros brasileiros página por página. Extraia apenas dados visíveis e não invente campos. Classifique títulos financeiros, boletos, continuações e páginas de apoio. Não crie cobrança a partir de boletim/extrato de medição. Só indique vínculo entre páginas se uma referência explícita, legível e única estiver presente; não vincule por proximidade, fornecedor, valor ou vencimento. Mantenha valores como aparecem, datas em YYYY-MM-DD quando legíveis e liste todas as parcelas documentadas. Não calcule confiança subjetiva. Saída deve conter apenas os campos do esquema, sem texto OCR corrido.',
      },
    }),
  })
  if (!created.ok) {
    await input.supabase.from('ocr_jobs').update({ status: 'failed', error_code: `LLAMA_EXTRACT_HTTP_${created.status}` }).eq('id', jobInsert.data.id)
    return response(502, { error_code: 'LLAMA_EXTRACT_FAILED' }, input.origin)
  }
  let jobResponse: Json
  try { jobResponse = await created.json() as Json } catch {
    await input.supabase.from('ocr_jobs').update({ status: 'failed', error_code: 'LLAMA_EXTRACT_INVALID_RESPONSE' }).eq('id', jobInsert.data.id)
    return response(502, { error_code: 'LLAMA_EXTRACT_INVALID_RESPONSE' }, input.origin)
  }
  const operationId = safeString(jobResponse.id, 200)
  if (!operationId) {
    await input.supabase.from('ocr_jobs').update({ status: 'failed', error_code: 'LLAMA_JOB_ID_MISSING' }).eq('id', jobInsert.data.id)
    return response(502, { error_code: 'LLAMA_JOB_ID_MISSING' }, input.origin)
  }
  const updateJob = await input.supabase.from('ocr_jobs').update({
    status: 'submitted',
    provider_operation_id: operationId,
    attempts: 1,
  }).eq('id', jobInsert.data.id)
  if (updateJob.error) return response(500, { error_code: 'OCR_JOB_STATE_SAVE_FAILED' }, input.origin)
  await input.supabase.from('documents').update({ status: 'processing' })
    .eq('id', documentId)
    .eq('organization_id', input.organizationId)
  return response(200, { status: 'processing' }, input.origin)
}

async function pollJob(input: {
  supabase: ReturnType<typeof createClient>
  organizationId: string
  documentId: string
  job: Json
  apiKey: string
  projectId: string
  origin: string | null
}) {
  const jobId = safeString(input.job.provider_operation_id, 200)
  if (!jobId) return response(500, { error_code: 'OCR_JOB_ID_MISSING' }, input.origin)
  const result = await llamaRequest(
    `/api/v2/extract/${encodeURIComponent(jobId)}?project_id=${encodeURIComponent(input.projectId)}&expand=extract_metadata,usage`,
    input.apiKey,
    { method: 'GET' },
  )
  if (!result.ok) {
    await input.supabase.from('ocr_jobs').update({ status: 'failed', error_code: `LLAMA_POLL_HTTP_${result.status}` })
      .eq('id', input.job.id)
      .eq('organization_id', input.organizationId)
    return response(502, { error_code: 'LLAMA_POLL_FAILED' }, input.origin)
  }
  let payload: Json
  try { payload = await result.json() as Json } catch {
    return response(502, { error_code: 'LLAMA_POLL_INVALID_RESPONSE' }, input.origin)
  }
  const status = String(payload.status ?? '').toUpperCase()
  if (status === 'PENDING' || status === 'RUNNING') {
    await input.supabase.from('ocr_jobs').update({ status: 'processing' })
      .eq('id', input.job.id)
      .eq('organization_id', input.organizationId)
    return response(200, { status: 'processing' }, input.origin)
  }
  if (status !== 'COMPLETED') {
    await input.supabase.from('ocr_jobs').update({ status: 'failed', error_code: status === 'CANCELLED' ? 'LLAMA_CANCELLED' : 'LLAMA_JOB_FAILED' })
      .eq('id', input.job.id)
      .eq('organization_id', input.organizationId)
    return response(200, { status: 'failed' }, input.origin)
  }
  const pages = sanitizePages(payload.extract_result)
  await input.supabase.from('ocr_jobs').update({ status: 'succeeded', error_code: null })
    .eq('id', input.job.id)
    .eq('organization_id', input.organizationId)
  return response(200, { status: 'completed', pages }, input.origin)
}

Deno.serve(async (request: Request) => {
  const origin = request.headers.get('origin')
  if (origin && !ALLOWED_ORIGINS.has(origin)
      && !/^https:\/\/deploy-preview-\d+--fibraengenharia\.netlify\.app$/.test(origin)) {
    return response(403, { error_code: 'ORIGIN_NOT_ALLOWED' }, origin)
  }
  if (request.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders(origin) })
  }
  if (request.method !== 'POST') return response(405, { error_code: 'METHOD_NOT_ALLOWED' }, origin)

  try {
    const url = Deno.env.get('SUPABASE_URL')
    const publishableKey = Deno.env.get('SUPABASE_PUBLISHABLE_KEY') ?? Deno.env.get('SUPABASE_ANON_KEY')
    const apiKey = Deno.env.get('LLAMA_CLOUD_API_KEY')
    const projectId = Deno.env.get('LLAMA_CLOUD_PROJECT_ID')
    if (!url || !publishableKey) return response(500, { error_code: 'SUPABASE_FUNCTION_CONFIG_MISSING' }, origin)
    if (!apiKey || !projectId) return response(503, { error_code: 'LLAMA_SECRET_NOT_CONFIGURED' }, origin)
    const authorization = request.headers.get('authorization')
    if (!authorization?.startsWith('Bearer ')) return response(401, { error_code: 'AUTHENTICATION_REQUIRED' }, origin)

    const body = await request.json() as Json
    const action = body.action
    const organizationId = safeString(body.organization_id, 64)
    const documentId = safeString(body.document_id, 64)
    if (!organizationId || !documentId || !/^[0-9a-f-]{36}$/i.test(organizationId) || !/^[0-9a-f-]{36}$/i.test(documentId)) {
      return response(400, { error_code: 'INVALID_REQUEST' }, origin)
    }
    if (action !== 'start' && action !== 'poll') return response(400, { error_code: 'INVALID_ACTION' }, origin)

    const supabase = createClient(url, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: authorization } },
    })
    const { data: { user }, error: userError } = await supabase.auth.getUser()
    if (userError || !user) return response(401, { error_code: 'AUTHENTICATION_REQUIRED' }, origin)
    const membership = await supabase.from('organization_members')
      .select('role')
      .eq('organization_id', organizationId)
      .eq('user_id', user.id)
      .maybeSingle()
    if (membership.error || !membership.data || !['administrator', 'operator'].includes(membership.data.role)) {
      return response(403, { error_code: 'ORGANIZATION_PERMISSION_REQUIRED' }, origin)
    }
    const documentResult = await supabase.from('documents')
      .select('id, organization_id, storage_path, original_name, mime_type, size_bytes, status')
      .eq('id', documentId)
      .eq('organization_id', organizationId)
      .maybeSingle()
    if (documentResult.error || !documentResult.data) return response(404, { error_code: 'DOCUMENT_NOT_FOUND' }, origin)

    if (action === 'start') {
      return await startJob({
        supabase,
        organizationId,
        userId: user.id,
        document: documentResult.data as Json,
        apiKey,
        projectId,
        origin,
      })
    }
    const latest = await supabase.from('ocr_jobs')
      .select('id, status, provider_operation_id')
      .eq('organization_id', organizationId)
      .eq('document_id', documentId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (latest.error || !latest.data) return response(404, { error_code: 'OCR_JOB_NOT_FOUND' }, origin)
    if (latest.data.status === 'succeeded' || latest.data.status === 'processing' || latest.data.status === 'submitted') {
      return await pollJob({
        supabase,
        organizationId,
        documentId,
        job: latest.data as Json,
        apiKey,
        projectId,
        origin,
      })
    }
    return response(200, { status: 'failed' }, origin)
  } catch {
    return response(500, { error_code: 'PROCESSING_REQUEST_FAILED' }, origin)
  }
})
