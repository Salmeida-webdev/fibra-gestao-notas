import { detectExplicitDocumentTotalFromTsv } from './nfse-total-fallback'
import type { LlamaPageExtraction } from './llama-adapter'

const ASSET_BASE_URL = import.meta.env.BASE_URL
const TESSERACT_WORKER_URL = `${ASSET_BASE_URL}tesseract/worker.min.js`
const TESSERACT_CORE_URL = `${ASSET_BASE_URL}tesseract/tesseract-core-simd-lstm.wasm.js`
const PORTUGUESE_DATA_URL = `${ASSET_BASE_URL}tessdata/por/4.0.0_best_int`

/**
 * Uses local browser OCR only to suggest missing totals with explicit labels.
 * The page image stays in the browser; only the validated amount is returned.
 */
export async function recoverMissingNfseTotals(
  file: File,
  pages: LlamaPageExtraction[],
): Promise<LlamaPageExtraction[]> {
  const targets = pages.filter((page) =>
    page.role === 'financial_title'
      && ['nfe', 'nfse', 'cte', 'invoice'].includes(page.document_kind ?? '')
      && !page.total_amount?.trim()
      && !page.installments?.some((installment) => installment.amount?.trim()),
  )
  if (!targets.length || file.type !== 'application/pdf' || typeof document === 'undefined') return pages

  let worker: Awaited<ReturnType<typeof import('tesseract.js')['createWorker']>> | null = null
  let loadingTask: ReturnType<typeof import('pdfjs-dist/legacy/build/pdf.mjs')['getDocument']> | null = null
  try {
    const [tesseract, pdfjs] = await Promise.all([
      import('tesseract.js'),
      import('pdfjs-dist/legacy/build/pdf.mjs'),
    ])
    loadingTask = pdfjs.getDocument({
      data: new Uint8Array(await file.arrayBuffer()),
      useSystemFonts: true,
      verbosity: pdfjs.VerbosityLevel.ERRORS,
    })
    const pdf = await loadingTask.promise
    worker = await tesseract.createWorker('por', 1, {
      workerPath: TESSERACT_WORKER_URL,
      corePath: TESSERACT_CORE_URL,
      langPath: PORTUGUESE_DATA_URL,
      cacheMethod: 'write',
      logger: () => undefined,
    })
    await worker.setParameters({ tessedit_pageseg_mode: tesseract.PSM.AUTO })

    const recovered = new Map<number, string>()
    for (const target of targets) {
      if (target.page_number > pdf.numPages) continue
      const page = await pdf.getPage(target.page_number)
      const baseViewport = page.getViewport({ scale: 1 })
      const pixelLimitScale = Math.sqrt(8_000_000 / (baseViewport.width * baseViewport.height))
      const maxSideScale = 2800 / Math.max(baseViewport.width, baseViewport.height)
      const viewport = page.getViewport({ scale: Math.min(2, pixelLimitScale, maxSideScale) })
      const canvas = document.createElement('canvas')
      canvas.width = Math.ceil(viewport.width)
      canvas.height = Math.ceil(viewport.height)
      const context = canvas.getContext('2d')
      if (!context) {
        page.cleanup()
        continue
      }
      try {
        await page.render({ canvas, viewport }).promise
        const { data } = await worker.recognize(canvas, {}, { text: true, tsv: true })
        const amount = detectExplicitDocumentTotalFromTsv(data.tsv ?? '')
        if (amount) recovered.set(target.page_number, amount)
      } finally {
        canvas.width = 0
        canvas.height = 0
        page.cleanup()
      }
    }

    if (!recovered.size) return pages
    return pages.map((page) => {
      const amount = recovered.get(page.page_number)
      return amount && !page.total_amount?.trim()
        ? { ...page, total_amount: amount, total_amount_source: 'local_tesseract_explicit_document_total' }
        : page
    })
  } catch {
    // This is a supplemental suggestion. Failure must leave the primary result unchanged.
    return pages
  } finally {
    if (worker) await worker.terminate().catch(() => undefined)
    await loadingTask?.destroy().catch(() => undefined)
  }
}
