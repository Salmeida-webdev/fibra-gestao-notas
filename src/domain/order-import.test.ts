import { describe, expect, it } from 'vitest'
import { guessOrderColumns, parseOrderAmountCents, parseOrderCsv } from './order-import'

describe('order spreadsheet import', () => {
  it('parses a Brazilian semicolon CSV with quoted supplier names', () => {
    const sheet = parseOrderCsv('Nº do pedido;Fornecedor;Valor previsto;Descrição\n"OC-10";"Aço; Cia";"R$ 1.234,50";Estrutura')
    expect(sheet.headers).toEqual(['Nº do pedido', 'Fornecedor', 'Valor previsto', 'Descrição'])
    expect(sheet.rows[0]).toEqual(['OC-10', 'Aço; Cia', 'R$ 1.234,50', 'Estrutura'])
  })

  it('maps common Portuguese spreadsheet headers', () => {
    expect(guessOrderColumns(['Número da ordem', 'Razão social', 'Valor total', 'Objeto'])).toEqual({
      orderNumber: 0, supplier: 1, amount: 2, description: 3,
    })
  })

  it('parses decimal strings and Excel numeric currency values as cents', () => {
    expect(parseOrderAmountCents('R$ 1.234,50')).toBe(123450)
    expect(parseOrderAmountCents(1234.5)).toBe(123450)
    expect(parseOrderAmountCents('')).toBeNull()
    expect(parseOrderAmountCents('-10,00')).toBeNull()
  })
})
