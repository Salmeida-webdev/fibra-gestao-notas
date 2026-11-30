import { describe, expect, it } from 'vitest'
import { candidateToReviewDraft, groupLlamaPages, type LlamaPageExtraction } from './llama-adapter'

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

  it('preserves multiple linked installments when their amounts add up to the title total', () => {
    const ref = { kind: 'document_number' as const, value: 'DOC-SINT-100', explicitly_labelled: true, legible: true, unique_on_page: true }
    const result = groupLlamaPages({ documentId: 'doc-synthetic', pages: [title,
      { page_number: 2, role: 'payment_slip', total_amount: '50,00', due_date: '2026-10-15', linked_reference: ref },
      { page_number: 3, role: 'payment_slip', total_amount: '75,00', due_date: '2026-11-15', linked_reference: ref },
    ] })
    expect(result.candidates[0].installments.map((item) => item.amount_cents)).toEqual([5000, 7500])
    expect(result.candidates[0].installments.map((item) => item.due_date)).toEqual(['2026-10-15', '2026-11-15'])
  })

  it('does not silently replace a total with conflicting linked slip amounts', () => {
    const ref = { kind: 'document_number' as const, value: 'DOC-SINT-100', explicitly_labelled: true, legible: true, unique_on_page: true }
    const result = groupLlamaPages({ documentId: 'doc-synthetic', pages: [title,
      { page_number: 2, role: 'payment_slip', total_amount: '50,00', due_date: '2026-10-15', linked_reference: ref },
      { page_number: 3, role: 'payment_slip', total_amount: '50,00', due_date: '2026-11-15', linked_reference: ref },
    ] })
    expect(result.candidates[0].warnings).toContain('LINKED_SLIP_INSTALLMENTS_NEED_REVIEW')
    expect(result.candidates[0].installments[0].due_date).toBeNull()
  })

  it('does not combine a due date and amount from conflicting documents', () => {
    const result = groupLlamaPages({ documentId: 'doc-synthetic', pages: [title, {
      page_number: 2, role: 'payment_slip', total_amount: '50,00', due_date: '2026-10-15',
      linked_reference: { kind: 'document_number', value: 'DOC-SINT-100', explicitly_labelled: true, legible: true, unique_on_page: true },
    }] })
    expect(result.candidates[0].installments[0]).toMatchObject({ amount_cents: 12500, due_date: null })
    expect(result.candidates[0].warnings).toContain('LINKED_SLIP_INSTALLMENTS_NEED_REVIEW')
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

  it('clearly marks a local OCR total as a suggestion that needs human review', () => {
    const result = groupLlamaPages({ documentId: 'doc-synthetic', pages: [{
      page_number: 1,
      role: 'financial_title',
      document_kind: 'nfse',
      supplier: 'Empresa sintética',
      due_date: '2026-11-30',
      total_amount: '123,45',
      total_amount_source: 'local_tesseract_explicit_document_total',
    }] })
    const candidate = result.candidates[0]

    expect(candidate.total_cents).toBe(12345)
    expect(candidate.status).toBe('review_required')
    expect(candidate.warnings).toContain('TOTAL_SUGGESTED_BY_LOCAL_OCR')
    expect(candidateToReviewDraft('sintetico.pdf', 'doc-synthetic', candidate, 0).issue)
      .toMatch(/OCR local.*rótulo explícito.*Confira o documento/i)
  })
})
