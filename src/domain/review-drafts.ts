import type { ObligationRecord, ReviewDraft, ReviewedFieldValues, XmlInvoiceExtraction } from './types'
import { parseMoneyCents } from './money'

const KIND_LABELS: Record<XmlInvoiceExtraction['documentKind'], string> = {
  nfe: 'NF-e',
  nfse: 'NFS-e',
  cte: 'CT-e',
  invoice: 'Fatura',
  payment_slip: 'Boleto',
  unknown: 'Documento fiscal XML',
}

export function reviewDraftFromXml(
  fileName: string,
  extraction: XmlInvoiceExtraction,
  id = `xml-${crypto.randomUUID()}`,
): ReviewDraft {
  const warnings = [...extraction.warnings]
  return {
    id,
    fileName,
    kindLabel: KIND_LABELS[extraction.documentKind],
    issue: warnings.length ? 'Confira os campos não identificados' : 'Confirme os dados do XML',
    supplier: extraction.supplier.value,
    documentNumber: extraction.documentNumber.value,
    orderNumber: extraction.orderNumber.value,
    issueDate: extraction.issueDate.value,
    dueDate: extraction.dueDate.value,
    amountCents: extraction.totalCents.value,
    confidence: null,
    warnings,
    source: 'xml',
    installments: extraction.installments,
  }
}

function validIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value
}

export function parseEditableAmount(value: string): number | null {
  const cents = parseMoneyCents(value)
  return cents !== null && cents > 0 ? cents : null
}

export function isReviewConfirmable(fields: ReviewedFieldValues): boolean {
  const supplier = fields.supplier.trim()
  if (!supplier || fields.installments.length === 0) return false

  const labels = fields.installments.map((item, index) => normalizedInstallmentLabel(item.installmentNumber, index, fields.installments.length))
  if (new Set(labels.map((label) => label.toLocaleLowerCase('pt-BR'))).size !== labels.length) return false

  return fields.installments.every((item) =>
    validIsoDate(item.dueDate.trim()) && parseEditableAmount(item.amount) !== null,
  )
}

function normalizedInstallmentLabel(value: string, index: number, count: number): string {
  const trimmed = value.trim() || String(index + 1).padStart(2, '0')
  if (count === 1 && /^\d{1,3}$/.test(trimmed)) return `${trimmed.padStart(2, '0')}/01`
  if (count > 1 && /^\d{1,3}$/.test(trimmed)) return `${trimmed.padStart(2, '0')}/${String(count).padStart(2, '0')}`
  return trimmed
}

export function obligationFromReview(
  fields: ReviewedFieldValues,
  options: { id: string; createdAt: string },
): ObligationRecord | null {
  const supplier = fields.supplier.trim()
  if (!isReviewConfirmable(fields)) return null

  return {
    id: options.id,
    supplier,
    documentNumber: fields.documentNumber.trim() || null,
    orderNumber: fields.orderNumber.trim() || null,
    issueDate: validIsoDate(fields.issueDate) ? fields.issueDate : null,
    createdAt: options.createdAt,
    installments: fields.installments.map((item, index) => ({
      id: normalizedInstallmentLabel(item.installmentNumber, index, fields.installments.length),
      dueDate: item.dueDate.trim(),
      amountCents: parseEditableAmount(item.amount)!,
      status: 'open',
      paidAt: null,
    })),
  }
}
