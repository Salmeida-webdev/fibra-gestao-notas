import { describe, expect, it } from 'vitest'
import { PDFDocument } from 'pdf-lib'
import { isWithinProviderFileLimit, splitPdfIntoChunks } from './pdf-chunking'

const testLimits = { maxPagesPerRequest: 2, maxBytesPerRequest: 10_000_000 }

describe('splitPdfIntoChunks', () => {
  it('splits a synthetic five-page PDF into page-preserving chunks of two', async () => {
    const source = await PDFDocument.create()
    for (let index = 0; index < 5; index += 1) source.addPage()
    const chunks = await splitPdfIntoChunks(await source.save(), testLimits)

    expect(chunks.map((chunk) => [chunk.firstPage, chunk.lastPage])).toEqual([[1, 2], [3, 4], [5, 5]])
    const pageCounts = await Promise.all(chunks.map(async (chunk) => (await PDFDocument.load(chunk.bytes)).getPageCount()))
    expect(pageCounts).toEqual([2, 2, 1])
  })

  it('rejects invalid provider limits before reading a PDF', async () => {
    await expect(splitPdfIntoChunks(new Uint8Array(), { ...testLimits, maxPagesPerRequest: 0 }))
      .rejects.toThrow('inteiro positivo')
  })

  it('subdivides a chunk when its serialized size exceeds the configured byte limit', async () => {
    const source = await PDFDocument.create()
    for (let index = 0; index < 5; index += 1) source.addPage()
    const chunks = await splitPdfIntoChunks(await source.save(), {
      maxPagesPerRequest: 2,
      maxBytesPerRequest: 590,
    })

    expect(chunks.map((chunk) => [chunk.firstPage, chunk.lastPage])).toEqual([[1, 1], [2, 2], [3, 3], [4, 4], [5, 5]])
    expect(chunks.every((chunk) => chunk.bytes.byteLength <= 590)).toBe(true)
  })

  it('checks the configured provider file-size limit explicitly', () => {
    expect(isWithinProviderFileLimit({ firstPage: 1, lastPage: 1, bytes: new Uint8Array(100) }, testLimits)).toBe(true)
    expect(isWithinProviderFileLimit({ firstPage: 1, lastPage: 1, bytes: new Uint8Array(10_000_001) }, testLimits)).toBe(false)
  })
})

