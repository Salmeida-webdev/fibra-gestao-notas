import { groupDocumentPages } from './document-grouping'
import type {
  DocumentKind,
  ExplicitReference,
  PageCandidate,
  ReferenceKind,
} from './types'
import { parseMoneyCents } from './money'

export interface LlamaReference {
  kind?: ReferenceKind
  value?: string | null
  explicitly_labelled?: boolean
  legible?: boolean
  unique_on_page?: boolean
}

export interface LlamaPageExtraction {
  page_number: number
  ocr_omitted?: boolean
  total_amount_source?: 'local_tesseract_explicit_document_total'
  role: 'financial_title' | 'payment_slip' | 'continuation' | 'support' | 'unknown'
  document_kind?: DocumentKind | null
  supplier?: string | null
  document_number?: string | null
  order_number?: string | null
  issue_date?: string | null
  due_date?: string | null
  total_amount?: string | null
  installment_number?: string | null
  installments?: Array<{ installment_number?: string | null; due_date?: string | null; amount?: string | null }>
  confidence?: number | null
  document_number_evidence?: LlamaReference | null
  linked_reference?: LlamaReference | null
  order_reference?: LlamaReference | null
  service_period?: LlamaReference | null
  our_number?: LlamaReference | null
  payment_line?: LlamaReference | null
}

export interface StoredReviewCandidate {
  document_kind: string
  supplier: string | null
  document_number: string | null
  order_number: string | null
  issue_date: string | null
  total_cents: number | null
  confidence: number | null
  warnings: string[]
  installments: Array<{ installment_number: string | null; due_date: string | null; amount_cents: number | null }>
  source_pages: Array<{ page_number: number; role: string; relation_kind: string; evidence_kind: string | null; evidence_unique: boolean }>
  status: 'review_required' | 'confirmed' | 'rejected'
}

export interface GroupedLlamaResult {
  candidates: StoredReviewCandidate[]
  pageResults: Array<{ page: LlamaPageExtraction; relation: 'linked' | 'unresolved' | 'not_applicable'; evidenceKind: ReferenceKind | null }>
}

const KIND_LABELS: Record<string, string> = {
  nfe: 'NF-e',
  nfse: 'NFS-e',
  cte: 'CT-e',
  invoice: 'Fatura',
  payment_slip: 'Boleto',
  unknown: 'Documento para identificar',
}

function cleanText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = [...value]
    .filter((character) => {
      const codePoint = character.codePointAt(0) ?? 0
      return codePoint > 0x1f && codePoint !== 0x7f
    })
    .join('')
    .trim()
  return trimmed ? trimmed.slice(0, 500) : null
}

function cleanDate(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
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

function reference(value: LlamaReference | null | undefined, fallbackKind: ReferenceKind): ExplicitReference | undefined {
  const safeValue = cleanText(value?.value)
  if (!safeValue) return undefined
  return {
    kind: value?.kind ?? fallbackKind,
    value: safeValue,
    explicitlyLabelled: value?.explicitly_labelled === true,
    legible: value?.legible === true,
    uniqueOnPage: value?.unique_on_page === true,
  }
}

function cents(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null
  const parsed = parseMoneyCents(value)
  return parsed !== null && parsed > 0 ? parsed : null
}

function normalizedInstallments(page: LlamaPageExtraction) {
  if (Array.isArray(page.installments) && page.installments.length) {
    return page.installments.slice(0, 48).map((item) => ({
      installment_number: cleanText(item.installment_number),
      due_date: cleanDate(item.due_date),
      amount_cents: cents(item.amount),
    }))
  }
  const dueDate = cleanDate(page.due_date)
  const amountCents = cents(page.total_amount)
  return dueDate || amountCents !== null
    ? [{ installment_number: cleanText(page.installment_number), due_date: dueDate, amount_cents: amountCents }]
    : []
}

function label(kind: string | null | undefined): string {
  return KIND_LABELS[kind ?? 'unknown'] ?? 'Documento'
}

/** Maps only supported fields. It never persists raw OCR or page text. */
export function groupLlamaPages(input: {
  documentId: string
  pages: LlamaPageExtraction[]
}): GroupedLlamaResult {
  const pages = input.pages
    .filter((page) => Number.isInteger(page.page_number) && page.page_number > 0)
    .map((page) => ({ ...page, page_number: Math.min(page.page_number, 500) }))
    .sort((a, b) => a.page_number - b.page_number)
  const pageById = new Map(pages.map((page) => [`page-${page.page_number}`, page]))
  const pageCandidates: PageCandidate[] = pages.map((page) => ({
    id: `page-${page.page_number}`,
    pageNumber: page.page_number,
    role: page.role,
    documentNumber: reference(page.document_number_evidence, 'document_number')
      ?? (cleanText(page.document_number) ? {
        kind: 'document_number', value: cleanText(page.document_number)!, explicitlyLabelled: false, legible: false, uniqueOnPage: false,
      } : undefined),
    linkedReference: reference(page.linked_reference, 'document_number'),
    orderReference: reference(page.order_reference, 'order_reference'),
    servicePeriod: reference(page.service_period, 'service_period'),
    ourNumber: reference(page.our_number, 'our_number'),
    paymentLine: reference(page.payment_line, 'payment_line'),
  }))
  const grouped = groupDocumentPages(pageCandidates)
  const relationById = new Map(grouped.relations.map((relation) => [relation.pageId, relation]))
  const candidates: StoredReviewCandidate[] = []

  const buildCandidate = (sourcePages: string[], fallbackRole: 'financial_title' | 'payment_slip' | 'unknown') => {
    const sourcePageData = sourcePages.flatMap((id) => {
      const page = pageById.get(id)
      const relation = relationById.get(id)
      return page && relation ? [{ id, page, relation }] : []
    })
    const primary = sourcePageData.find((item) => item.page.role === 'financial_title')?.page
      ?? sourcePageData.find((item) => item.page.role === 'payment_slip')?.page
      ?? sourcePageData[0]?.page
    if (!primary) return
    const supportingSlips = sourcePageData.filter((item) => item.page.role === 'payment_slip').map((item) => item.page)
    const primaryInstallments = normalizedInstallments(primary)
    const linkedSlipInstallments = supportingSlips.flatMap(normalizedInstallments)
    const ownTotal = cents(primary.total_amount)
    const completeSlips = linkedSlipInstallments.length > 1 && linkedSlipInstallments.every(
      (item) => item.due_date !== null && item.amount_cents !== null,
    )
    const slipsSum = completeSlips
      ? linkedSlipInstallments.reduce((sum, item) => sum + (item.amount_cents ?? 0), 0)
      : null
    const canUseMultipleSlips = !primary.installments?.length && completeSlips && ownTotal !== null && slipsSum === ownTotal
    const primaryOnly = primaryInstallments[0]
    const slipOnly = linkedSlipInstallments[0]
    const singleAmountConflict = primaryInstallments.length === 1 && linkedSlipInstallments.length === 1 &&
      primaryOnly.amount_cents !== null && slipOnly.amount_cents !== null && primaryOnly.amount_cents !== slipOnly.amount_cents
    const singleDateConflict = primaryInstallments.length === 1 && linkedSlipInstallments.length === 1 &&
      primaryOnly.due_date !== null && slipOnly.due_date !== null && primaryOnly.due_date !== slipOnly.due_date
    const canMergeSingle = primaryInstallments.length === 1 && linkedSlipInstallments.length === 1 && !singleAmountConflict && !singleDateConflict
    const installments = canUseMultipleSlips ? linkedSlipInstallments : primaryInstallments.length
      ? primaryInstallments.map((item, index) => {
        const linked = canMergeSingle ? linkedSlipInstallments[index] : undefined
        return {
          installment_number: item.installment_number ?? linked?.installment_number ?? null,
          due_date: item.due_date ?? linked?.due_date ?? null,
          amount_cents: item.amount_cents ?? linked?.amount_cents ?? null,
        }
      })
      : linkedSlipInstallments
    const derivedTotal = installments.length && installments.every((item) => item.amount_cents !== null)
      ? installments.reduce((sum, item) => sum + (item.amount_cents ?? 0), 0)
      : null
    const warningSet = new Set<string>()
    if (sourcePageData.some((item) => item.page.ocr_omitted)) warningSet.add('OCR_PAGE_MISSING')
    if (sourcePageData.some((item) => item.page.total_amount_source === 'local_tesseract_explicit_document_total')) {
      warningSet.add('TOTAL_SUGGESTED_BY_LOCAL_OCR')
    }
    if ((linkedSlipInstallments.length > 1 && !canUseMultipleSlips) || singleAmountConflict || singleDateConflict) warningSet.add('LINKED_SLIP_INSTALLMENTS_NEED_REVIEW')
    if (!cleanText(primary.supplier)) warningSet.add('SUPPLIER_NOT_DETECTED')
    if (!cleanText(primary.document_number)) warningSet.add('DOCUMENT_NUMBER_NOT_DETECTED')
    if (!cleanDate(primary.issue_date)) warningSet.add('ISSUE_DATE_NOT_DETECTED')
    if (!installments.length || installments.some((item) => !item.due_date || item.amount_cents === null)) {
      warningSet.add('INSTALLMENT_FIELDS_NEED_REVIEW')
    }
    if (sourcePageData.some((item) => item.relation.status === 'unresolved')) warningSet.add('DOCUMENT_LINK_NEEDS_REVIEW')
    candidates.push({
      document_kind: primary.document_kind ?? (fallbackRole === 'payment_slip' ? 'payment_slip' : 'unknown'),
      supplier: cleanText(primary.supplier),
      document_number: cleanText(primary.document_number),
      order_number: cleanText(primary.order_number),
      issue_date: cleanDate(primary.issue_date),
      total_cents: ownTotal ?? derivedTotal,
      confidence: typeof primary.confidence === 'number' && Number.isFinite(primary.confidence)
        ? Math.max(0, Math.min(1, primary.confidence))
        : null,
      warnings: [...warningSet],
      installments,
      source_pages: sourcePageData.map(({ page, relation }) => ({
        page_number: page.page_number,
        role: page.role,
        relation_kind: page.role === 'financial_title' ? 'title' : page.role,
        evidence_kind: relation.evidenceKind,
        evidence_unique: relation.status === 'linked' && relation.reason === 'unique_explicit_reference',
      })),
      status: 'review_required',
    })
  }

  for (const group of grouped.groups) {
    buildCandidate([
      ...group.titlePages,
      ...group.paymentSlipPages,
      ...group.continuationPages,
      ...group.supportPages,
    ], 'financial_title')
  }
  for (const pageId of grouped.unlinkedPaymentSlips) buildCandidate([pageId], 'payment_slip')

  // Ambiguous financial-looking pages stay visible for human classification but
  // are not automatically attached or created as obligations.
  for (const relation of grouped.relations.filter((item) => item.status === 'unresolved' && item.reason !== 'support_page' && !grouped.unlinkedPaymentSlips.includes(item.pageId))) {
    const page = pageById.get(relation.pageId)
    if (!page || page.role === 'support') continue
    buildCandidate([relation.pageId], 'unknown')
  }

  return {
    candidates,
    pageResults: pages.map((page) => {
      const id = `page-${page.page_number}`
      const relation = relationById.get(id)
      return {
        page,
        relation: relation?.status ?? 'unresolved',
        evidenceKind: relation?.evidenceKind ?? null,
      }
    }),
  }
}

export function candidateToReviewDraft(
  fileName: string,
  documentId: string,
  candidate: StoredReviewCandidate,
  candidateIndex: number,
) {
  const installments = candidate.installments.map((item) => ({
    installmentNumber: item.installment_number,
    dueDate: item.due_date,
    amountCents: item.amount_cents,
  }))
  const first = installments[0]
  const kindLabel = label(candidate.document_kind)
  return {
    id: `${documentId}:${candidateIndex}`,
    documentId,
    candidateIndex,
    fileName,
    kindLabel,
    issue: candidate.warnings.includes('OCR_PAGE_MISSING')
      ? 'Esta página não foi devolvida pela leitura automática. Abra o original e confira os dados.'
      : candidate.warnings.includes('TOTAL_SUGGESTED_BY_LOCAL_OCR')
      ? 'O valor total foi sugerido pelo OCR local a partir de um rótulo explícito. Confira o documento antes de confirmar.'
      : candidate.warnings.includes('LINKED_SLIP_INSTALLMENTS_NEED_REVIEW')
      ? 'Confira os valores e vencimentos dos boletos vinculados; há divergências ou parcelas que precisam de revisão.'
      : candidate.warnings.length ? 'Confira os campos e vínculos sinalizados' : 'Confirme os dados extraídos',
    supplier: candidate.supplier,
    documentNumber: candidate.document_number,
    orderNumber: candidate.order_number,
    issueDate: candidate.issue_date,
    dueDate: first?.dueDate ?? null,
    amountCents: candidate.total_cents ?? first?.amountCents ?? null,
    confidence: candidate.confidence,
    warnings: candidate.warnings,
    source: 'ocr' as const,
    sourcePages: candidate.source_pages.map((page) => ({
      pageNumber: page.page_number,
      role: page.role,
      relationKind: page.relation_kind,
      evidenceKind: page.evidence_kind,
      evidenceUnique: page.evidence_unique,
    })),
    installments,
  }
}
