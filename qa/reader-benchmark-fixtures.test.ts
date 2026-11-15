// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { extractPdfTextPages } from '../src/domain/pdf-text-reader'
import { generateReaderBenchmark, readerBenchmarkManifest } from './generate-reader-benchmark.mjs'

describe('synthetic reader benchmark pack', () => {
  it('generates controlled digital, scanned, paired, near-match, and support cases', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'fibra-reader-benchmark-test-'))

    try {
      const generated = await generateReaderBenchmark(directory)
      expect(generated).toMatchObject({ documentCount: 9, pageCount: 10 })
      expect(readerBenchmarkManifest.privacy).toBe('synthetic-only')

      for (const testCase of readerBenchmarkManifest.cases) {
        const file = await readFile(path.join(directory, testCase.file))
        const pages = await extractPdfTextPages(file)
        expect(pages).toHaveLength(testCase.pages)
        expect(pages.every((page) => page.hasSearchableText)).toBe(testCase.mode === 'digital')
      }

      const support = readerBenchmarkManifest.cases.find((testCase) => testCase.id === 'measurement_support_scan')
      expect(support?.obligations).toBe(0)
      expect(support?.expected.payable_amount).toBeNull()
      expect(readerBenchmarkManifest.relations).toHaveLength(3)
      expect(readerBenchmarkManifest.relations[1]?.expected).toBe('must_not_link')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
