import { parseMoneyCents } from '../domain/money'
import { reconcileOcrPages } from '../domain/ocr-page-coverage'
import { candidateToReviewDraft, groupLlamaPages, type LlamaPageExtraction, type StoredReviewCandidate } from '../domain/llama-adapter'
import { recoverMissingNfseTotals } from '../domain/nfse-ocr-browser'
import { findUniquePurchaseOrderMatch } from '../domain/order-matching'
import type { InstallmentRecord, ObligationRecord, ReviewDraft, ReviewedFieldValues } from '../domain/types'
import { supabase } from './supabase'

type MembershipRow = { organization_id: string; role: string }
type OrganizationRow = { id: string; name: string; brand_primary_color: string | null }
type DbInstallment = { id: string; installment_number: string | null; due_date: string | null; amount_cents: number | string; status: string; paid_at: string | null }
type DbObligation = {
  id: string; supplier_name: string; document_number: string | null; order_number: string | null
  issue_date: string | null; created_at: string; billing_type?: 'fibra' | 'direct' | null
  installments: DbInstallment[] | null
}
type DbDocument = {
  id: string; original_name: string; storage_path?: string; imported_at: string; status: string
  work_unit_id?: string | null; purchase_order_id?: string | null; billing_type?: 'fibra' | 'direct' | null
  extraction_data: { source?: string; candidates?: StoredReviewCandidate[] } | null
  document_pages?: Array<{ page_number: number; page_role: string; document_kind: string | null }>
}
const OCR_POLL_INTERVAL_MS = 1_000
const OCR_MAX_POLL_ATTEMPTS = 250
const REVIEW_RPC_TIMEOUT_MS = 20_000
export type WorkspaceSnapshot = {
  organization: OrganizationRow
  role: string
  dueSoonDays: number
  obligations: ObligationRecord[]
  reviews: ReviewDraft[]
  receivedAtDates: string[]
}

function client() {
  if (!supabase) throw new Error('SUPABASE_NOT_CONFIGURED')
  return supabase
}

function withTimeout<T>(operation: PromiseLike<T>, errorCode: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const timeout = setTimeout(() => {
      settled = true
      reject(new Error(errorCode))
    }, REVIEW_RPC_TIMEOUT_MS)
    Promise.resolve(operation).then((value) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      resolve(value)
    }, (error: unknown) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      reject(error)
    })
  })
}

function kindLabel(value: string | null | undefined): string {
  const labels: Record<string, string> = { nfe: 'NF-e', nfse: 'NFS-e', cte: 'CT-e', invoice: 'Fatura', payment_slip: 'Boleto', unknown: 'Documento' }
  return labels[(value ?? '').toLowerCase()] ?? (value || 'Documento')
}

function sourceLabel(value: string | null | undefined): ReviewDraft['source'] {
  if (value === 'xml' || value === 'ocr' || value === 'pdf_text' || value === 'manual') return value
  return 'manual'
}

function mapCandidate(
  document: DbDocument,
  candidate: StoredReviewCandidate,
  index: number,
  source: string | undefined,
  sourceUrl: string | null = null,
): ReviewDraft {
  const draft = candidateToReviewDraft(document.original_name, document.id, candidate, index)
  return { ...draft, source: sourceLabel(source), sourceUrl, workUnitId: document.work_unit_id ?? null,
    purchaseOrderId: document.purchase_order_id ?? null, billingType: document.billing_type ?? null }
}

async function signedSourceUrl(storagePath: string | undefined): Promise<string | null> {
  if (!storagePath) return null
  const result = await client().storage.from('financial-documents').createSignedUrl(storagePath, 3600)
  return result.error ? null : result.data?.signedUrl ?? null
}

function mapObligation(row: DbObligation): ObligationRecord {
  const installments: InstallmentRecord[] = (row.installments ?? []).map((item) => ({
    id: item.installment_number ?? item.id,
    dueDate: item.due_date,
    amountCents: Number(item.amount_cents),
    status: item.status === 'paid' || item.status === 'cancelled' ? item.status : 'open',
    paidAt: item.paid_at,
  }))
  return {
    id: row.id,
    supplier: row.supplier_name,
    documentNumber: row.document_number,
    orderNumber: row.order_number,
    issueDate: row.issue_date,
    createdAt: row.created_at,
    billingType: row.billing_type ?? null,
    installments,
  }
}

export const WORKSPACE_DOCUMENT_SELECT =
  'id, original_name, storage_path, imported_at, status, extraction_data, work_unit_id, purchase_order_id, billing_type, document_pages!document_pages_document_id_organization_id_fkey(page_number, page_role, document_kind)'

export async function loadWorkspace(userId: string): Promise<WorkspaceSnapshot | null> {
  const db = client()
  const membershipResult = await db.from('organization_members')
    .select('organization_id, role')
    .eq('user_id', userId)
    .order('created_at', { ascending: true })
  if (membershipResult.error) throw membershipResult.error
  const memberships = (membershipResult.data ?? []) as MembershipRow[]
  if (!memberships.length) return null
  const membership = memberships[0]
  const [organizationResult, settingsResult, obligationsResult, documentsResult] = await Promise.all([
    db.from('organizations').select('id, name, brand_primary_color').eq('id', membership.organization_id).single(),
    db.from('organization_settings').select('due_soon_days').eq('organization_id', membership.organization_id).maybeSingle(),
    db.from('obligations')
      .select('id, supplier_name, document_number, order_number, issue_date, created_at, billing_type, installments(id, installment_number, due_date, amount_cents, status, paid_at)')
      .eq('organization_id', membership.organization_id)
      .neq('status', 'cancelled')
      .order('created_at', { ascending: false }),
    db.from('documents')
      .select(WORKSPACE_DOCUMENT_SELECT)
      .eq('organization_id', membership.organization_id)
      .gte('imported_at', new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString())
      .order('imported_at', { ascending: false }),
  ])
  if (organizationResult.error) throw organizationResult.error
  if (settingsResult.error) throw settingsResult.error
  if (obligationsResult.error) throw obligationsResult.error
  if (documentsResult.error) throw documentsResult.error
  const organization = organizationResult.data as OrganizationRow
  const obligations = ((obligationsResult.data ?? []) as unknown as DbObligation[]).map(mapObligation)
  const documents = (documentsResult.data ?? []) as unknown as DbDocument[]
  const reviews: ReviewDraft[] = []
  for (const document of documents.filter((item) => item.status === 'review_required')) {
    const candidates = document.extraction_data?.candidates ?? []
    const sourceUrl = await signedSourceUrl(document.storage_path)
    candidates.forEach((candidate, index) => {
      if (candidate.status === 'confirmed' || candidate.status === 'rejected') return
      const supportOnly = candidate.source_pages.length > 0 && candidate.source_pages.every((page) => page.role === 'support')
      if (supportOnly) return
      reviews.push({ ...mapCandidate(document, candidate, index, document.extraction_data?.source), sourceUrl })
    })
  }
  return {
    organization,
    role: membership.role,
    dueSoonDays: Number(settingsResult.data?.due_soon_days ?? 7),
    obligations,
    reviews,
    receivedAtDates: documents.map((document) => document.imported_at),
  }
}

function safeFileName(name: string): string {
  const base = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  return base.replace(/[^A-Za-z0-9._-]+/g, '_').slice(-180) || 'documento'
}

function allowedMime(file: File): string {
  const type = file.type.toLowerCase()
  if (['application/pdf', 'application/xml', 'text/xml', 'image/jpeg', 'image/png', 'image/tiff'].includes(type)) return type
  const extension = file.name.toLowerCase().split('.').pop()
  const fallback: Record<string, string> = {
    pdf: 'application/pdf', xml: 'application/xml', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    png: 'image/png', tif: 'image/tiff', tiff: 'image/tiff',
  }
  return fallback[extension ?? ''] ?? 'application/octet-stream'
}

async function sha256(file: File): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function documentKindFromLabel(label: string): string {
  const normalized = label.toLocaleLowerCase('pt-BR')
  if (normalized.includes('nf-e')) return 'nfe'
  if (normalized.includes('nfs-e')) return 'nfse'
  if (normalized.includes('ct-e')) return 'cte'
  if (normalized.includes('boleto')) return 'payment_slip'
  if (normalized.includes('fatura')) return 'invoice'
  return 'unknown'
}

function manualCandidate(kind: string, sourcePages: StoredReviewCandidate['source_pages'] = []): StoredReviewCandidate {
  return {
    document_kind: kind,
    supplier: null,
    document_number: null,
    order_number: null,
    issue_date: null,
    total_cents: null,
    confidence: null,
    warnings: ['READING_REQUIRES_MANUAL_REVIEW'],
    installments: [],
    source_pages: sourcePages,
    status: 'review_required',
  }
}

async function existingDocument(organizationId: string, fingerprint: string) {
  const db = client()
  const result = await db.from('documents')
    .select(WORKSPACE_DOCUMENT_SELECT)
    .eq('organization_id', organizationId)
    .eq('sha256', fingerprint)
    .maybeSingle()
  if (result.error) throw result.error
  return result.data as unknown as DbDocument | null
}

export async function persistXmlImport(input: {
  organizationId: string; userId: string; file: File; draft: ReviewDraft
  workUnitId?: string; purchaseOrderId?: string
}): Promise<ReviewDraft> {
  const db = client()
  if (input.file.size <= 0 || input.file.size > 50 * 1024 * 1024) throw new Error('FILE_SIZE_NOT_ALLOWED')
  const fingerprint = await sha256(input.file)
  const existing = await existingDocument(input.organizationId, fingerprint)
  if (existing) {
    const candidates = existing.extraction_data?.candidates ?? []
    const match = candidates.findIndex((candidate) => candidate.status !== 'confirmed' && candidate.status !== 'rejected')
    if (match >= 0) {
      return mapCandidate(existing, candidates[match], match, existing.extraction_data?.source, await signedSourceUrl(existing.storage_path))
    }
    throw new Error('DOCUMENT_ALREADY_IMPORTED')
  }
  const documentId = crypto.randomUUID()
  const storagePath = input.organizationId + '/' + (input.workUnitId ?? documentId) + '/' + documentId + '/' + safeFileName(input.file.name)
  const upload = await db.storage.from('financial-documents').upload(storagePath, input.file, {
    contentType: allowedMime(input.file), upsert: false,
  })
  if (upload.error) throw upload.error
  const documentKind = documentKindFromLabel(input.draft.kindLabel)
  const candidate: StoredReviewCandidate = {
    document_kind: documentKind,
    supplier: input.draft.supplier,
    document_number: input.draft.documentNumber,
    order_number: input.draft.orderNumber,
    issue_date: input.draft.issueDate,
    total_cents: input.draft.amountCents,
    confidence: null,
    warnings: input.draft.warnings,
    source_pages: [{
      page_number: 1, role: documentKind === 'payment_slip' ? 'payment_slip' : 'financial_title',
      relation_kind: documentKind === 'payment_slip' ? 'payment_slip' : 'title',
      evidence_kind: input.draft.documentNumber ? 'document_number' : null,
      evidence_unique: false,
    }],
    installments: input.draft.installments.map((item) => ({
      installment_number: item.installmentNumber,
      due_date: item.dueDate,
      amount_cents: item.amountCents,
    })),
    status: 'review_required',
  }
  const payload = { schema_version: 1, source: 'xml', candidates: [candidate] }
  const insertResult = await db.from('documents').insert({
    id: documentId, organization_id: input.organizationId, uploaded_by: input.userId,
    original_name: input.file.name.slice(0, 255), storage_path: storagePath, sha256: fingerprint,
    mime_type: allowedMime(input.file), size_bytes: input.file.size, page_count: 1,
    status: 'review_required', extraction_data: payload,
    work_unit_id: input.workUnitId ?? null, purchase_order_id: input.purchaseOrderId ?? null,
    billing_type: input.purchaseOrderId ? (await db.from('purchase_orders').select('billing_type').eq('id', input.purchaseOrderId).single()).data?.billing_type ?? null : null,
    approval_status: input.purchaseOrderId ? 'pending' : 'not_required',
  })
  if (insertResult.error) {
    await db.storage.from('financial-documents').remove([storagePath])
    throw insertResult.error
  }
  const pageResult = await db.from('document_pages').insert({
    organization_id: input.organizationId, document_id: documentId, page_number: 1,
    page_role: documentKind === 'payment_slip' ? 'payment_slip' : 'financial_title',
    document_kind: documentKind, classification_state: 'proposed',
  }).select('id').single()
  if (pageResult.error) throw pageResult.error
  const fields = [
    ['supplier', input.draft.supplier], ['document_number', input.draft.documentNumber],
    ['order_number', input.draft.orderNumber], ['issue_date', input.draft.issueDate],
    ['due_date', input.draft.dueDate], ['amount', input.draft.amountCents === null ? null : String(input.draft.amountCents)],
  ] as const
  const rows = fields.map(([field_key, value]) => ({
    organization_id: input.organizationId, document_page_id: pageResult.data.id, field_key,
    normalized_value: value, field_state: value === null || value === '' ? 'not_detected' : 'present',
    confidence: value === null || value === '' ? null : 1, evidence_kind: null, evidence_unique: false,
  }))
  const insertFields = await db.from('document_extractions').insert(rows)
  if (insertFields.error) throw insertFields.error
  return {
    ...input.draft,
    id: documentId + ':0',
    documentId,
    candidateIndex: 0,
    workUnitId: input.workUnitId ?? null,
    purchaseOrderId: input.purchaseOrderId ?? null,
    sourceUrl: await signedSourceUrl(storagePath),
  }
}

async function saveOcrResult(input: {
  organizationId: string; documentId: string; fileName: string; pages: LlamaPageExtraction[]
}): Promise<ReviewDraft[]> {
  const db = client()
  const grouped = groupLlamaPages({ documentId: input.documentId, pages: input.pages })
  const payload = { schema_version: 1, source: 'ocr', candidates: grouped.candidates }
  const pageRows = grouped.pageResults.map(({ page }) => ({
    organization_id: input.organizationId,
    document_id: input.documentId,
    page_number: page.page_number,
    page_role: page.role,
    document_kind: page.document_kind ?? null,
    classification_state: 'proposed',
  }))
  if (pageRows.length) {
    const insertedPages = await db.from('document_pages').upsert(pageRows, { onConflict: 'document_id,page_number' }).select('id, page_number')
    if (insertedPages.error) throw insertedPages.error
    const pageIds = new Map((insertedPages.data ?? []).map((row) => [row.page_number, row.id]))
    const extractionRows: Array<Record<string, unknown>> = []
    for (const { page } of grouped.pageResults) {
      const pageId = pageIds.get(page.page_number)
      if (!pageId) continue
      const values = [
        ['supplier', page.supplier], ['document_number', page.document_number],
        ['order_number', page.order_number], ['issue_date', page.issue_date],
        ['due_date', page.due_date], ['amount', page.total_amount],
        ['our_number', page.our_number?.value], ['payment_line', page.payment_line?.value],
        ['service_period', page.service_period?.value],
      ] as const
      for (const [field_key, normalized_value] of values) {
        const value = typeof normalized_value === 'string' ? normalized_value.trim() : ''
        extractionRows.push({
          organization_id: input.organizationId, document_page_id: pageId, field_key,
          normalized_value: value || null, field_state: value ? 'present' : 'not_detected',
          confidence: value ? (page.confidence ?? null) : null,
          evidence_kind: null, evidence_unique: false,
        })
      }
    }
    if (extractionRows.length) {
      const insertedFields = await db.from('document_extractions').upsert(extractionRows, { onConflict: 'document_page_id,field_key' })
      if (insertedFields.error) throw insertedFields.error
    }
  }
  const status = grouped.candidates.length ? 'review_required' : 'confirmed'
  const update = await db.from('documents').update({
    status,
    page_count: grouped.pageResults.length || null,
    extraction_data: payload,
  }).eq('id', input.documentId).eq('organization_id', input.organizationId)
  if (update.error) throw update.error
  return grouped.candidates.map((candidate, index) => candidateToReviewDraft(input.fileName, input.documentId, candidate, index))
}

async function manualReviewFallback(input: {
  organizationId: string; documentId: string; file: File; storagePath: string; warning?: string
  workUnitId?: string; purchaseOrderId?: string
}): Promise<ReviewDraft[]> {
  const db = client()
  const candidate = manualCandidate('unknown')
  if (input.warning) candidate.warnings = [input.warning]
  const result = await db.from('documents').update({
    status: 'review_required',
    extraction_data: { schema_version: 1, source: 'manual', candidates: [candidate] },
  }).eq('id', input.documentId).eq('organization_id', input.organizationId)
  if (result.error) throw result.error
  const signed = await db.storage.from('financial-documents').createSignedUrl(input.storagePath, 3600)
  return [{
    id: input.documentId + ':0',
    documentId: input.documentId,
    candidateIndex: 0,
    workUnitId: input.workUnitId ?? null,
    purchaseOrderId: input.purchaseOrderId ?? null,
    sourceUrl: signed.data?.signedUrl ?? null,
    fileName: input.file.name,
    kindLabel: kindLabel('unknown'),
    issue: 'A leitura automática não foi concluída; confira o documento original e preencha os campos.',
    supplier: null,
    documentNumber: null,
    orderNumber: null,
    issueDate: null,
    dueDate: null,
    amountCents: null,
    confidence: null,
    warnings: candidate.warnings,
    source: 'manual',
    installments: [],
  }]
}

export async function uploadAndProcessDocument(input: {
  organizationId: string; userId: string; file: File; workUnitId?: string; purchaseOrderId?: string
  onProgress?: (stage: 'uploading' | 'reading' | 'saving') => void
}): Promise<ReviewDraft[]> {
  input.onProgress?.('uploading')
  const db = client()
  if (input.file.size <= 0 || input.file.size > 50 * 1024 * 1024) throw new Error('FILE_SIZE_NOT_ALLOWED')
  const mimeType = allowedMime(input.file)
  if (!['application/pdf', 'image/jpeg', 'image/png', 'image/tiff'].includes(mimeType)) throw new Error('FILE_TYPE_NOT_ALLOWED')
  const fingerprint = await sha256(input.file)
  const existing = await existingDocument(input.organizationId, fingerprint)
  let documentId: string
  let storagePath: string
  if (existing) {
    if (existing.status === 'review_required' && existing.extraction_data?.candidates) {
      const sourceUrl = await signedSourceUrl(existing.storage_path)
      return existing.extraction_data.candidates.flatMap((candidate, index) =>
        candidate.status === 'confirmed' || candidate.status === 'rejected'
          ? []
          : [mapCandidate(existing, candidate, index, existing.extraction_data?.source, sourceUrl)])
    }
    if ((existing.status === 'uploaded' || existing.status === 'processing') && existing.storage_path) {
      // Resume the existing LlamaParse job after an interrupted browser session.
      documentId = existing.id
      storagePath = existing.storage_path
    } else {
      throw new Error('DOCUMENT_ALREADY_IMPORTED')
    }
  } else {
    documentId = crypto.randomUUID()
    storagePath = input.organizationId + '/' + (input.workUnitId ?? documentId) + '/' + documentId + '/' + safeFileName(input.file.name)
    const uploaded = await db.storage.from('financial-documents').upload(storagePath, input.file, {
      contentType: mimeType, upsert: false,
    })
    if (uploaded.error) throw uploaded.error
    const inserted = await db.from('documents').insert({
      id: documentId, organization_id: input.organizationId, uploaded_by: input.userId,
      original_name: input.file.name.slice(0, 255), storage_path: storagePath, sha256: fingerprint,
      mime_type: mimeType, size_bytes: input.file.size, page_count: null, status: 'uploaded',
      work_unit_id: input.workUnitId ?? null, purchase_order_id: input.purchaseOrderId ?? null,
      billing_type: input.purchaseOrderId ? (await db.from('purchase_orders').select('billing_type').eq('id', input.purchaseOrderId).single()).data?.billing_type ?? null : null,
      approval_status: input.purchaseOrderId ? 'pending' : 'not_required',
    })
    if (inserted.error) {
      await db.storage.from('financial-documents').remove([storagePath])
      throw inserted.error
    }
  }

  let pageCount = 1
  try {
    // TIFF may contain multiple frames; do not assume that it is a single page.
    if (mimeType === 'image/tiff') throw new Error('TIFF_PAGE_COUNT_UNAVAILABLE')
    if (mimeType === 'application/pdf') {
      const { PDFDocument } = await import('pdf-lib')
      pageCount = (await PDFDocument.load(await input.file.arrayBuffer())).getPageCount()
    }
    if (pageCount < 1 || pageCount > 500) throw new Error('OCR_PAGE_COUNT_INVALID')
  } catch {
    input.onProgress?.('saving')
    return manualReviewFallback({
      organizationId: input.organizationId, documentId, file: input.file, storagePath,
      workUnitId: input.workUnitId, purchaseOrderId: input.purchaseOrderId,
      warning: 'PDF_PAGE_COUNT_UNAVAILABLE',
    })
  }

  const start = await db.functions.invoke('process-document', {
    body: { action: 'start', organization_id: input.organizationId, document_id: documentId },
  })
  if (start.error) {
    input.onProgress?.('saving')
    return manualReviewFallback({
      organizationId: input.organizationId, documentId, file: input.file, storagePath,
      workUnitId: input.workUnitId, purchaseOrderId: input.purchaseOrderId,
      warning: 'OCR_NOT_CONFIGURED_OR_UNAVAILABLE',
    })
  }

  input.onProgress?.('reading')
  let state = start.data?.status ?? 'processing'
  let pages = start.data?.pages as LlamaPageExtraction[] | undefined
  try {
    for (let attempt = 0; attempt < OCR_MAX_POLL_ATTEMPTS && state !== 'completed' && state !== 'failed'; attempt += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, OCR_POLL_INTERVAL_MS))
      const poll = await db.functions.invoke('process-document', {
        body: { action: 'poll', organization_id: input.organizationId, document_id: documentId },
      })
      if (poll.error) throw new Error('OCR_STATUS_UNAVAILABLE')
      state = poll.data?.status ?? 'processing'
      if (state === 'completed') pages = poll.data?.pages as LlamaPageExtraction[]
    }
    if (state !== 'completed' || !pages?.length) {
      input.onProgress?.('saving')
      return manualReviewFallback({
        organizationId: input.organizationId, documentId, file: input.file, storagePath,
        workUnitId: input.workUnitId, purchaseOrderId: input.purchaseOrderId,
        warning: state === 'failed' ? 'OCR_PROCESSING_FAILED' : 'OCR_RESULT_NEEDS_MANUAL_REVIEW',
      })
    }
  } catch {
    input.onProgress?.('saving')
    return manualReviewFallback({
      organizationId: input.organizationId, documentId, file: input.file, storagePath,
      workUnitId: input.workUnitId, purchaseOrderId: input.purchaseOrderId,
      warning: 'OCR_STATUS_UNAVAILABLE',
    })
  }
  input.onProgress?.('saving')
  let reconciledPages: LlamaPageExtraction[]
  try {
    reconciledPages = reconcileOcrPages(pages, pageCount)
  } catch {
    return manualReviewFallback({
      organizationId: input.organizationId, documentId, file: input.file, storagePath,
      workUnitId: input.workUnitId, purchaseOrderId: input.purchaseOrderId,
      warning: 'OCR_PAGE_NUMBER_CONFLICT',
    })
  }
  const completedPages = await recoverMissingNfseTotals(input.file, reconciledPages)
  const drafts = await saveOcrResult({ organizationId: input.organizationId, documentId, fileName: input.file.name, pages: completedPages })
  const sourceUrl = await signedSourceUrl(storagePath)
  return drafts.map((draft) => ({ ...draft, source: 'ocr', sourceUrl, workUnitId: input.workUnitId ?? null,
    purchaseOrderId: input.purchaseOrderId ?? null }))
}

export async function confirmReview(input: {
  organizationId: string; userId: string; draft: ReviewDraft; fields: ReviewedFieldValues
}): Promise<{ obligationId: string; linkedToOrder: boolean }> {
  const db = client()
  if (!input.draft.documentId || input.draft.candidateIndex === undefined) throw new Error('REVIEW_DOCUMENT_LINK_MISSING')
  const installments = input.fields.installments.map((item) => {
    const cents = parseMoneyCents(item.amount)
    if (cents === null || cents <= 0) throw new Error('INVALID_INSTALLMENT_AMOUNT')
    return { installment_number: item.installmentNumber, due_date: item.dueDate, amount_cents: cents }
  })
  const rpcName = input.draft.purchaseOrderId ? 'confirm_order_document_candidate' : 'confirm_document_candidate'
  const result = await withTimeout(db.rpc(rpcName, {
        p_organization_id: input.organizationId,
        p_document_id: input.draft.documentId,
        p_candidate_index: input.draft.candidateIndex,
        p_supplier_name: input.fields.supplier.trim(),
        p_document_kind: documentKindFromLabel(input.draft.kindLabel),
        p_document_number: input.fields.documentNumber.trim() || null,
        p_order_number: input.fields.orderNumber.trim() || null,
        p_issue_date: input.fields.issueDate || null,
        p_installments: installments,
      }), 'REVIEW_CONFIRMATION_TIMEOUT')
  if (result.error) throw result.error
  if (typeof result.data !== 'string' || !result.data) throw new Error('REVIEW_CONFIRMATION_ID_MISSING')
  let linkedToOrder = Boolean(input.draft.purchaseOrderId)
  if (!linkedToOrder && input.fields.orderNumber.trim()) {
    try {
      const matchResult = await withTimeout(db.from('purchase_orders')
        .select('id,order_number,supplier_name,billing_type,work_unit_id')
        .eq('organization_id', input.organizationId).in('status', ['open', 'partially_billed']), 'ORDER_MATCH_TIMEOUT')
      if (!matchResult.error) {
        const match = findUniquePurchaseOrderMatch(input.fields.orderNumber, input.fields.supplier, matchResult.data ?? [])
        if (match) {
          try {
            const attachment = await withTimeout(db.rpc('attach_confirmed_obligation_to_order', {
              p_obligation_id: result.data, p_document_id: input.draft.documentId, p_purchase_order_id: match.id,
            }), 'ORDER_ATTACHMENT_TIMEOUT')
            linkedToOrder = !attachment.error
          } catch {
            // The financial obligation was already confirmed atomically. A
            // stalled order link must not keep the review screen spinning.
            linkedToOrder = false
          }
        }
      }
    } catch { linkedToOrder = false }
  }
  return { obligationId: result.data, linkedToOrder }
}

export async function excludeReviewFromAccounting(input: {
  organizationId: string; draft: ReviewDraft
}): Promise<void> {
  const db = client()
  if (!input.draft.documentId || input.draft.candidateIndex === undefined) throw new Error('REVIEW_DOCUMENT_LINK_MISSING')
  const result = await withTimeout(db.rpc('exclude_document_candidate', {
    p_organization_id: input.organizationId,
    p_document_id: input.draft.documentId,
    p_candidate_index: input.draft.candidateIndex,
  }), 'SUPPORT_MARKING_TIMEOUT')
  if (result.error) throw result.error
}

export async function setInstallmentPaid(input: {
  organizationId: string; installmentId: string; paidAt: string; paidCents: number; userId: string
}): Promise<void> {
  const db = client()
  const result = await db.rpc('mark_installment_paid', {
    p_installment_id: input.installmentId,
    p_paid_at: input.paidAt,
  })
  if (result.error) throw result.error
}

export async function saveDueSoonDays(input: { organizationId: string; days: number }): Promise<void> {
  const db = client()
  const result = await db.rpc('save_due_soon_days', {
    p_organization_id: input.organizationId,
    p_due_soon_days: input.days,
  })
  if (result.error) throw result.error
}


