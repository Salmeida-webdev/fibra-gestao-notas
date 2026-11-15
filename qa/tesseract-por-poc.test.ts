// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createWorker } from 'tesseract.js'
import { describe, expect, it } from 'vitest'

const qaDirectory = dirname(fileURLToPath(import.meta.url))
const fixturePath = join(qaDirectory, 'fixtures', 'synthetic-scan-pt.png')
const portugueseDataPath = join(
  qaDirectory,
  '..',
  'node_modules',
  '@tesseract.js-data',
  'por',
  '4.0.0_best_int',
)

function normalize(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR')
}

describe('Tesseract.js OCR proof of concept', () => {
  it('recognizes the expected fields in a synthetic Portuguese scan', async () => {
    const image = await readFile(fixturePath)
    const worker = await createWorker('por', 1, {
      langPath: portugueseDataPath,
      cacheMethod: 'none',
      logger: () => undefined,
    })

    try {
      const { data } = await worker.recognize(image)
      const recognized = normalize(data.text)
      const fields = [
        /fornecedor/.test(recognized) && /alfa agro pecas/.test(recognized),
        /pedido/.test(recognized) && /po[- ]?2026[- ]?0042/.test(recognized),
        /emissao/.test(recognized) && /12\/11\/2026/.test(recognized),
        /vencimento/.test(recognized) && /10\/12\/2026/.test(recognized),
        /valor total/.test(recognized) && /1\.234,56/.test(recognized),
      ]

      expect(fields).toEqual([true, true, true, true, true])
    } finally {
      await worker.terminate()
    }
  }, 30_000)
})
