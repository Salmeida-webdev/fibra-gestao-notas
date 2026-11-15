import { describe, expect, it } from 'vitest'
import { buildExportRows, createExcelWorkbook } from './excel-export'
import type { ObligationRecord } from './types'

const obligations: ObligationRecord[] = [{
  id: 'o1', supplier: 'Fornecedor sintético', documentNumber: 'DOC-1', orderNumber: 'PO-1',
  issueDate: '2026-11-01', createdAt: '2026-11-02T12:00:00Z',
  installments: [
    { id: '01', dueDate: '2026-11-10', amountCents: 105050, status: 'open', paidAt: null },
    { id: '02', dueDate: '2026-12-10', amountCents: 105050, status: 'paid', paidAt: '2026-11-12' },
  ],
}]

describe('Excel export', () => {
  it('filters rows by a selected due-date interval and emits one row per installment', () => {
    expect(buildExportRows(obligations, {
      from: '2026-11-01', through: '2026-11-30', dateField: 'dueDate',
    })).toHaveLength(1)
    expect(buildExportRows(obligations, {
      from: null, through: null, dateField: 'issueDate',
    })).toHaveLength(2)
  })

  it('creates a workbook with currency/date formats and textual status', async () => {
    const rows = buildExportRows(obligations, { from: null, through: null, dateField: 'dueDate' })
    const workbook = await createExcelWorkbook(rows, { today: '2026-11-15', dueSoonDays: 7 })
    const sheet = workbook.getWorksheet('Contas e parcelas')
    expect(sheet?.rowCount).toBe(3)
    expect(sheet?.getRow(2).getCell('amountCents').numFmt).toBe('R$ #,##0.00')
    expect(sheet?.getRow(2).getCell('status').value).toBe('Em aberto')
    expect(sheet?.getRow(3).getCell('status').value).toBe('Paga')
  })
})

