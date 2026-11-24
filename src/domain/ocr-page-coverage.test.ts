import { describe, expect, it } from 'vitest'
import { reconcileOcrPages } from './ocr-page-coverage'
import { groupLlamaPages } from './llama-adapter'

describe('OCR page coverage', () => {
  it('preserves all pages and flags an omitted page for review', () => {
    expect(reconcileOcrPages([
      { page_number: 3, role: 'payment_slip' },
      { page_number: 1, role: 'financial_title' },
    ], 3)).toEqual([
      { page_number: 1, role: 'financial_title' },
      { page_number: 2, role: 'unknown', document_kind: 'unknown', ocr_omitted: true },
      { page_number: 3, role: 'payment_slip' },
    ])
  })

  it('rejects duplicated and out of range page numbers', () => {
    expect(() => reconcileOcrPages([{ page_number: 1, role: 'financial_title' }, { page_number: 1, role: 'payment_slip' }], 2)).toThrow('OCR_PAGE_ID_INVALID')
    expect(() => reconcileOcrPages([{ page_number: 3, role: 'payment_slip' }], 2)).toThrow('OCR_PAGE_ID_INVALID')
  })

  it('retains an omitted page as an independent review candidate', () => {
    const pages = reconcileOcrPages([{ page_number: 1, role: 'financial_title' }], 2)
    const result = groupLlamaPages({ documentId: 'sample', pages })
    expect(result.candidates).toHaveLength(2)
    expect(result.candidates[1].source_pages).toMatchObject([{ page_number: 2, role: 'unknown' }])
    expect(result.candidates[1].warnings).toContain('DOCUMENT_LINK_NEEDS_REVIEW')
    expect(result.candidates[1].warnings).toContain('OCR_PAGE_MISSING')
  })
})
