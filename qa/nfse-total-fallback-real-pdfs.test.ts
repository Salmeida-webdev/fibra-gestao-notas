// @vitest-environment node
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createWorker } from 'tesseract.js'
import { describe, expect, it } from 'vitest'
import { detectNfseNetAmountFromTsv } from '../src/domain/nfse-total-fallback'

const imageDirectory = process.env.FIBRA_QA_IMAGES
const modelDirectory = join(process.cwd(), 'node_modules', '@tesseract.js-data', 'por', '4.0.0_best_int')

describe.skipIf(!imageDirectory)('NFS-e local fallback against private PDF page renders', () => {
  it('finds the visually adjudicated missing total and no other page candidate', async () => {
    const images = (await readdir(imageDirectory!))
      .filter((file) => /^pdf[1-4]_p\d+\.png$/.test(file))
      .sort()
    expect(images).toHaveLength(34)

    const worker = await createWorker('por', 1, {
      langPath: modelDirectory,
      cacheMethod: 'none',
      logger: () => undefined,
    })
    const candidatePages: string[] = []

    try {
      await worker.setParameters({ tessedit_pageseg_mode: '3' })
      for (const image of images) {
        const { data } = await worker.recognize(await readFile(join(imageDirectory!, image)), {}, { text: true, tsv: true })
        if (detectNfseNetAmountFromTsv(data.tsv ?? '')) candidatePages.push(image)
      }
    } finally {
      await worker.terminate()
    }

    expect(candidatePages).toEqual(['pdf2_p02.png'])
  }, 180_000)
})

