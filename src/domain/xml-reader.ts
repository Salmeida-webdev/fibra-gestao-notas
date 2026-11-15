import { XMLParser } from 'fast-xml-parser'
import type { DocumentKind, ExtractedField, XmlInvoiceExtraction } from './types'
import { parseMoneyCents } from './money'

const parser = new XMLParser({
  ignoreAttributes: true,
  removeNSPrefix: true,
  trimValues: true,
  parseTagValue: false,
  isArray: (_name, jPath) => typeof jPath === 'string' && /(^|\.)dup$/.test(jPath),
})

function keyName(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR')
}

function findObjects(value: unknown, wanted: string): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = []
  if (Array.isArray(value)) {
    for (const item of value) found.push(...findObjects(item, wanted))
    return found
  }
  if (!value || typeof value !== 'object') return found
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (keyName(key) === keyName(wanted) && child && typeof child === 'object') {
      if (Array.isArray(child)) {
        found.push(...child.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item))))
      } else {
        found.push(child as Record<string, unknown>)
      }
    }
    found.push(...findObjects(child, wanted))
  }
  return found
}

function allValues(value: unknown, wantedNames: string[]): string[] {
  const wanted = new Set(wantedNames.map(keyName))
  const values: string[] = []
  if (Array.isArray(value)) {
    for (const item of value) values.push(...allValues(item, wantedNames))
    return values
  }
  if (!value || typeof value !== 'object') return values
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (wanted.has(keyName(key)) && (typeof child === 'string' || typeof child === 'number')) {
      const text = String(child).trim()
      if (text) values.push(text)
    } else {
      values.push(...allValues(child, wantedNames))
    }
  }
  return values
}

function firstDirect(record: Record<string, unknown> | undefined, names: string[]): string | null {
  if (!record) return null
  const normalized = new Map(Object.entries(record).map(([key, value]) => [keyName(key), value]))
  for (const name of names) {
    const value = normalized.get(keyName(name))
    if (typeof value === 'string' || typeof value === 'number') {
      const result = String(value).trim()
      if (result) return result
    }
  }
  return null
}

function field<T>(value: T | null, pageNumber = 1): ExtractedField<T> {
  return {
    value,
    state: value === null ? 'not_detected' : 'present',
    confidence: value === null ? null : 1,
    pageNumber: value === null ? null : pageNumber,
    source: value === null ? null : 'xml',
  }
}

function parseDate(value: string | null): string | null {
  if (!value) return null
  const iso = value.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`
  const br = value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/)
  if (br) return `${br[3]}-${br[2]}-${br[1]}`
  return null
}

function parseCents(value: string | null): number | null {
  return value ? parseMoneyCents(value, { allowNegative: true }) : null
}

function identifyKind(root: unknown): DocumentKind {
  const names = allTagNames(root)
  if (names.has('nfe') || names.has('infnfe') || names.has('nfeproc')) return 'nfe'
  if (names.has('cte') || names.has('infcte') || names.has('cteproc')) return 'cte'
  if (names.has('compnfse') || names.has('infnfse') || names.has('nfse')) return 'nfse'
  return 'unknown'
}

function allTagNames(value: unknown, output = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) allTagNames(item, output)
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      output.add(keyName(key))
      allTagNames(child, output)
    }
  }
  return output
}

function firstValueIn(records: Record<string, unknown>[], keys: string[]): string | null {
  for (const record of records) {
    const result = firstDirect(record, keys)
    if (result) return result
  }
  return null
}

/** Extracts structured fields from common Brazilian fiscal XML tags. */
export function parseFiscalXml(xml: string): XmlInvoiceExtraction {
  const parsed = parser.parse(xml)
  const documentKind = identifyKind(parsed)
  const emissionBlocks = findObjects(parsed, 'ide')
  const issuerBlocks = [
    ...findObjects(parsed, 'emit'),
    ...findObjects(parsed, 'PrestadorServico'),
    ...findObjects(parsed, 'Prestador'),
  ]
  const totalBlocks = [
    ...findObjects(parsed, 'ICMSTot'),
    ...findObjects(parsed, 'vPrest'),
    ...findObjects(parsed, 'Valores'),
  ]

  const supplier = firstValueIn(issuerBlocks, ['xNome', 'RazaoSocial', 'NomeRazaoSocial'])
  const documentNumber = firstValueIn(emissionBlocks, ['nNF', 'nCT', 'Numero', 'NumeroNfse'])
    ?? firstValueIn(findObjects(parsed, 'InfNfse'), ['Numero', 'NumeroNfse'])
  const orderNumber = allValues(parsed, ['xPed', 'NumeroPedido', 'Pedido']).at(0) ?? null
  const issueDate = parseDate(
    firstValueIn(emissionBlocks, ['dhEmi', 'dEmi', 'DataEmissao', 'DataHoraEmissao'])
      ?? allValues(parsed, ['DataEmissao']).at(0)
      ?? null,
  )
  const totalText = firstValueIn(totalBlocks, ['vNF', 'vTPrest', 'ValorServicos', 'ValorNfse'])
  const totalCents = parseCents(totalText)

  const duplicateBlocks = findObjects(parsed, 'dup')
  const installments = duplicateBlocks.map((duplicate) => ({
    installmentNumber: firstDirect(duplicate, ['nDup']),
    dueDate: parseDate(firstDirect(duplicate, ['dVenc'])),
    amountCents: parseCents(firstDirect(duplicate, ['vDup'])),
  })).filter((item) => item.dueDate || item.amountCents !== null)

  const dueDates = installments.map((item) => item.dueDate).filter((value): value is string => Boolean(value))
  const fallbackDueDate = allValues(parsed, ['dVenc']).map(parseDate).find((value): value is string => Boolean(value)) ?? null
  const dueDate = dueDates[0] ?? fallbackDueDate

  const warnings: string[] = []
  if (!supplier) warnings.push('SUPPLIER_NOT_DETECTED')
  if (!documentNumber) warnings.push('DOCUMENT_NUMBER_NOT_DETECTED')
  if (!orderNumber) warnings.push('ORDER_NUMBER_NOT_DETECTED')
  if (!issueDate) warnings.push('ISSUE_DATE_NOT_DETECTED')
  if (!dueDate) warnings.push('DUE_DATE_NOT_DETECTED')
  if (totalCents === null) warnings.push('TOTAL_NOT_DETECTED')
  if (documentKind === 'unknown') warnings.push('DOCUMENT_KIND_UNKNOWN')

  return {
    documentKind,
    supplier: field(supplier),
    documentNumber: field(documentNumber),
    orderNumber: field(orderNumber),
    issueDate: field(issueDate),
    dueDate: field(dueDate),
    totalCents: field(totalCents),
    installments,
    warnings,
  }
}

