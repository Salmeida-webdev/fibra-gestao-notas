import type { LlamaPageExtraction } from './llama-adapter'

/** Never hide pages that a provider omitted, or assign an OCR result to the wrong page. */
export function reconcileOcrPages(pages: LlamaPageExtraction[], pageCount: number): LlamaPageExtraction[] {
  if (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > 500) throw new Error('OCR_PAGE_COUNT_INVALID')
  const byNumber = new Map<number, LlamaPageExtraction>()
  for (const page of pages) {
    const n = page.page_number
    if (!Number.isInteger(n) || n < 1 || n > pageCount || byNumber.has(n)) throw new Error('OCR_PAGE_ID_INVALID')
    byNumber.set(n, page)
  }
  return Array.from({ length: pageCount }, (_, i) => byNumber.get(i + 1) ?? {
    page_number: i + 1, role: 'unknown' as const, document_kind: 'unknown' as const, ocr_omitted: true,
  })
}
