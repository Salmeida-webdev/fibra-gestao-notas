import { describe, expect, it } from 'vitest'
import { groupLlamaPages, type LlamaPageExtraction } from './llama-adapter'

const title: LlamaPageExtraction = {
  page_number: 1,
  role: 'financial_title',
  document_kind: 'invoice',
  supplier: 'Empresa sintética',
  document_number: 'DOC-SINT-100',
  issue_date: '2026-10-01',
  total_amount: '125,00',
  confidence: 0.93,
  document_number_evidence: {
    value: 'DOC-SINT-100',
    explicitly_labelled: true,
    legible: true,
    unique_on_page: true,
  },
}

describe('groupLlamaPages', () => {
  it('links a boleto to a title only through one explicit, legible, unique document reference', () => {
    const boleto: LlamaPageExtraction = {
      page_number: 2,
      role: 'payment_slip',
      document_kind: 'payment_slip',
      due_date: '2026-10-15',
      total_amount: '125,00',
      linked_reference: {
        kind: 'document_number',
        value: 'DOC-SINT-100',
        explicitly_labelled: true,
        legible: true,
        unique_on_page: true,
      },
    }
    const result = groupLlamaPages({ documentId: 'doc-synthetic', pages: [title, boleto] })
    expect(result.candidates).toHaveLength(1)
    expect(result.candidates[0].source_pages.map((page) => page.page_number)).toEqual([1, 2])
    expect(result.candidates[0].installments).toEqual([{ installment_number: null, due_date: '2026-10-15', amount_cents: 12500 }])
  })

  it('does not link by matching supplier, amount, or adjacency without explicit evidence', () => {
    const boleto: LlamaPageExtraction = {
      page_number: 2,
      role: 'payment_slip',
      document_kind: 'payment_slip',
      supplier: 'Empresa sintética',
      due_date: '2026-10-15',
      total_amount: '125,00',
    }
    const result = groupLlamaPages({ documentId: 'doc-synthetic', pages: [title, boleto] })
    expect(result.candidates).toHaveLength(2)
    expect(result.candidates[0].source_pages).toHaveLength(1)
    expect(result.candidates[1].source_pages).toHaveLength(1)
  })

  it('does not create a payable candidate from a support page even when it contains a measurement amount', () => {
    const support: LlamaPageExtraction = {
      page_number: 2,
      role: 'support',
      total_amount: '900,00',
      supplier: 'Empresa sintética',
    }
    const result = groupLlamaPages({ documentId: 'doc-synthetic', pages: [support] })
    expect(result.candidates).toHaveLength(0)
  })

  it('rejects malformed calendar dates instead of presenting them as confirmed fields', () => {
    const invalid: LlamaPageExtraction = {
      page_number: 1,
      role: 'financial_title',
      document_kind: 'invoice',
      due_date: '2026-02-31',
      total_amount: '100,00',
    }
    const result = groupLlamaPages({ documentId: 'doc-synthetic', pages: [invalid] })
    expect(result.candidates[0].installments[0].due_date).toBeNull()
    expect(result.candidates[0].warnings).toContain('INSTALLMENT_FIELDS_NEED_REVIEW')
  })

  it('keeps absent fields absent instead of inventing installments or values', () => {
    const sparse: LlamaPageExtraction = {
      page_number: 1,
      role: 'financial_title',
      document_kind: 'nfe',
      supplier: 'Empresa sintética',
    }
    const result = groupLlamaPages({ documentId: 'doc-synthetic', pages: [sparse] })
    expect(result.candidates).toHaveLength(1)
    expect(result.candidates[0].total_cents).toBeNull()
    expect(result.candidates[0].installments).toEqual([])
    expect(result.candidates[0].warnings).toContain('INSTALLMENT_FIELDS_NEED_REVIEW')
  })
})
