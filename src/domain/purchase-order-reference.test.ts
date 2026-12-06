import { describe, expect, it } from 'vitest'
import { extractInvoiceOrderReference } from './purchase-order-reference'

describe('invoice purchase-order reference', () => {
  it('reads clearly labeled Fibra purchase order references', () => {
    expect(extractInvoiceOrderReference('Pedido de Compra Nº 054-26')).toBe('054-26')
    expect(extractInvoiceOrderReference('Pedido Fibra: 006-26')).toBe('006-26')
    expect(extractInvoiceOrderReference('P.O HITACHI 7000278410 · PEDIDO FIBRA Nº 006-26- INDUSCABOS')).toBe('006-26')
    expect(extractInvoiceOrderReference('PC N° 054-26 - RO · Nota referente ao Pedido de Venda: 505668')).toBe('054-26')
  })

  it('ignores customer and manufacturer purchase-order identifiers', () => {
    expect(extractInvoiceOrderReference('Pedido do cliente: 99881 · P.O. HITACHI 03106')).toBeNull()
  })

  it('keeps conflicting references for human review', () => {
    expect(extractInvoiceOrderReference('Pedido Fibra: 054-26 · Pedido de Compra: 006-26')).toBeNull()
  })
})
