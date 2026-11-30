import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LlamaPageExtraction } from './llama-adapter'

const tesseract = vi.hoisted(() => ({ createWorker: vi.fn() }))
const pdfjs = vi.hoisted(() => ({ getDocument: vi.fn() }))

vi.mock('tesseract.js', () => ({ PSM: { AUTO: '3' }, createWorker: tesseract.createWorker }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  VerbosityLevel: { ERRORS: 0 },
  getDocument: pdfjs.getDocument,
}))

import { recoverMissingNfseTotals } from './nfse-ocr-browser'

function amountLabelTsv() {
  const row = (text: string, top: number, left = 100, line = 2) =>
    ['5', '1', '1', '1', String(line), '1', String(left), String(top), '60', '10', '95', text].join('\t')
  return [
    row('VALOR', 100, 100, 1), row('LÍQUIDO', 100, 135, 1), row('DA', 100, 175, 1), row('NFS-e', 100, 195, 1),
    row('R$1.234,50', 115),
  ].join('\n')
}

describe('recoverMissingNfseTotals', () => {
  const page: LlamaPageExtraction = {
    page_number: 1, role: 'financial_title', document_kind: 'nfse', total_amount: null,
  }
  const createWorker = vi.fn()
  const terminate = vi.fn().mockResolvedValue(undefined)
  const setParameters = vi.fn().mockResolvedValue(undefined)
  const recognize = vi.fn().mockResolvedValue({ data: { tsv: amountLabelTsv() } })
  const pageCleanup = vi.fn()
  const pdfDestroy = vi.fn().mockResolvedValue(undefined)

  beforeEach(() => {
    vi.clearAllMocks()
    tesseract.createWorker.mockImplementation(createWorker)
    createWorker.mockResolvedValue({ setParameters, recognize, terminate })
    pdfjs.getDocument.mockReturnValue({
      promise: Promise.resolve({
        numPages: 1,
        getPage: vi.fn().mockResolvedValue({
          getViewport: () => ({ width: 1000, height: 1400 }),
          render: () => ({ promise: Promise.resolve(undefined) }),
          cleanup: pageCleanup,
        }),
      }),
      destroy: pdfDestroy,
    })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D)
  })

  it('fills only the missing total with a local OCR suggestion for human review', async () => {
    const file = new File(['private PDF bytes'], 'sample.pdf', { type: 'application/pdf' })
    const result = await recoverMissingNfseTotals(file, [page])

    expect(result[0]).toMatchObject({
      total_amount: '1.234,50',
      total_amount_source: 'local_tesseract_explicit_document_total',
    })
    expect(result[0]).not.toBe(page)
    expect(setParameters).toHaveBeenCalledOnce()
    expect(recognize).toHaveBeenCalledOnce()
    expect(terminate).toHaveBeenCalledOnce()
    expect(pdfDestroy).toHaveBeenCalledOnce()
    expect(pageCleanup).toHaveBeenCalledOnce()
  })

  it('supports invoice types and does not run OCR when there is already an amount', async () => {
    const image = new File(['image'], 'sample.png', { type: 'image/png' })
    const invoice = { ...page, document_kind: 'invoice' as const }
    expect(await recoverMissingNfseTotals(image, [page])).toBeDefined()
    expect(await recoverMissingNfseTotals(new File(['pdf'], 'sample.pdf', { type: 'application/pdf' }), [{ ...page, total_amount: '99,90' }])).toBeDefined()
    expect(await recoverMissingNfseTotals(new File(['pdf'], 'sample.pdf', { type: 'application/pdf' }), [invoice])).toMatchObject([{ total_amount: '1.234,50' }])
    expect(tesseract.createWorker).toHaveBeenCalledOnce()
  })
})

