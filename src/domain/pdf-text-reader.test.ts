// @vitest-environment node
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { extractPdfTextPages, summarizePdfTextPages } from './pdf-text-reader'

async function syntheticPdf(options: { textOnFirstPage?: string; includeBlankPage?: boolean }): Promise<Uint8Array> {
  const document = await PDFDocument.create()
  if (options.textOnFirstPage) {
    const page = document.addPage([595, 842])
    const font = await document.embedFont(StandardFonts.Helvetica)
    page.drawText(options.textOnFirstPage, { x: 48, y: 760, size: 16, font })
  }
  if (options.includeBlankPage) document.addPage([595, 842])
  return document.save()
}

describe('extractPdfTextPages', () => {
  it('extracts embedded text locally and reports page numbers without exposing content in summaries', async () => {
    const pdf = await syntheticPdf({ textOnFirstPage: 'Synthetic supplier, due date 2027-01-15, total 1234.50', includeBlankPage: true })
    const pages = await extractPdfTextPages(pdf)

    expect(pages).toHaveLength(2)
    expect(pages[0]).toMatchObject({ pageNumber: 1, hasSearchableText: true })
    expect(pages[0].text).toContain('Synthetic supplier')
    expect(pages[1]).toMatchObject({ pageNumber: 2, text: '', textItemCount: 0, hasSearchableText: false })
    expect(summarizePdfTextPages(pages)).toEqual({ pageCount: 2, pagesWithText: 1, pagesWithoutText: 1 })
  })

  it('marks a scanned-style PDF page with no embedded text for later OCR', async () => {
    const pdf = await syntheticPdf({ includeBlankPage: true })
    const pages = await extractPdfTextPages(pdf)

    expect(pages[0].hasSearchableText).toBe(false)
    expect(summarizePdfTextPages(pages).pagesWithoutText).toBe(1)
  })
})
