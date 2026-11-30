import { parseMoneyCents } from './money'

type TsvRow = {
  block: string
  paragraph: string
  line: string
  left: number
  top: number
  height: number
  confidence: number
  text: string
}

const AMOUNT_TOKEN = /^(?:R\$|\$)?\d{1,3}(?:\.\d{3})*,\d{2}$/
const TOTAL_LABELS = [
  ['VALOR', 'LIQUIDO', 'DA', 'NFS-E'],
  ['VALOR', 'TOTAL', 'DA', 'NOTA', 'FISCAL'],
  ['TOTAL', 'DA', 'NOTA', 'FISCAL'],
  ['VALOR', 'TOTAL', 'DOS', 'SERVICOS'],
  ['VALOR', 'TOTAL', 'DO', 'DOCUMENTO'],
  ['TOTAL', 'A', 'PAGAR'],
  ['VALOR', 'A', 'PAGAR'],
  ['VALOR', 'DO', 'DOCUMENTO'],
]

function normalizeToken(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9-]/g, '')
}

function rowsFromTsv(tsv: string): TsvRow[] {
  const lines = tsv.split(/\r?\n/).filter(Boolean)
  if (!lines.length) return []
  const hasHeader = lines[0].startsWith('level\t')
  const dataLines = hasHeader ? lines.slice(1) : lines
  return dataLines.flatMap((line) => {
    const columns = line.split('\t')
    // Tesseract CLI and Tesseract.js emit the same TSV fields; JS omits the header row.
    const get = (index: number) => columns[index] ?? ''
    if (get(0) !== '5' || !get(11).trim()) return []
    const row: TsvRow = {
      block: get(2),
      paragraph: get(3),
      line: get(4),
      left: Number(get(6)),
      top: Number(get(7)),
      height: Number(get(9)),
      confidence: Number(get(10)),
      text: get(11).trim(),
    }
    return [row].every(({ left, top, height, confidence }) =>
      [left, top, height, confidence].every(Number.isFinite) && height > 0,
    ) ? [row] : []
  })
}

/**
 * Conservative local fallback for a missing document total.
 * Reads only Tesseract word geometry and returns a suggestion when every exact,
 * explicit total label has one aligned, high-confidence amount and all agree.
 */
export function detectExplicitDocumentTotalFromTsv(tsv: string, minimumConfidence = 60): string | null {
  if (!Number.isFinite(minimumConfidence) || minimumConfidence < 0 || minimumConfidence > 100) return null
  const rows = rowsFromTsv(tsv)
  const grouped = new Map<string, TsvRow[]>()
  for (const row of rows) {
    const key = `${row.block}:${row.paragraph}:${row.line}`
    const group = grouped.get(key) ?? []
    group.push(row)
    grouped.set(key, group)
  }

  const candidates: string[] = []
  let labelsFound = 0
  for (const words of grouped.values()) {
    words.sort((a, b) => a.left - b.left)
    for (let index = 0; index < words.length; index += 1) {
      const matchedLabel = TOTAL_LABELS.find((label) =>
        index + label.length <= words.length
        && label.every((expected, offset) => normalizeToken(words[index + offset].text) === expected),
      )
      if (!matchedLabel) continue
      const anchor = words[index]
      // Do not count a shorter label that is a suffix of a longer one, such as
      // "TOTAL DA NOTA FISCAL" inside "VALOR TOTAL DA NOTA FISCAL".
      index += matchedLabel.length - 1
      labelsFound += 1
      const aligned = rows.filter((row) => {
        const verticalDistance = row.top - anchor.top
        return verticalDistance >= anchor.height
          && verticalDistance <= anchor.height * 5
          && Math.abs(row.left - anchor.left) <= anchor.height * 2
          && row.confidence >= minimumConfidence
          && AMOUNT_TOKEN.test(row.text.replace(/\s/g, ''))
      })
      if (aligned.length !== 1) return null
      const amount = aligned[0].text.replace(/^(?:R\$|\$)/, '').replace(/\s/g, '')
      if (parseMoneyCents(amount) === null || parseMoneyCents(amount)! <= 0) return null
      candidates.push(amount)
    }
  }

  if (!labelsFound || candidates.length !== labelsFound || new Set(candidates).size !== 1) return null
  return candidates[0]
}

/** Backwards-compatible name retained for existing NFS-e coverage. */
export const detectNfseNetAmountFromTsv = detectExplicitDocumentTotalFromTsv
