const compact = (value: string) => value.normalize('NFKC').toLocaleUpperCase('pt-BR').replace(/[^\p{L}\p{N}]/gu, '')

/**
 * Finds a clearly labeled Fibra purchase-order reference in invoice text.
 * Generic customer references such as "Pedido do cliente" and manufacturer
 * P.O. codes are deliberately ignored to prevent an incorrect financial link.
 */
export function extractInvoiceOrderReference(text: string): string | null {
  const patterns = [
    /\bPedido\s+(?:de\s+)?Compra\s*(?:N[º°o.]?\s*)?(?:[:#-]\s*)?([A-Z0-9][A-Z0-9./-]{1,39})/giu,
    /\bPedido\s+(?:da?\s+)?Fibra\s*(?:N[º°o.]?\s*)?(?:[:#-]\s*)?([A-Z0-9][A-Z0-9./-]{1,39})/giu,
    /\bPedido\s+de\s+Faturamento\s*(?:N[º°o.]?\s*)?(?:[:#-]\s*)?([A-Z0-9][A-Z0-9./-]{1,39})/giu,
    /\bP\.?\s*C\.?\s*(?:N[º°o.]?\s*)?(?:[:#-]\s*)?([A-Z0-9][A-Z0-9./-]{1,39})/giu,
  ]
  const values = patterns.flatMap((pattern) => [...text.matchAll(pattern)]
    .map((match) => match[1].trim().replace(/[./-]+$/g, ''))
    .filter(Boolean))
  const unique = new Map(values.map((value) => [compact(value), value]))
  return unique.size === 1 ? [...unique.values()][0] : null
}
