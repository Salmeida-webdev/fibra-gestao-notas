import { describe, expect, it } from 'vitest'
import { editableFieldsFor, obligationFromReview, parseEditableAmount, reviewDraftFromXml } from './review-drafts'
import type { ReviewDraft, ReviewedFieldValues, XmlInvoiceExtraction } from './types'

const extraction: XmlInvoiceExtraction = {
  documentKind: 'nfe',
  supplier: { value: 'Fornecedor Sintético', state: 'present', confidence: 1, pageNumber: 1, source: 'xml' },
  documentNumber: { value: 'NF-SINT-10', state: 'present', confidence: 1, pageNumber: 1, source: 'xml' },
  orderNumber: { value: null, state: 'not_detected', confidence: null, pageNumber: null, source: null },
  issueDate: { value: '2026-03-10', state: 'present', confidence: 1, pageNumber: 1, source: 'xml' },
  dueDate: { value: '2026-04-10', state: 'present', confidence: 1, pageNumber: 1, source: 'xml' },
  totalCents: { value: 199900, state: 'present', confidence: 1, pageNumber: 1, source: 'xml' },
  installments: [],
  warnings: [],
}

const reviewed: ReviewedFieldValues = {
  supplier: 'Fornecedor Sintético',
  documentNumber: 'NF-SINT-10',
  orderNumber: '',
  issueDate: '2026-03-10',
  installments: [{ installmentNumber: '01', dueDate: '2026-04-10', amount: '1999.00' }],
}

describe('review drafts', () => {
  it('converts structured XML fields into a review item without auto-confirming it', () => {
    const draft = reviewDraftFromXml('fiscal.xml', extraction, 'draft-1')
    expect(draft.source).toBe('xml')
    expect(draft.supplier).toBe('Fornecedor Sintético')
    expect(draft.orderNumber).toBeNull()
    expect(draft.warnings).toEqual([])
  })

  it('accepts Brazilian decimal input and normal decimal input', () => {
    expect(parseEditableAmount('1.999,90')).toBe(199990)
    expect(parseEditableAmount('1999.90')).toBe(199990)
    expect(parseEditableAmount('0.01')).toBe(1)
    expect(parseEditableAmount('1.005')).toBeNull()
    expect(parseEditableAmount('0')).toBeNull()
    expect(parseEditableAmount('valor inválido')).toBeNull()
  })

  it('uses the document total as the single charge amount when the due row has no amount', () => {
    const draft: ReviewDraft = {
      id: 'single-missing-row-amount', fileName: 'nf-sintetica.xml', kindLabel: 'NF-e',
      issue: 'Confira os dados', supplier: 'Fornecedor Sintético', documentNumber: 'NF-SINT-20',
      orderNumber: null, issueDate: '2026-03-10', dueDate: '2026-04-10', amountCents: 345670,
      confidence: null, warnings: [], source: 'xml',
      installments: [{ installmentNumber: null, dueDate: null, amountCents: null }],
    }

    expect(editableFieldsFor(draft).installments).toEqual([
      { installmentNumber: '01', dueDate: '2026-04-10', amount: '3456.70' },
    ])
  })

  it('does not distribute a document total across multiple due rows', () => {
    const draft: ReviewDraft = {
      id: 'multiple-missing-row-amounts', fileName: 'nf-sintetica.xml', kindLabel: 'NF-e',
      issue: 'Confira os dados', supplier: 'Fornecedor Sintético', documentNumber: 'NF-SINT-21',
      orderNumber: null, issueDate: '2026-03-10', dueDate: '2026-04-10', amountCents: 345670,
      confidence: null, warnings: [], source: 'xml',
      installments: [
        { installmentNumber: null, dueDate: '2026-04-10', amountCents: null },
        { installmentNumber: null, dueDate: '2026-05-10', amountCents: null },
      ],
    }

    expect(editableFieldsFor(draft).installments.map((item) => item.amount)).toEqual(['', ''])
  })

  it('creates a confirmed obligation only when supplier, due date and positive amount are valid', () => {
    const obligation = obligationFromReview(reviewed, {
      id: 'obligation-1',
      createdAt: '2026-03-10T12:00:00.000Z',
    })
    expect(obligation?.installments).toHaveLength(1)
    expect(obligation?.installments[0].id).toBe('01/01')
    expect(obligation?.installments[0].amountCents).toBe(199900)
    expect(obligationFromReview({ ...reviewed, installments: [{ ...reviewed.installments[0], dueDate: '2026-02-31' }] }, {
      id: 'obligation-2',
      createdAt: '2026-03-10T12:00:00.000Z',
    })).toBeNull()
  })

  it('preserves each reviewed installment and derives a stable display label', () => {
    const obligation = obligationFromReview({
      ...reviewed,
      installments: [
        { installmentNumber: 'not-needed', dueDate: '2026-04-10', amount: '999,50' },
        { installmentNumber: 'not-needed', dueDate: '2026-05-10', amount: '1000,40' },
      ],
    }, { id: 'obligation-split', createdAt: '2026-03-10T12:00:00.000Z' })

    expect(obligation?.installments.map(({ id, dueDate, amountCents }) => ({ id, dueDate, amountCents }))).toEqual([
      { id: '01/02', dueDate: '2026-04-10', amountCents: 99950 },
      { id: '02/02', dueDate: '2026-05-10', amountCents: 100040 },
    ])
  })

  it('refuses to confirm when any installment is incomplete or duplicated', () => {
    expect(obligationFromReview({
      ...reviewed,
      installments: [
        { installmentNumber: '01', dueDate: '2026-04-10', amount: '1000.00' },
        { installmentNumber: '01', dueDate: '2026-05-10', amount: '' },
      ],
    }, { id: 'obligation-invalid', createdAt: '2026-03-10T12:00:00.000Z' })).toBeNull()
  })
})
