import { describe, expect, it } from 'vitest'
import { detectExplicitDocumentTotalFromTsv, detectNfseNetAmountFromTsv } from './nfse-total-fallback'

function row(text: string, top: number, left = 100, confidence = 95, line = 2): string {
  return ['5', '1', '1', '1', String(line), '1', String(left), String(top), '60', '10', String(confidence), text].join('\t')
}

function label(left = 100, line = 1): string[] {
  return [
    row('VALOR', 100, left, 95, line),
    row('LÍQUIDO', 100, left + 35, 95, line),
    row('DA', 100, left + 75, 95, line),
    row('NFS-e', 100, left + 95, 95, line),
  ]
}

describe('detectNfseNetAmountFromTsv', () => {
  it('accepts one aligned value repeated under the exact NFS-e net amount label', () => {
    const tsv = [...label(), row('R$1.234,50', 115), ...label(300, 3), row('R$1.234,50', 115, 300, 88, 4)].join('\n')
    expect(detectNfseNetAmountFromTsv(tsv)).toBe('1.234,50')
  })

  it('rejects conflicting values, low confidence, unrelated totals and incomplete labels', () => {
    expect(detectNfseNetAmountFromTsv([...label(), row('R$1.234,50', 115), ...label(300, 3), row('R$1.234,60', 115, 300, 88, 4)].join('\n'))).toBeNull()
    expect(detectNfseNetAmountFromTsv([...label(), row('R$1.234,50', 115, 100, 59)].join('\n'))).toBeNull()
    expect(detectNfseNetAmountFromTsv([row('TOTAL', 100), row('R$1.234,50', 115)].join('\n'))).toBeNull()
    expect(detectNfseNetAmountFromTsv([...label().slice(0, 3), row('R$1.234,50', 115)].join('\n'))).toBeNull()
  })

  it('supports both Tesseract.js TSV without a header and CLI TSV with a header', () => {
    const lines = [...label(), row('R$99,90', 115)]
    const header = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n'
    expect(detectNfseNetAmountFromTsv(lines.join('\n'))).toBe('99,90')
    expect(detectNfseNetAmountFromTsv(header + lines.join('\n'))).toBe('99,90')
  })
})

describe('detectExplicitDocumentTotalFromTsv', () => {
  it('suggests totals only below explicit invoice or payable labels', () => {
    const tsv = [row('VALOR', 100, 100, 95, 1), row('TOTAL', 100, 135, 95, 1), row('DA', 100, 175, 95, 1), row('NOTA', 100, 195, 95, 1), row('FISCAL', 100, 230, 95, 1), row('R$2.304,00', 115)].join('\n')
    expect(detectExplicitDocumentTotalFromTsv(tsv)).toBe('2.304,00')
    expect(detectNfseNetAmountFromTsv(tsv)).toBe('2.304,00')
  })

  it('rejects unlabeled table amounts and conflicting explicit totals', () => {
    expect(detectExplicitDocumentTotalFromTsv([row('R$2.304,00', 115)].join('\n'))).toBeNull()
    const conflicting = [
      row('TOTAL', 100, 100, 95, 1), row('A', 100, 135, 95, 1), row('PAGAR', 100, 155, 95, 1), row('R$2.304,00', 115, 100, 95, 2),
      row('VALOR', 200, 100, 95, 3), row('A', 200, 135, 95, 3), row('PAGAR', 200, 155, 95, 3), row('R$2.305,00', 215, 100, 95, 4),
    ].join('\n')
    expect(detectExplicitDocumentTotalFromTsv(conflicting)).toBeNull()
  })
})

