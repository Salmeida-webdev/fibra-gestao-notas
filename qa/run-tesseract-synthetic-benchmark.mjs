import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createWorker } from 'tesseract.js'

const root = path.dirname(fileURLToPath(import.meta.url))
const modelPath = path.resolve(root, '..', 'node_modules', '@tesseract.js-data', 'por', '4.0.0_best_int')
const cases = [
  {
    id: 'invoice',
    image: 'fixtures/synthetic-invoice-benchmark-pt.png',
    fields: {
      supplier: /fornecedor/,
      document_number_exact: /ft-syn-2026-0042/,
      purchase_order: /ped-syn-042/,
      issue_date: /data de emissao/,
      due_date: /data de vencimento/,
      amount: /1\.234,56/,
    },
  },
  {
    id: 'boleto',
    image: 'fixtures/synthetic-boleto-pt.png',
    fields: {
      beneficiary: /beneficiario/,
      document_number_exact: /ft-syn-2026-0042/,
      our_number_label: /nosso numero/,
      our_number_value: /demo-000042/,
      due_date: /vencimento/,
      amount: /1\.234,56/,
      purchase_order: /pedido/,
      digit_line_label: /linha digitavel sintetica/,
    },
  },
  {
    id: 'support',
    image: 'fixtures/synthetic-support-pt.png',
    fields: {
      support_class: /relatorio de medicao/,
      supplier: /fornecedor/,
      purchase_order: /ped-syn-042/,
      service_period: /periodo/,
      measured_amount: /valor medido/,
      not_a_charge: /nao e uma cobranca/,
      do_not_create_obligation: /nao criar obrigacao financeira/,
    },
    guard: (text) => /nao e uma cobranca/.test(text) && !/valor a pagar|total a pagar|vencimento/.test(text),
  },
]

function normalize(text) {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR')
}

const worker = await createWorker('por', 1, {
  langPath: modelPath,
  cacheMethod: 'none',
  logger: () => undefined,
})

try {
  const summaries = []
  for (const testCase of cases) {
    const image = await readFile(path.join(root, testCase.image))
    const result = await worker.recognize(image)
    const recognized = normalize(result.data.text)
    const matchedFields = Object.entries(testCase.fields)
      .filter(([, pattern]) => pattern.test(recognized))
      .map(([field]) => field)
    const guardPassed = testCase.guard ? testCase.guard(recognized) : undefined
    summaries.push({
      id: testCase.id,
      fieldsFound: matchedFields.length,
      fieldsExpected: Object.keys(testCase.fields).length,
      missedFields: Object.keys(testCase.fields).filter((field) => !matchedFields.includes(field)),
      guardPassed,
    })
  }

  for (const summary of summaries) {
    const misses = summary.missedFields.length ? ` missed=${summary.missedFields.join(',')}` : ''
    const guard = summary.guardPassed === undefined ? '' : ` support_guard=${summary.guardPassed ? 'pass' : 'fail'}`
    console.log(`TESSERACT_SYNTHETIC case=${summary.id} fields=${summary.fieldsFound}/${summary.fieldsExpected}${misses}${guard}`)
  }

  const totalFound = summaries.reduce((sum, item) => sum + item.fieldsFound, 0)
  const totalExpected = summaries.reduce((sum, item) => sum + item.fieldsExpected, 0)
  console.log(`TESSERACT_SYNTHETIC total_fields=${totalFound}/${totalExpected} candidate_status=${totalFound === totalExpected && summaries.every((item) => item.guardPassed !== false) ? 'pass' : 'needs_improvement'}`)
} finally {
  await worker.terminate()
}
