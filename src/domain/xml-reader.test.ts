import { describe, expect, it } from 'vitest'
import { parseFiscalXml } from './xml-reader'

const nfeXml = `<?xml version="1.0"?>
<nfeProc xmlns="urn:synthetic:nfe">
  <NFe><infNFe>
    <ide><nNF>TESTE-001</nNF><dhEmi>2026-11-15T10:00:00-03:00</dhEmi></ide>
    <emit><xNome>FORNECEDOR FICTICIO</xNome></emit>
    <det><prod><xPed>PEDIDO-TESTE</xPed></prod></det>
    <total><ICMSTot><vNF>1234.50</vNF></ICMSTot></total>
    <cobr><dup><nDup>01</nDup><dVenc>2026-12-15</dVenc><vDup>1234.50</vDup></dup></cobr>
  </infNFe></NFe>
</nfeProc>`

describe('parseFiscalXml', () => {
  it('extracts synthetic NFe fields from XML tags without OCR', () => {
    const result = parseFiscalXml(nfeXml)
    expect(result.documentKind).toBe('nfe')
    expect(result.supplier.value).toBe('FORNECEDOR FICTICIO')
    expect(result.documentNumber.value).toBe('TESTE-001')
    expect(result.orderNumber.value).toBe('PEDIDO-TESTE')
    expect(result.issueDate.value).toBe('2026-11-15')
    expect(result.dueDate.value).toBe('2026-12-15')
    expect(result.totalCents.value).toBe(123450)
    expect(result.installments).toEqual([{ installmentNumber: '01', dueDate: '2026-12-15', amountCents: 123450 }])
  })

  it('does not invent fields absent from the XML', () => {
    const result = parseFiscalXml('<nfeProc><NFe><infNFe><emit><xNome>FICTICIO</xNome></emit></infNFe></NFe></nfeProc>')
    expect(result.supplier.state).toBe('present')
    expect(result.documentNumber.state).toBe('not_detected')
    expect(result.dueDate.state).toBe('not_detected')
    expect(result.totalCents.value).toBeNull()
    expect(result.warnings).toContain('DUE_DATE_NOT_DETECTED')
  })

  it('recognizes a synthetic CT-e without pretending it has a due date', () => {
    const result = parseFiscalXml('<cteProc><CTe><infCte><ide><nCT>CT-001</nCT></ide><emit><xNome>TRANSPORTADORA FICTICIA</xNome></emit><vPrest><vTPrest>88.90</vTPrest></vPrest></infCte></CTe></cteProc>')
    expect(result.documentKind).toBe('cte')
    expect(result.documentNumber.value).toBe('CT-001')
    expect(result.totalCents.value).toBe(8890)
    expect(result.dueDate.value).toBeNull()
  })
})

