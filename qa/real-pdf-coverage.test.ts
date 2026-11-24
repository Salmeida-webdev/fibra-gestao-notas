// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { reconcileOcrPages } from '../src/domain/ocr-page-coverage'

const directory = process.env.FIBRA_QA_PDF_DIR
describe.skipIf(!directory)('page preservation for authorized PDF samples', () => {
  it.each([
    ['NOTAS 25_09_2026.pdf', 8],
    ['09_10_2026.pdf', 7],
    ['15_09_2026.pdf', 14],
    ['16_10_2026.pdf', 5],
  ])('keeps omitted page visible for sample %s', async (file, expectedCount) => {
    const pdf = await PDFDocument.load(await readFile(join(directory!, file)))
    expect(pdf.getPageCount()).toBe(expectedCount)
    const simulatedProvider = Array.from({ length: expectedCount - 1 }, (_, index) => ({
      page_number: index + 1, role: 'unknown' as const,
    }))
    const reconciled = reconcileOcrPages(simulatedProvider, pdf.getPageCount())
    expect(reconciled).toHaveLength(expectedCount)
    expect(reconciled.at(-1)).toMatchObject({ page_number: expectedCount, role: 'unknown' })
  })
})
