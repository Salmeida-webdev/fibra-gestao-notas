// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { groupLlamaPages, type LlamaPageExtraction } from '../src/domain/llama-adapter'
import { reconcileOcrPages } from '../src/domain/ocr-page-coverage'

const directory = process.env.FIBRA_QA_LLAMA_DIR
describe.skipIf(!directory)('replay of previously authorized LlamaExtract results', () => {
  it.each([
    ['resultado_25_09.json', 8],
    ['resultado_09_10.json', 7],
    ['resultado_15_09.json', 14],
    ['resultado_16_10.json', 5],
  ])('preserves the original page numbers in result %s', async (file, count) => {
    const payload = JSON.parse(await readFile(join(directory!, file), 'utf8')) as { data: { pages: LlamaPageExtraction[] } }
    const pages = reconcileOcrPages(payload.data.pages, count)
    const result = groupLlamaPages({ documentId: 'replay', pages })
    expect(result.pageResults.map(({ page }) => page.page_number)).toEqual(Array.from({ length: count }, (_, i) => i + 1))
    expect(result.candidates.every((candidate) => candidate.status === 'review_required')).toBe(true)
    expect(result.candidates.every((candidate) => candidate.source_pages.some((source) => source.role !== 'support'))).toBe(true)
  })

  it('replays explicit title and boleto references for the first sample', async () => {
    const payload = JSON.parse(await readFile(join(directory!, 'resultado_25_09.json'), 'utf8')) as { data: { pages: LlamaPageExtraction[] } }
    const result = groupLlamaPages({ documentId: 'replay', pages: payload.data.pages })
    const pageSets = result.candidates.map((candidate) => candidate.source_pages.map((page) => page.page_number))
    expect(pageSets).toContainEqual([2, 3])
    expect(pageSets).toContainEqual([5, 6])
    expect(pageSets).toContainEqual([7])
    expect(pageSets).toContainEqual([8])
  })
})
