import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import App from './App'

const syntheticXml = `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc><NFe><infNFe><ide><nNF>NF-SINT-101</nNF><dhEmi>2026-11-10T12:00:00-03:00</dhEmi></ide>
<emit><xNome>Fornecedor Sintético</xNome></emit><det><prod><xPed>PED-SINT-20</xPed></prod></det>
<total><ICMSTot><vNF>249.90</vNF></ICMSTot></total><cobr><dup><nDup>01</nDup><dVenc>2026-12-02</dVenc><vDup>249.90</vDup></dup></cobr>
</infNFe></NFe></nfeProc>`

function syntheticFile(name: string, type: string, contents: string): File {
  const file = new File([contents], name, { type })
  Object.defineProperty(file, 'text', { value: () => Promise.resolve(contents) })
  return file
}

async function syntheticPdf(text?: string): Promise<File> {
  const document = await PDFDocument.create()
  const page = document.addPage([595, 842])
  if (text) {
    const font = await document.embedFont(StandardFonts.Helvetica)
    page.drawText(text, { x: 48, y: 760, size: 16, font })
  }
  const saved = await document.save()
  const pdfBuffer = new ArrayBuffer(saved.byteLength)
  new Uint8Array(pdfBuffer).set(saved)
  return new File([pdfBuffer], 'documento-sintetico.pdf', { type: 'application/pdf' })
}

describe('FIBRA dashboard preview', () => {
  it('renders financial metrics and opens the obligations list from the sidebar', async () => {
    const user = userEvent.setup()
    render(<App />)

    expect(screen.getByRole('heading', { name: /Bom dia, Glaucia/i })).toBeDefined()
    expect(screen.getByRole('region', { name: 'Indicadores financeiros' })).toBeDefined()
    await user.click(screen.getByRole('button', { name: 'Obrigações' }))
    expect(screen.getByRole('heading', { name: 'Obrigações' })).toBeDefined()
    expect(screen.getByText(/parcelas demonstrativas/)).toBeDefined()
  })

  it('reads a synthetic fiscal XML locally and lets the user confirm it into the session preview', async () => {
    const user = userEvent.setup()
    const { container } = render(<App />)
    await user.click(screen.getAllByRole('button', { name: 'Importar documentos' })[0])

    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')
    expect(fileInput).not.toBeNull()
    const file = syntheticFile('fiscal-sintetico.xml', 'text/xml', syntheticXml)
    await user.upload(fileInput!, file)
    await user.click(screen.getByRole('button', { name: /Analisar localmente/i }))

    expect(await screen.findByRole('heading', { name: 'Revisar leitura' })).toBeDefined()
    await user.click(screen.getByRole('button', { name: /fiscal-sintetico.xml/i }))
    expect((screen.getByLabelText('Fornecedor') as HTMLInputElement).value).toBe('Fornecedor Sintético')
    expect((screen.getByLabelText('Vencimento') as HTMLInputElement).value).toBe('2026-12-02')

    await user.click(screen.getByRole('button', { name: /Confirmar e incluir na prévia/i }))
    expect(await screen.findByText(/Obrigação adicionada à prévia desta sessão/i)).toBeDefined()
    await user.click(screen.getByRole('button', { name: 'Obrigações' }))
    expect(screen.getByText('Fornecedor Sintético')).toBeDefined()
    expect(screen.getByText('NF-SINT-101')).toBeDefined()
  })

  it('keeps every synthetic XML installment editable and creates all of them after confirmation', async () => {
    const user = userEvent.setup()
    const xmlWithTwoInstallments = syntheticXml.replace(
      '<nDup>01</nDup><dVenc>2026-12-02</dVenc><vDup>249.90</vDup>',
      '<nDup>01</nDup><dVenc>2026-12-02</dVenc><vDup>124.95</vDup></dup><dup><nDup>02</nDup><dVenc>2027-01-02</dVenc><vDup>124.95</vDup>',
    )
    const { container } = render(<App />)
    await user.click(screen.getAllByRole('button', { name: 'Importar documentos' })[0])
    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!
    await user.upload(fileInput, syntheticFile('parcelas-sinteticas.xml', 'text/xml', xmlWithTwoInstallments))
    await user.click(screen.getByRole('button', { name: /Analisar localmente/i }))
    await user.click(await screen.findByRole('button', { name: /parcelas-sinteticas.xml/i }))

    expect((screen.getByLabelText('Valor do vencimento 1') as HTMLInputElement).value).toBe('124.95')
    expect((screen.getByLabelText('Valor do vencimento 2') as HTMLInputElement).value).toBe('124.95')
    await user.click(screen.getByRole('button', { name: /Confirmar e incluir na prévia/i }))
    await user.click(screen.getByRole('button', { name: 'Obrigações' }))

    const importedRows = screen.getAllByRole('row').filter((row) => row.textContent?.includes('Fornecedor Sintético'))
    expect(importedRows).toHaveLength(2)
    expect(importedRows[0].textContent).not.toContain('01/02')
    expect(importedRows[1].textContent).not.toContain('02/02')
  })

  it('imports several XML files in one batch, auto-advances, and previews them together for Excel', async () => {
    const user = userEvent.setup()
    const firstXml = syntheticXml
      .replace('NF-SINT-101', 'NF-SINT-201')
      .replace('Fornecedor Sintético', 'Fornecedor Lote A')
      .replace('PED-SINT-20', 'PED-LOTE-A')
    const secondXml = syntheticXml
      .replace('NF-SINT-101', 'NF-SINT-202')
      .replace('Fornecedor Sintético', 'Fornecedor Lote B')
      .replace('PED-SINT-20', 'PED-LOTE-B')
    const { container } = render(<App />)
    await user.click(screen.getAllByRole('button', { name: 'Importar documentos' })[0])
    expect(screen.getByText(/segure Ctrl para selecionar vários arquivos/i)).toBeDefined()
    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!
    await user.upload(fileInput, [
      syntheticFile('lote-a.xml', 'text/xml', firstXml),
      syntheticFile('lote-b.xml', 'text/xml', secondXml),
    ])
    await user.click(screen.getByRole('button', { name: /Analisar localmente/i }))

    expect(await screen.findByRole('heading', { name: 'Revisar leitura' })).toBeDefined()
    await user.click(screen.getByRole('button', { name: /lote-a.xml/i }))
    expect((screen.getByLabelText('Valor total da NF') as HTMLInputElement).value).toBe('249.90')
    expect(screen.queryByLabelText(/Identificação/)).toBeNull()

    await user.click(screen.getByRole('button', { name: /Confirmar e incluir na prévia/i }))
    expect(await screen.findByDisplayValue('NF-SINT-202')).toBeDefined()
    expect((screen.getByLabelText('Valor total da NF') as HTMLInputElement).value).toBe('249.90')
    await user.click(screen.getByRole('button', { name: /Confirmar e incluir na prévia/i }))

    await user.click(screen.getByRole('button', { name: 'Relatórios e Excel' }))
    const preview = await screen.findByRole('table', { name: 'Prévia das linhas da exportação' })
    expect(preview.textContent).toContain('Fornecedor Lote A')
    expect(preview.textContent).toContain('Fornecedor Lote B')
    expect(screen.getByRole('button', { name: /Baixar Excel ·/ })).toBeDefined()
  })

  it('lets the reviewer exclude a non-accountable file without creating an obligation', async () => {
    const user = userEvent.setup()
    const firstXml = syntheticXml.replace('NF-SINT-101', 'NF-SINT-SUP').replace('Fornecedor Sintético', 'Informação de Fornecedor')
    const secondXml = syntheticXml.replace('NF-SINT-101', 'NF-SINT-202').replace('Fornecedor Sintético', 'Fornecedor Contábil')
    const { container } = render(<App />)
    await user.click(screen.getAllByRole('button', { name: 'Importar documentos' })[0])
    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!
    await user.upload(fileInput, [
      syntheticFile('informacao-fornecedor.xml', 'text/xml', firstXml),
      syntheticFile('nota-contabil.xml', 'text/xml', secondXml),
    ])
    await user.click(screen.getByRole('button', { name: /Analisar localmente/i }))
    await screen.findByRole('heading', { name: 'Revisar leitura' })

    await user.click(screen.getAllByRole('button', { name: 'Retirar item da contabilização' })[0])
    expect(screen.getByRole('alertdialog', { name: 'Não contabilizar este item?' })).toBeDefined()
    await user.click(screen.getByRole('button', { name: 'Retirar da fila' }))

    expect(screen.queryByRole('button', { name: /informacao-fornecedor\.xml/i })).toBeNull()
    expect((await screen.findByLabelText('Fornecedor') as HTMLInputElement).value).toBe('Fornecedor Contábil')
    expect(screen.queryByRole('button', { name: /Confirmar e incluir na prévia/i })).not.toBeNull()
  })

  it('analyzes a synthetic scanned-style PDF locally and marks the page for OCR', async () => {
    const user = userEvent.setup()
    const { container } = render(<App />)
    await user.click(screen.getAllByRole('button', { name: 'Importar documentos' })[0])
    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!
    await user.upload(fileInput, await syntheticPdf())
    await user.click(screen.getByRole('button', { name: /Analisar localmente/i }))

    expect((await screen.findByRole('status')).textContent).toMatch(/sem texto pesquisável; OCR ainda não está ativo na prévia/i)
    expect(screen.getByText('Sem texto pesquisável · OCR pendente')).toBeDefined()
    expect(screen.getByText(/1 pág\. · 0 com texto · 1 sem texto/)).toBeDefined()
  })

  it('detects searchable text in a synthetic PDF without claiming OCR or field extraction', async () => {
    const user = userEvent.setup()
    const { container } = render(<App />)
    await user.click(screen.getAllByRole('button', { name: 'Importar documentos' })[0])
    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!
    await user.upload(fileInput, await syntheticPdf('Synthetic supplier, due date 2027-01-15, total 1234.50'))
    await user.click(screen.getByRole('button', { name: /Analisar localmente/i }))

    expect((await screen.findByRole('status')).textContent).toMatch(/1 página com texto selecionável e 0 sem texto pesquisável/i)
    expect(screen.getByText('Texto pesquisável · campos pendentes')).toBeDefined()
  })
  it('keeps the order number optional and offers a direct path to Excel after confirmation', async () => {
    const user = userEvent.setup()
    const { container } = render(<App />)
    await user.click(screen.getAllByRole('button', { name: 'Importar documentos' })[0])
    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!
    const xmlWithoutOrder = syntheticXml.replace('<xPed>PED-SINT-20</xPed>', '')
    await user.upload(fileInput, syntheticFile('sem-pedido-sintetico.xml', 'text/xml', xmlWithoutOrder))
    await user.click(screen.getByRole('button', { name: /Analisar localmente/i }))
    await user.click(await screen.findByRole('button', { name: /sem-pedido-sintetico.xml/i }))

    const orderInput = screen.getByLabelText('Número do pedido')
    expect((orderInput as HTMLInputElement).value).toBe('')
    expect(orderInput.closest('label')?.className).toContain('field-optional')
    expect((screen.getByRole('button', { name: /Confirmar e incluir na prévia/i }) as HTMLButtonElement).disabled).toBe(false)

    await user.click(screen.getByRole('button', { name: /Confirmar e incluir na prévia/i }))
    expect(await screen.findByText('Obrigação confirmada')).toBeDefined()
    await user.click(screen.getByRole('button', { name: 'Excel das confirmadas' }))
    expect(await screen.findByRole('heading', { name: 'Relatórios e Excel' })).toBeDefined()
  })

  it('allows the reviewer to enter only a missing total while keeping due date as required', async () => {
    const user = userEvent.setup()
    const { container } = render(<App />)
    await user.click(screen.getAllByRole('button', { name: 'Importar documentos' })[0])
    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!
    const xmlWithoutAmounts = syntheticXml
      .replace('<vNF>249.90</vNF>', '')
      .replace('<vDup>249.90</vDup>', '')
    await user.upload(fileInput, syntheticFile('total-a-conferir.xml', 'text/xml', xmlWithoutAmounts))
    await user.click(screen.getByRole('button', { name: /Analisar localmente/i }))
    await user.click(await screen.findByRole('button', { name: /total-a-conferir.xml/i }))

    expect((screen.getByLabelText('Vencimento') as HTMLInputElement).value).toBe('2026-12-02')
    expect(screen.queryByLabelText(/Identificação|Parcela/i)).toBeNull()
    const confirmButton = screen.getByRole('button', { name: /Confirmar e incluir na prévia/i }) as HTMLButtonElement
    expect(confirmButton.disabled).toBe(true)

    await user.type(screen.getByLabelText('Valor total da NF'), '249,90')
    expect(confirmButton.disabled).toBe(false)
    await user.click(confirmButton)
    expect(await screen.findByText(/Obrigação adicionada à prévia desta sessão/i)).toBeDefined()
  })

})
