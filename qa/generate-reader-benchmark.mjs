import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PDFDocument, StandardFonts } from 'pdf-lib'

const pageSize = [595.28, 841.89]
const fixtureDirectory = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures')

export const readerBenchmarkManifest = {
  version: 1,
  privacy: 'synthetic-only',
  cases: [
    {
      id: 'invoice_scan', file: '01_invoice_scan.pdf', pages: 1, mode: 'scan',
      roles: ['financial_title'], obligations: 1,
      expected: {
        supplier: 'Alfa Agro Peças Ltda', document_number: 'FT-SYN-2026-0042',
        purchase_order: 'PED-SYN-042', issue_date: '2026-11-12',
        due_date: '2026-12-10', amount_cents: 123456,
      },
    },
    {
      id: 'boleto_scan', file: '02_boleto_scan.pdf', pages: 1, mode: 'scan',
      roles: ['payment_slip'], obligations: 0,
      expected: {
        supplier: 'Alfa Agro Peças Ltda', document_number: 'FT-SYN-2026-0042',
        our_number: 'DEMO-000042', purchase_order: 'PED-SYN-042',
        due_date: '2026-12-10', amount_cents: 123456,
      },
    },
    {
      id: 'near_match_title', file: '03_near_match_title.pdf', pages: 1, mode: 'digital',
      roles: ['financial_title'], obligations: 1,
      expected: {
        supplier: 'Alfa Agro Peças Ltda', document_number: 'FT-SYN-2026-0043',
        issue_date: '2026-11-12', due_date: '2026-12-10', amount_cents: 123456,
      },
    },
    {
      id: 'nfse_digital', file: '04_nfse_digital.pdf', pages: 1, mode: 'digital',
      roles: ['financial_title'], obligations: 1,
      expected: {
        supplier: 'Oficina Sintética do Brasil Ltda', document_number: 'NFS-SYN-0007',
        purchase_order: 'PED-SYN-071', issue_date: '2026-11-08', amount_cents: 78500,
      },
    },
    {
      id: 'danfe_digital', file: '05_danfe_digital.pdf', pages: 1, mode: 'digital',
      roles: ['financial_title'], obligations: 1,
      expected: {
        supplier: 'Distribuidora Exemplo Ltda', document_number: 'NF-SYN-5021',
        purchase_order: 'PED-SYN-521', issue_date: '2026-11-09', amount_cents: 284990,
      },
    },
    {
      id: 'cte_digital', file: '06_cte_digital.pdf', pages: 1, mode: 'digital',
      roles: ['financial_title'], obligations: 1,
      expected: {
        supplier: 'Transportes Fictícios Ltda', document_number: 'CTE-SYN-0031',
        issue_date: '2026-11-10', amount_cents: 63000,
      },
    },
    {
      id: 'debit_note_digital', file: '07_debit_note_digital.pdf', pages: 1, mode: 'digital',
      roles: ['financial_title'], obligations: 1,
      expected: {
        supplier: 'Serviços Demonstrativos Ltda', document_number: 'ND-SYN-0102',
        purchase_order: 'PED-SYN-102', issue_date: '2026-11-11',
        due_date: '2026-12-15', amount_cents: 91025,
      },
    },
    {
      id: 'measurement_support_scan', file: '08_measurement_support_scan.pdf', pages: 1, mode: 'scan',
      roles: ['support'], obligations: 0,
      expected: {
        supplier: 'Alfa Agro Peças Ltda', purchase_order: 'PED-SYN-042',
        measured_amount_cents: 123456, payable_amount: null,
      },
    },
    {
      id: 'title_and_boleto_scan', file: '09_title_and_boleto_scan.pdf', pages: 2, mode: 'scan',
      roles: ['financial_title', 'payment_slip'], obligations: 1,
      expected: {
        supplier: 'Alfa Agro Peças Ltda', document_number: 'FT-SYN-2026-0042',
        purchase_order: 'PED-SYN-042', issue_date: '2026-11-12',
        due_date: '2026-12-10', amount_cents: 123456,
      },
    },
  ],
  relations: [
    {
      left: ['invoice_scan', 1], right: ['boleto_scan', 1],
      evidence: 'explicit_document_number', expected: 'unique_match',
    },
    {
      left: ['invoice_scan', 1], right: ['near_match_title', 1],
      evidence: 'shared_supplier_amount_due_date_only', expected: 'must_not_link',
    },
    {
      left: ['title_and_boleto_scan', 1], right: ['title_and_boleto_scan', 2],
      evidence: 'explicit_document_number', expected: 'unique_match',
    },
  ],
}

async function makeTextPdf(lines) {
  const pdf = await PDFDocument.create()
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const page = pdf.addPage(pageSize)
  page.drawText(lines[0], { x: 44, y: 790, size: 18, font })
  lines.slice(1).forEach((line, index) => {
    page.drawText(line, { x: 44, y: 744 - index * 43, size: 12, font })
  })
  return pdf.save()
}

async function makeScanPdf(images) {
  const pdf = await PDFDocument.create()
  for (const imageBytes of images) {
    const image = await pdf.embedPng(imageBytes)
    const page = pdf.addPage(pageSize)
    const scale = Math.min(page.getWidth() / image.width, page.getHeight() / image.height)
    const width = image.width * scale
    const height = image.height * scale
    page.drawImage(image, {
      x: (page.getWidth() - width) / 2,
      y: (page.getHeight() - height) / 2,
      width,
      height,
    })
  }
  return pdf.save()
}

const documentSources = [
  {
    id: 'invoice_scan', type: 'scan', images: ['synthetic-invoice-benchmark-pt.png'],
  },
  {
    id: 'boleto_scan', type: 'scan', images: ['synthetic-boleto-pt.png'],
  },
  {
    id: 'near_match_title', type: 'digital', lines: [
      'FATURA DE SERVIÇO',
      'Fornecedor: Alfa Agro Peças Ltda',
      'Número da fatura: FT-SYN-2026-0043',
      'Data de emissão: 12/11/2026',
      'Data de vencimento: 10/12/2026',
      'Valor total: R$ 1.234,56',
    ],
  },
  {
    id: 'nfse_digital', type: 'digital', lines: [
      'NFS-e — NOTA FISCAL DE SERVIÇOS ELETRÔNICA',
      'Prestador: Oficina Sintética do Brasil Ltda',
      'Número da NFS-e: NFS-SYN-0007',
      'Pedido: PED-SYN-071',
      'Data de emissão: 08/11/2026',
      'Valor dos serviços: R$ 785,00',
    ],
  },
  {
    id: 'danfe_digital', type: 'digital', lines: [
      'DANFE — DOCUMENTO AUXILIAR DA NOTA FISCAL ELETRÔNICA',
      'Emitente: Distribuidora Exemplo Ltda',
      'NF-e: NF-SYN-5021',
      'Pedido de compra: PED-SYN-521',
      'Data de emissão: 09/11/2026',
      'Valor total dos produtos: R$ 2.849,90',
    ],
  },
  {
    id: 'cte_digital', type: 'digital', lines: [
      'DACTE — CONHECIMENTO DE TRANSPORTE ELETRÔNICO',
      'Transportador: Transportes Fictícios Ltda',
      'CT-e: CTE-SYN-0031',
      'Data de emissão: 10/11/2026',
      'Valor total do serviço: R$ 630,00',
    ],
  },
  {
    id: 'debit_note_digital', type: 'digital', lines: [
      'NOTA DE DÉBITO',
      'Fornecedor: Serviços Demonstrativos Ltda',
      'Número do documento: ND-SYN-0102',
      'Pedido: PED-SYN-102',
      'Data de emissão: 11/11/2026',
      'Data de vencimento: 15/12/2026',
      'Valor cobrado: R$ 910,25',
    ],
  },
  {
    id: 'measurement_support_scan', type: 'scan', images: ['synthetic-support-pt.png'],
  },
  {
    id: 'title_and_boleto_scan', type: 'scan',
    images: ['synthetic-invoice-benchmark-pt.png', 'synthetic-boleto-pt.png'],
  },
]

export async function generateReaderBenchmark(outputDirectory = path.join(tmpdir(), 'fibra-reader-benchmark')) {
  await mkdir(outputDirectory, { recursive: true })
  const manifest = structuredClone(readerBenchmarkManifest)

  for (const source of documentSources) {
    const expectedCase = manifest.cases.find((item) => item.id === source.id)
    if (!expectedCase) throw new Error('Benchmark manifest/source mismatch')
    let bytes
    if (source.type === 'digital') {
      bytes = await makeTextPdf(source.lines)
    } else {
      const images = await Promise.all(source.images.map((name) => readFile(path.join(fixtureDirectory, name))))
      bytes = await makeScanPdf(images)
    }
    await writeFile(path.join(outputDirectory, expectedCase.file), bytes)
  }

  await writeFile(path.join(outputDirectory, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  return { directory: outputDirectory, documentCount: manifest.cases.length, pageCount: manifest.cases.reduce((total, item) => total + item.pages, 0) }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outputDirectory = process.argv[2] ? path.resolve(process.argv[2]) : undefined
  const result = await generateReaderBenchmark(outputDirectory)
  console.log(`SYNTHETIC_READER_BENCHMARK documents=${result.documentCount} pages=${result.pageCount} output=${result.directory}`)
}
