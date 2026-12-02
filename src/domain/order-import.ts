import { parseMoneyCents } from './money'

export type OrderImportColumn = 'orderNumber' | 'supplier' | 'amount' | 'description'
export type OrderImportColumnMap = Record<OrderImportColumn, number | null>

export interface ParsedOrderSheet {
  headers: string[]
  rows: string[][]
}

const ORDER_COLUMN_ALIASES: Record<OrderImportColumn, string[]> = {
  orderNumber: ['pedido', 'numero do pedido', 'n do pedido', 'n pedido', 'ordem de compra', 'numero da ordem', 'pedido de compra', 'referencia do pedido'],
  supplier: ['fornecedor', 'nome do fornecedor', 'razao social', 'favorecido', 'empresa fornecedora'],
  amount: ['valor', 'valor do pedido', 'valor total', 'total do pedido', 'valor previsto', 'valor faturado'],
  description: ['descricao', 'descricao do pedido', 'objeto', 'item', 'produto', 'servico'],
}

export function normalizeOrderHeader(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR')
    .replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ')
}

export function guessOrderColumns(headers: string[]): OrderImportColumnMap {
  const normalized = headers.map(normalizeOrderHeader)
  const find = (column: OrderImportColumn) => {
    const aliases = ORDER_COLUMN_ALIASES[column].map(normalizeOrderHeader)
    const exact = normalized.findIndex((header) => aliases.includes(header))
    if (exact >= 0) return exact
    return normalized.findIndex((header) => aliases.some((alias) => header.includes(alias)))
  }
  return {
    orderNumber: find('orderNumber'),
    supplier: find('supplier'),
    amount: find('amount'),
    description: find('description'),
  }
}

export function parseOrderCsv(text: string): ParsedOrderSheet {
  const source = text.replace(/^\uFEFF/, '').trim()
  if (!source) throw new Error('A planilha está vazia.')
  const firstLine = source.split(/\r?\n/, 1)[0]
  const delimiter = ((firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0)) ? ';' : ','
  const rows: string[][] = []
  let row: string[] = []
  let value = ''
  let quoted = false
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (char === '"' && source[index + 1] === '"' && quoted) {
      value += '"'
      index += 1
    } else if (char === '"') {
      quoted = !quoted
    } else if (!quoted && char === delimiter) {
      row.push(value.trim())
      value = ''
    } else if (!quoted && (char === '\n' || char === '\r')) {
      if (char === '\r' && source[index + 1] === '\n') index += 1
      row.push(value.trim())
      if (row.some((cell) => cell)) rows.push(row)
      row = []
      value = ''
    } else {
      value += char
    }
  }
  row.push(value.trim())
  if (row.some((cell) => cell)) rows.push(row)
  if (quoted) throw new Error('A planilha CSV tem aspas sem fechamento.')
  if (rows.length < 2) throw new Error('A planilha precisa ter cabeçalho e pelo menos uma linha.')
  const headers = rows[0].map((cell) => cell.trim())
  const width = headers.length
  return { headers, rows: rows.slice(1).map((cells) => Array.from({ length: width }, (_, index) => cells[index] ?? '')) }
}

export function parseOrderAmountCents(value: string | number): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0
    ? Math.round(value * 100) : null
  const normalized = value.replace(/R\$/gi, '').replace(/\s/g, '').trim()
  if (!normalized) return null
  return parseMoneyCents(normalized)
}
