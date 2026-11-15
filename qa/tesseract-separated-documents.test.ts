// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createWorker } from 'tesseract.js'
import { describe, expect, it } from 'vitest'
import { groupDocumentPages } from '../src/domain/document-grouping'
import type { ExplicitReference, PageCandidate } from '../src/domain/types'

const qaDirectory = dirname(fileURLToPath(import.meta.url))
const modelDirectory = join(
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
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .toLocaleLowerCase('pt-BR')
}

function occurrences(value: string, token: string): number {
  return token ? value.split(token).length - 1 : 0
}

function labelledReference(
  text: string,
  kind: ExplicitReference['kind'],
  label: RegExp,
  expectedToken: string,
): ExplicitReference | undefined {
  const matches = occurrences(text, expectedToken)
  if (!label.test(text) || matches !== 1) return undefined

  return {
    kind,
    value: expectedToken,
    explicitlyLabelled: true,
    legible: true,
    uniqueOnPage: true,
  }
}

function page(id: string, role: PageCandidate['role'], overrides: Partial<PageCandidate> = {}): PageCandidate {
  return { id, pageNumber: 1, role, ...overrides }
}

describe('OCR and grouping for separately scanned documents', () => {
  it('links a separate title and boleto by a unique labelled reference, while keeping support non-payable and a near-match separate', async () => {
    const worker = await createWorker('por', 1, {
      langPath: modelDirectory,
      cacheMethod: 'none',
      logger: () => undefined,
    })

    try {
      const [titleImage, boletoImage, supportImage] = await Promise.all([
        readFile(join(qaDirectory, 'fixtures', 'synthetic-invoice-benchmark-pt.png')),
        readFile(join(qaDirectory, 'fixtures', 'synthetic-boleto-pt.png')),
        readFile(join(qaDirectory, 'fixtures', 'synthetic-support-pt.png')),
      ])
      const [titleResult, boletoResult, supportResult] = await Promise.all([
        worker.recognize(titleImage),
        worker.recognize(boletoImage),
        worker.recognize(supportImage),
      ])

      // Keep recognized content in memory. The test reports only structural outcomes.
      const titleText = normalize(titleResult.data.text)
      const boletoText = normalize(boletoResult.data.text)
      const supportText = normalize(supportResult.data.text)
      const orderLabel = /pedido/.test(titleText)
      const boletoOrderLabel = /pedido/.test(boletoText)
      const supportLabel = /relatoriodemedicao/.test(supportText)
      const titleOrderReference = orderLabel
        ? labelledReference(titleText, 'order_reference', /pedido/, 'pedsyn042')
        : undefined
      const boletoOrderReference = boletoOrderLabel
        ? labelledReference(boletoText, 'order_reference', /pedido/, 'pedsyn042')
        : undefined
      const supportOrderReference = supportLabel
        ? labelledReference(supportText, 'order_reference', /pedido/, 'pedsyn042')
        : undefined

      expect(titleOrderReference).toMatchObject({ explicitlyLabelled: true, legible: true, uniqueOnPage: true })
      expect(boletoOrderReference).toMatchObject({ explicitlyLabelled: true, legible: true, uniqueOnPage: true })
      expect(supportOrderReference).toMatchObject({ explicitlyLabelled: true, legible: true, uniqueOnPage: true })

      const result = groupDocumentPages([
        page('title-scan', 'financial_title', {
          orderReference: titleOrderReference,
          supplierFingerprint: 'synthetic-same-supplier',
          amountCents: 123456,
          dueDate: '2026-12-10',
        }),
        page('boleto-scan', 'payment_slip', {
          orderReference: boletoOrderReference,
          supplierFingerprint: 'synthetic-same-supplier',
          amountCents: 123456,
          dueDate: '2026-12-10',
        }),
        page('support-scan', 'support', {
          orderReference: supportOrderReference,
        }),
        page('near-match-title', 'financial_title', {
          documentNumber: {
            kind: 'document_number',
            value: 'ftsynth20260043',
            explicitlyLabelled: true,
            legible: true,
            uniqueOnPage: true,
          },
          supplierFingerprint: 'synthetic-same-supplier',
          amountCents: 123456,
          dueDate: '2026-12-10',
        }),
      ])

      const primary = result.groups.find((group) => group.titlePages.includes('title-scan'))
      const nearMatch = result.groups.find((group) => group.titlePages.includes('near-match-title'))

      expect(result.groups).toHaveLength(2)
      expect(primary?.paymentSlipPages).toEqual(['boleto-scan'])
      expect(primary?.supportPages).toEqual(['support-scan'])
      expect(nearMatch?.paymentSlipPages).toEqual([])
      expect(result.unlinkedPaymentSlips).toEqual([])
      expect(result.groups.flatMap((group) => group.supportPages)).toEqual(['support-scan'])
    } finally {
      await worker.terminate()
    }
  }, 60_000)
})
