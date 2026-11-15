/** Converts a monetary string to integer cents without floating-point rounding. */
export function parseMoneyCents(value: string, options: { allowNegative?: boolean } = {}): number | null {
  const normalized = value.trim().replace(/\s/g, '')
  if (!normalized || normalized.length > 40 || (normalized.match(/,/g)?.length ?? 0) > 1) return null

  const decimal = normalized.includes(',')
    ? normalized.replace(/\./g, '').replace(',', '.')
    : normalized
  const match = decimal.match(/^(-?)(\d+)(?:\.(\d{1,2}))?$/)
  if (!match || (match[1] === '-' && !options.allowNegative)) return null

  const absoluteCents = BigInt(match[2]) * 100n + BigInt((match[3] ?? '').padEnd(2, '0') || '0')
  if (absoluteCents > BigInt(Number.MAX_SAFE_INTEGER)) return null
  const cents = Number(absoluteCents)
  return match[1] === '-' ? -cents : cents
}
