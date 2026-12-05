import { createClient } from 'npm:@supabase/supabase-js@2'

type Json = Record<string, unknown>
const ALLOWED_ORIGINS = new Set([
  'https://fibraengenharia.netlify.app',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
])
const LLAMA_API = 'https://api.cloud.llamaindex.ai'
const MAX_FILE_BYTES = 50 * 1024 * 1024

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

function respond(status: number, body: Json, origin: string | null) {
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

function parseOrders(value: unknown) {
  let root = value
  if (typeof root === 'string') {
    try { root = JSON.parse(root) } catch { return [] }
  }
  if (!root || typeof root !== 'object' || Array.isArray(root)) return []
  const record = root as Json
  const wrapped = record.data && typeof record.data === 'object' && !Array.isArray(record.data)
    ? record.data as Json
    : record
  const rows = Array.isArray(wrapped.orders)
    ? wrapped.orders
    : Array.isArray((wrapped.result as Json | undefined)?.orders)
      ? (wrapped.result as Json).orders as unknown[]
      : []
  return rows.slice(0, 100).flatMap((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return []
    const row = raw as Json
    const amount = safeString(row.total_amount, 80)
    return [{
      order_number: safeString(row.order_number, 100),
      supplier_name: safeString(row.supplier_name, 240),
      description: safeString(row.description, 1000),
      total_amount: amount,
      page_number: Number.isInteger(Number(row.page_number)) ? Number(row.page_number) : null,
    }]
  })
}

async function llamaRequest(path: string, apiKey: string, init: RequestInit) {
  return await fetch(LLAMA_API + path, {
    ...init,
    headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json', ...init.headers },
    signal: AbortSignal.timeout(45_000),
  })
}

const orderExtractConfiguration = {
  data_schema: {
    type: 'object',
    properties: {
      orders: {
        type: 'array',
        description: 'Pedidos de compra explicitamente identificados no documento. Um pedido por item; não inclua nota fiscal, boleto ou relatório como pedido.',
        items: {
          type: 'object',
          properties: {
            order_number: { anyOf: [{ type: 'string' }, { type: 'null' }], description: 'Número/código do pedido como impresso. Null se não estiver claro.' },
            supplier_name: { anyOf: [{ type: 'string' }, { type: 'null' }], description: 'Nome do fornecedor relacionado ao pedido, se visível.' },
            description: { anyOf: [{ type: 'string' }, { type: 'null' }], description: 'Descrição/resumo dos materiais ou serviços do pedido.' },
            total_amount: { anyOf: [{ type: 'string' }, { type: 'null' }], description: 'Valor total do pedido somente quando o total estiver claramente impresso. Nunca usar subtotal ou valor de item como total.' },
            page_number: { anyOf: [{ type: 'integer' }, { type: 'null' }], description: 'Página onde o pedido aparece.' },
          },
          required: ['order_number', 'supplier_name', 'description', 'total_amount', 'page_number'],
        },
      },
    },
    required: ['orders'],
  },
  extraction_target: 'per_doc',
  tier: 'cost_effective',
  parse_tier: 'fast',
  version: '2.5',
  cite_sources: false,
  confidence_scores: false,
  system_prompt: 'Analise documentos de pedido de compra brasileiros. Extraia somente dados visíveis no documento de pedido. Não trate notas fiscais, boletos, comprovantes ou relatórios de medição como pedidos de compra. Não invente número, fornecedor, descrição nem valores. O número do pedido deve ser uma referência identificada como pedido, ordem de compra, OC, requisição ou equivalente; não use número de nota fiscal. Se o valor total não estiver claramente indicado como total do pedido, retorne null. Um arquivo pode conter mais de um pedido; nesse caso retorne um item por pedido e informe a página. Retorne apenas o JSON do esquema.',
} as const

Deno.serve(async (request: Request) => {
  const origin = request.headers.get('origin')
  if (origin && !ALLOWED_ORIGINS.has(origin)
      && !/^https:\/\/deploy-preview-\d+--fibraengenharia\.netlify\.app$/.test(origin)) {
    return respond(403, { error_code: 'ORIGIN_NOT_ALLOWED' }, origin)
  }
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(origin) })
  if (request.method !== 'POST') return respond(405, { error_code: 'METHOD_NOT_ALLOWED' }, origin)

  try {
    const url = Deno.env.get('SUPABASE_URL')
    const publishableKey = Deno.env.get('SUPABASE_PUBLISHABLE_KEY') ?? Deno.env.get('SUPABASE_ANON_KEY')
    const apiKey = Deno.env.get('LLAMA_CLOUD_API_KEY')
    const projectId = Deno.env.get('LLAMA_CLOUD_PROJECT_ID')
    if (!url || !publishableKey) return respond(500, { error_code: 'SUPABASE_FUNCTION_CONFIG_MISSING' }, origin)
    if (!apiKey || !projectId) return respond(503, { error_code: 'LLAMA_SECRET_NOT_CONFIGURED' }, origin)
    const authorization = request.headers.get('authorization')
    if (!authorization?.startsWith('Bearer ')) return respond(401, { error_code: 'AUTHENTICATION_REQUIRED' }, origin)

    const body = await request.json() as Json
    const action = body.action
    const organizationId = safeString(body.organization_id, 64)
    const importId = safeString(body.import_id, 64)
    if (!organizationId || !importId || !/^[0-9a-f-]{36}$/i.test(organizationId) || !/^[0-9a-f-]{36}$/i.test(importId)) {
      return respond(400, { error_code: 'INVALID_REQUEST' }, origin)
    }
    if (action !== 'start' && action !== 'poll') return respond(400, { error_code: 'INVALID_ACTION' }, origin)

    const supabase = createClient(url, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: authorization } },
    })
    const { data: { user }, error: userError } = await supabase.auth.getUser()
    if (userError || !user) return respond(401, { error_code: 'AUTHENTICATION_REQUIRED' }, origin)
    const recordResult = await supabase.from('purchase_order_imports')
      .select('id,organization_id,work_unit_id,created_by,original_name,storage_path,size_bytes,status,provider_operation_id')
      .eq('id', importId).eq('organization_id', organizationId).maybeSingle()
    if (recordResult.error || !recordResult.data) return respond(404, { error_code: 'IMPORT_NOT_FOUND' }, origin)
    const record = recordResult.data
    if (record.created_by !== user.id) return respond(403, { error_code: 'IMPORT_OWNER_REQUIRED' }, origin)

    if (action === 'start') {
      if (record.status === 'review_required') return respond(200, { status: 'completed' }, origin)
      if (record.status === 'processing' && record.provider_operation_id) return respond(200, { status: 'processing' }, origin)
      const { data: member } = await supabase.from('organization_members').select('role')
        .eq('organization_id', organizationId).eq('user_id', user.id).maybeSingle()
      const { data: workAccess } = await supabase.from('work_unit_members').select('role')
        .eq('organization_id', organizationId).eq('work_unit_id', record.work_unit_id).eq('user_id', user.id).maybeSingle()
      if (member?.role !== 'administrator' && !['manager', 'finance', 'operator'].includes(workAccess?.role ?? '')) {
        return respond(403, { error_code: 'ORDER_WRITE_PERMISSION_REQUIRED' }, origin)
      }
      const fileResult = await supabase.storage.from('financial-documents').download(record.storage_path)
      if (fileResult.error || !fileResult.data) return respond(502, { error_code: 'SOURCE_DOWNLOAD_FAILED' }, origin)
      if (fileResult.data.size <= 0 || fileResult.data.size > MAX_FILE_BYTES) return respond(413, { error_code: 'SOURCE_SIZE_NOT_ALLOWED' }, origin)
      if (!record.original_name.toLocaleLowerCase().endsWith('.pdf') || await fileResult.data.slice(0, 5).text() !== '%PDF-') {
        return respond(415, { error_code: 'PDF_FILE_REQUIRED' }, origin)
      }
      const fileForm = new FormData()
      fileForm.append('purpose', 'extract')
      fileForm.append('file', fileResult.data, safeString(record.original_name, 240) ?? 'purchase-order.pdf')
      const uploaded = await llamaRequest('/api/v1/beta/files', apiKey, { method: 'POST', body: fileForm })
      if (!uploaded.ok) return respond(502, { error_code: `LLAMA_UPLOAD_HTTP_${uploaded.status}` }, origin)
      const fileResponse = await uploaded.json() as Json
      const fileId = safeString(fileResponse.id, 200)
      if (!fileId) return respond(502, { error_code: 'LLAMA_FILE_ID_MISSING' }, origin)
      const created = await llamaRequest(`/api/v2/extract?project_id=${encodeURIComponent(projectId)}`, apiKey, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file_input: fileId, configuration: orderExtractConfiguration }),
      })
      if (!created.ok) return respond(502, { error_code: `LLAMA_EXTRACT_HTTP_${created.status}` }, origin)
      const job = await created.json() as Json
      const operationId = safeString(job.id, 200)
      if (!operationId) return respond(502, { error_code: 'LLAMA_JOB_ID_MISSING' }, origin)
      const saved = await supabase.from('purchase_order_imports').update({ status: 'processing', provider_operation_id: operationId, error_code: null })
        .eq('id', importId).eq('organization_id', organizationId)
      if (saved.error) return respond(500, { error_code: 'IMPORT_STATE_SAVE_FAILED' }, origin)
      return respond(200, { status: 'processing' }, origin)
    }

    if (!record.provider_operation_id) return respond(409, { error_code: 'IMPORT_JOB_NOT_STARTED' }, origin)
    const result = await llamaRequest(`/api/v2/extract/${encodeURIComponent(record.provider_operation_id)}?project_id=${encodeURIComponent(projectId)}&expand=extract_metadata,usage`, apiKey, { method: 'GET' })
    if (!result.ok) return respond(502, { error_code: `LLAMA_POLL_HTTP_${result.status}` }, origin)
    const payload = await result.json() as Json
    const status = String(payload.status ?? '').toUpperCase()
    if (status === 'PENDING' || status === 'RUNNING') return respond(200, { status: 'processing' }, origin)
    if (status !== 'COMPLETED') {
      await supabase.from('purchase_order_imports').update({ status: 'failed', error_code: status === 'CANCELLED' ? 'LLAMA_CANCELLED' : 'LLAMA_JOB_FAILED' }).eq('id', importId)
      return respond(200, { status: 'failed', error_code: 'LLAMA_JOB_FAILED' }, origin)
    }
    const orders = parseOrders(payload.extract_result)
    const saved = await supabase.from('purchase_order_imports').update({ status: 'review_required', extraction_data: { orders }, error_code: null }).eq('id', importId)
    if (saved.error) return respond(500, { error_code: 'IMPORT_RESULT_SAVE_FAILED' }, origin)
    return respond(200, { status: 'completed', orders }, origin)
  } catch {
    return respond(500, { error_code: 'PURCHASE_ORDER_IMPORT_FAILED' }, origin)
  }
})
