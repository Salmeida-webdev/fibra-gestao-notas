import { extractPdfTextPages } from './pdf-text-reader'
import { parseOrderAmountCents } from './order-import'

export interface ParsedPurchaseOrderPdf {
  orderNumber: string
  supplierName: string
  billingType: 'fibra' | 'direct' | null
  amountCents: number | null
  description: string | null
  source: 'pdf_text' | 'local_ocr'
  warnings: string[]
}

const clean = (value: string | undefined) => value?.replace(/\s+/g, ' ').trim() ?? ''

function capture(text: string, pattern: RegExp): string {
  return clean(text.match(pattern)?.[1])
}

function captureSupplierName(text: string): string {
  const lines = text.split(/\r?\n/).map(clean)
  const labelledValue = capture(text, /\bRaz[aã]o\s+Social\s*:\s*(.+?)\s+(?:Nome\s+Fantasia|Insc\.?\s*Estadual)\b/i)
  // PDF.js often flattens the text layer into a single logical line; use the
  // next printed field label as the boundary instead of taking the rest of it.
  if (lines.length === 1) return labelledValue
  const labelIndex = lines.findIndex((line) => /\bRaz[aã]o\s+Social\s*:/i.test(line))
  if (labelIndex >= 0) {
    const line = lines[labelIndex]
    if (/\bNome\s+Fantasia\s*:/i.test(line)) {
      const bounded = capture(line, /\bRaz[aã]o\s+Social\s*:\s*(.+?)\s+(?:Nome\s+Fantasia|Insc\.?\s*Estadual)\b/i)
      if (bounded) return bounded
    }
    const current = clean(line.slice(line.search(/\bRaz[aã]o\s+Social\s*:/i)).replace(/^\bRaz[aã]o\s+Social\s*:/i, ''))
    const previous = lines[labelIndex - 1] ?? ''
    // Some of Fibra's order forms wrap the supplier name across two rows:
    // the first part is printed above the "Razão Social" label and the last
    // part is printed beside it (e.g. AÇO-FER's "... PRODUTOS / SIDERURGICOS LTDA").
    if (current && previous && previous.length <= 100 && !/:|\b(?:CNPJ|DATA|PC\s*N[º°o.]?)\b/i.test(previous)
        && /^[\p{L}\p{M}\d&.,'’()\-/\s]+$/u.test(previous)
        && /[\p{L}]{3}/u.test(previous)) {
      return clean(`${previous} ${current}`)
    }
    if (current) return current
  }
  return labelledValue
}

export function parsePurchaseOrderText(text: string, source: ParsedPurchaseOrderPdf['source'] = 'pdf_text'): ParsedPurchaseOrderPdf {
  const flat = text.replace(/[\u00a0\t]+/g, ' ').replace(/\s+/g, ' ')
  const orderNumber = capture(flat, /\bPC\s*(?:N[º°o.]?\s*)?([A-Z0-9][A-Z0-9./-]{1,39})\b/i)
  const supplierName = captureSupplierName(text)
  const billingRecipient = capture(flat, /\bFaturamento\s*:\s*(.+?)\s+(?:CNPJ|CPF)\s*:/i)
  const billingNormalized = billingRecipient.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleUpperCase('pt-BR')
  const billingType = billingNormalized.includes('FIBRA ENGENHARIA') || billingNormalized.includes('08.588.859/0001-75')
    ? 'fibra'
    : billingRecipient ? 'direct' : null
  const rawAmount = capture(flat, /\bValor\s+Total(?:\s+Mensal)?\s*(?:=>|:)?\s*R?\$?\s*([\d.]+,\d{2})/i)
    || capture(flat, /\bTOTAL\s+GERAL\s*R?\$?\s*([\d.]+,\d{2})/i)
  const amountCents = rawAmount ? parseOrderAmountCents(rawAmount) : null
  const description = capture(flat, /\b(?:Descri[cç][aã]o\s+do\s+pedido|Objeto\s+do\s+pedido|Objeto|Descri[cç][aã]o)\s*:\s*(.{3,240}?)(?=\s+(?:Valor\s+Total|Faturamento\s*:|Fornecedor\s*:|Prazo\s*:|Condi[cç][aã]o\s+de\s+pagamento\s*:)|$)/i)
  const warnings: string[] = []
  if (!orderNumber) warnings.push('ORDER_NUMBER_NOT_DETECTED')
  if (!supplierName) warnings.push('SUPPLIER_NOT_DETECTED')
  if (!billingType) warnings.push('BILLING_TYPE_REQUIRES_REVIEW')
  if (!amountCents) warnings.push('ORDER_AMOUNT_NOT_DETECTED')
  return { orderNumber, supplierName, billingType, amountCents, description: description || null, source, warnings }
}

/** Reads text PDFs locally, then uses browser OCR for image-only orders. No document bytes leave the browser. */
export async function readPurchaseOrderPdf(file: File): Promise<ParsedPurchaseOrderPdf> {
  const pages = await extractPdfTextPages(file)
  const searchable = pages.map((page) => page.text).filter(Boolean)
  if (searchable.length) return parsePurchaseOrderText(searchable.join('\n'), 'pdf_text')
  if (typeof document === 'undefined') throw new Error('ORDER_PDF_OCR_REQUIRES_BROWSER')

  const assetBase = import.meta.env.BASE_URL
  const workerPath = `${assetBase}tesseract/worker.min.js`
  const corePath = `${assetBase}tesseract/tesseract-core-simd-lstm.wasm.js`
  const langPath = `${assetBase}tessdata/por/4.0.0_best_int`
  const [tesseract, pdfjs] = await Promise.all([
    import('tesseract.js'),
    import('pdfjs-dist/legacy/build/pdf.mjs'),
  ])
  const loading = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), useSystemFonts: true,
    verbosity: pdfjs.VerbosityLevel.ERRORS })
  const pdf = await loading.promise
  if (pdf.numPages > 40) {
    await loading.destroy()
    throw new Error('ORDER_PDF_PAGE_LIMIT_EXCEEDED')
  }
  let worker: Awaited<ReturnType<typeof tesseract.createWorker>> | null = null
  try {
    worker = await tesseract.createWorker('por', 1, { workerPath, corePath, langPath, cacheMethod: 'write', logger: () => undefined })
    await worker.setParameters({ tessedit_pageseg_mode: tesseract.PSM.AUTO })
    const ocrText: string[] = []
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber)
      const base = page.getViewport({ scale: 1 })
      const scale = Math.min(2, Math.sqrt(8_000_000 / (base.width * base.height)), 2800 / Math.max(base.width, base.height))
      const viewport = page.getViewport({ scale })
      const canvas = document.createElement('canvas')
      canvas.width = Math.ceil(viewport.width)
      canvas.height = Math.ceil(viewport.height)
      const context = canvas.getContext('2d')
      if (!context) throw new Error('ORDER_PDF_OCR_CANVAS_UNAVAILABLE')
      try {
        await page.render({ canvas, viewport }).promise
        const { data } = await worker.recognize(canvas)
        ocrText.push(data.text ?? '')
      } finally {
        canvas.width = 0
        canvas.height = 0
        page.cleanup()
      }
    }
    return parsePurchaseOrderText(ocrText.join('\n'), 'local_ocr')
  } finally {
    if (worker) await worker.terminate().catch(() => undefined)
    await loading.destroy().catch(() => undefined)
  }
}
