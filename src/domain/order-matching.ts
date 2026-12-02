export interface MatchableOrder {
  id: string
  order_number: string
  supplier_name: string
  billing_type: 'fibra' | 'direct'
  work_unit_id: string
}

function compact(value: string | null | undefined): string {
  return (value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR').replace(/[^a-z0-9]/g, '')
}

/** Match only an exact order number; duplicates need a unique supplier match. */
export function findUniquePurchaseOrderMatch(
  orderNumber: string | null | undefined,
  supplier: string | null | undefined,
  orders: MatchableOrder[],
): MatchableOrder | null {
  const reference = compact(orderNumber)
  if (!reference) return null
  const exact = orders.filter((order) => compact(order.order_number) === reference)
  if (exact.length === 1) return exact[0]
  if (exact.length < 2) return null
  const vendor = compact(supplier)
  if (vendor.length < 5) return null
  const bySupplier = exact.filter((order) => {
    const candidate = compact(order.supplier_name)
    return candidate.length >= 5 && (candidate.includes(vendor) || vendor.includes(candidate))
  })
  return bySupplier.length === 1 ? bySupplier[0] : null
}
