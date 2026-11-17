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

export function editableFieldsFor(item: ReviewDraft): ReviewedFieldValues {
  const isSingleCharge = item.installments.length === 1
  const installments = item.installments.length > 0
    ? item.installments.map((installment, index) => ({
      installmentNumber: String(index + 1).padStart(2, '0'),
      dueDate: installment.dueDate ?? (isSingleCharge ? item.dueDate ?? '' : ''),
      amount: installment.amountCents !== null
        ? (installment.amountCents / 100).toFixed(2)
        : isSingleCharge && item.amountCents !== null
          ? (item.amountCents / 100).toFixed(2)
          : '',
    }))
    : [{
      installmentNumber: '01',
      dueDate: item.dueDate ?? '',
      amount: item.amountCents === null ? '' : (item.amountCents / 100).toFixed(2),
    }]

  return {
    supplier: item.supplier ?? '',
    documentNumber: item.documentNumber ?? '',
    orderNumber: item.orderNumber ?? '',
    issueDate: item.issueDate && validIsoDate(item.issueDate) ? item.issueDate : '',
    installments,
  }
}

export function isReviewConfirmable(fields: ReviewedFieldValues): boolean {
  const supplier = fields.supplier.trim()
  if (!supplier || fields.installments.length === 0) return false
  return fields.installments.every((item) =>
    validIsoDate(item.dueDate.trim()) && parseEditableAmount(item.amount) !== null,
  )
}

function internalInstallmentId(index: number, count: number): string {
  return `${String(index + 1).padStart(2, '0')}/${String(count).padStart(2, '0')}`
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
      id: internalInstallmentId(index, fields.installments.length),
      dueDate: item.dueDate.trim(),
      amountCents: parseEditableAmount(item.amount)!,
      status: 'open',
      paidAt: null,
    })),
  }
}
