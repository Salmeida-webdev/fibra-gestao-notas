export interface PdfTextPage {
  pageNumber: number
  text: string
  textItemCount: number
  hasSearchableText: boolean
}

export interface PdfTextLayerSummary {
  pageCount: number
  pagesWithText: number
  pagesWithoutText: number
}

type PdfInput = Blob | ArrayBuffer | Uint8Array

async function inputBytes(input: PdfInput): Promise<Uint8Array> {
  if (input instanceof Uint8Array) return new Uint8Array(input)
  if (input instanceof ArrayBuffer) return new Uint8Array(input.slice(0))
  return new Uint8Array(await input.arrayBuffer())
}

/** Extracts only the PDF's existing text layer. Scanned pages remain explicitly unread. */
export async function extractPdfTextPages(input: PdfInput): Promise<PdfTextPage[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const loadingTask = pdfjs.getDocument({
    data: await inputBytes(input),
    useSystemFonts: true,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
  })

  try {
    const document = await loadingTask.promise
    const pages: PdfTextPage[] = []
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber)
      const content = await page.getTextContent()
      const textItems = content.items.filter((item): item is typeof item & { str: string } =>
        'str' in item && typeof item.str === 'string',
      )
      const text = textItems.map((item) => item.str).join(' ').replace(/\s+/g, ' ').trim()
      pages.push({
        pageNumber,
        text,
        textItemCount: textItems.length,
        hasSearchableText: text.length > 0,
      })
      page.cleanup()
    }
    return pages
  } finally {
    await loadingTask.destroy()
  }
}

export function summarizePdfTextPages(pages: PdfTextPage[]): PdfTextLayerSummary {
  const pagesWithText = pages.filter((page) => page.hasSearchableText).length
  return {
    pageCount: pages.length,
    pagesWithText,
    pagesWithoutText: pages.length - pagesWithText,
  }
}
