import { describe, expect, it } from 'vitest'
import { findUniquePurchaseOrderMatch, type MatchableOrder } from './order-matching'

const orders: MatchableOrder[] = [
  { id: 'a', order_number: '054-26', supplier_name: 'AÇO-FER COMÉRCIO LTDA', billing_type: 'fibra', work_unit_id: 'obra-1' },
  { id: 'b', order_number: '054-26', supplier_name: 'Outro Fornecedor LTDA', billing_type: 'direct', work_unit_id: 'obra-2' },
]

describe('invoice to purchase order matching', () => {
  it('matches order numbers independent of punctuation and accent', () => {
    expect(findUniquePurchaseOrderMatch('05426', 'aco fer comercio', [orders[0]])?.id).toBe('a')
  })
  it('uses supplier to disambiguate repeated order numbers', () => {
    expect(findUniquePurchaseOrderMatch('054-26', 'Outro Fornecedor', orders)?.id).toBe('b')
  })
  it('does not guess when the number is ambiguous or missing', () => {
    expect(findUniquePurchaseOrderMatch('054-26', '', orders)).toBeNull()
    expect(findUniquePurchaseOrderMatch('', 'Aço-Fer', orders)).toBeNull()
  })
})
