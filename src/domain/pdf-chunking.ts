import { PDFDocument } from 'pdf-lib'

export interface PdfAnalysisLimits {
  maxPagesPerRequest: number
  maxBytesPerRequest: number
}

export interface PdfChunk {
  firstPage: number
  lastPage: number
  bytes: Uint8Array
}

function validateLimits(limits: PdfAnalysisLimits): void {
  if (!Number.isInteger(limits.maxPagesPerRequest) || limits.maxPagesPerRequest < 1) {
    throw new RangeError('O limite de páginas deve ser um inteiro positivo.')
  }
  if (!Number.isInteger(limits.maxBytesPerRequest) || limits.maxBytesPerRequest < 1) {
    throw new RangeError('O limite de tamanho deve ser um inteiro positivo.')
  }
}

async function copyRange(source: PDFDocument, firstIndex: number, pageCount: number): Promise<Uint8Array> {
  const output = await PDFDocument.create()
  const indices = Array.from({ length: pageCount }, (_, offset) => firstIndex + offset)
  const copied = await output.copyPages(source, indices)
  copied.forEach((page) => output.addPage(page))
  return output.save()
}

/**
 * Splits a PDF into page-preserving pieces for a configured OCR provider.
 * Oversized multi-page pieces are subdivided; a single oversized page fails
 * explicitly instead of being sent beyond the provider's documented limit.
 */
export async function splitPdfIntoChunks(
  input: Uint8Array,
  limits: PdfAnalysisLimits,
): Promise<PdfChunk[]> {
  validateLimits(limits)
  const source = await PDFDocument.load(input, { ignoreEncryption: false })
  const chunks: PdfChunk[] = []

  const addRange = async (firstIndex: number, pageCount: number): Promise<void> => {
    const bytes = await copyRange(source, firstIndex, pageCount)
    if (bytes.byteLength <= limits.maxBytesPerRequest) {
      chunks.push({ firstPage: firstIndex + 1, lastPage: firstIndex + pageCount, bytes })
      return
    }
    if (pageCount === 1) {
      throw new RangeError(`A página ${firstIndex + 1} excede o limite de tamanho do provedor.`)
    }
    const leftCount = Math.floor(pageCount / 2)
    await addRange(firstIndex, leftCount)
    await addRange(firstIndex + leftCount, pageCount - leftCount)
  }

  for (let firstIndex = 0; firstIndex < source.getPageCount(); firstIndex += limits.maxPagesPerRequest) {
    const pageCount = Math.min(limits.maxPagesPerRequest, source.getPageCount() - firstIndex)
    await addRange(firstIndex, pageCount)
  }

  return chunks
}

export function isWithinProviderFileLimit(chunk: PdfChunk, limits: PdfAnalysisLimits): boolean {
  validateLimits(limits)
  return chunk.bytes.byteLength <= limits.maxBytesPerRequest
}
