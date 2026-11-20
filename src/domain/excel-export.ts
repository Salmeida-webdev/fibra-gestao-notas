import type ExcelJS from 'exceljs'
import type { ObligationRecord } from './types'

export type ExportDateField = 'dueDate' | 'issueDate'

export interface ExportFilters {
  from: string | null
  through: string | null
  dateField: ExportDateField
}

export interface ExportRow {
  supplier: string
  documentNumber: string
  orderNumber: string
  issueDate: string
  dueDate: string
  amountCents: number
  status: string
  paidAt: string
}

function inDateRange(value: string, filters: ExportFilters): boolean {
  if (!value) return false
  return (!filters.from || value >= filters.from) && (!filters.through || value <= filters.through)
}

export function buildExportRows(
  obligations: ObligationRecord[],
  filters: ExportFilters,
): ExportRow[] {
  const rows: ExportRow[] = []
  for (const obligation of obligations) {
    const matchingInstallments = obligation.installments.length
      ? obligation.installments
      : [{ id: 'sem-parcela', dueDate: null, amountCents: 0, status: 'open' as const, paidAt: null }]
    for (const installment of matchingInstallments) {
      const dateValue = filters.dateField === 'dueDate' ? installment.dueDate : obligation.issueDate
      if ((filters.from || filters.through) && !inDateRange(dateValue ?? '', filters)) continue
      rows.push({
        supplier: obligation.supplier,
        documentNumber: obligation.documentNumber ?? '',
        orderNumber: obligation.orderNumber ?? '',
        issueDate: obligation.issueDate ?? '',
        dueDate: installment.dueDate ?? '',
        amountCents: installment.amountCents,
        status: installment.status === 'paid' ? 'Paga' : installment.status === 'cancelled' ? 'Cancelada' : 'Em aberto',
        paidAt: installment.paidAt ?? '',
      })
    }
  }
  return rows
}

export async function createExcelWorkbook(
  rows: ExportRow[],
  options: { today: string; dueSoonDays: number },
): Promise<ExcelJS.Workbook> {
  const { default: ExcelJSRuntime } = await import('exceljs')
  const workbook = new ExcelJSRuntime.Workbook()
  workbook.creator = 'FIBRA Gestão de Notas'
  workbook.created = new Date()
  const sheet = workbook.addWorksheet('Obrigações', {
    views: [{ state: 'frozen', ySplit: 1 }],
  })

  sheet.columns = [
    { header: 'Fornecedor', key: 'supplier', width: 32 },
    { header: 'Documento', key: 'documentNumber', width: 18 },
    { header: 'Pedido', key: 'orderNumber', width: 18 },
    { header: 'Emissão', key: 'issueDate', width: 15 },
    { header: 'Vencimento', key: 'dueDate', width: 15 },
    { header: 'Valor', key: 'amountCents', width: 17 },
    { header: 'Situação', key: 'status', width: 20 },
    { header: 'Data de pagamento', key: 'paidAt', width: 19 },
  ]

  const header = sheet.getRow(1)
  header.height = 30
  header.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF16334B' } }
    cell.alignment = { vertical: 'middle' }
  })

  const endDate = new Date(`${options.today}T00:00:00Z`)
  endDate.setUTCDate(endDate.getUTCDate() + Math.max(0, options.dueSoonDays))
  const dueSoonThrough = endDate.toISOString().slice(0, 10)

  for (const data of rows) {
    const status = data.status === 'Paga' || data.status === 'Cancelada'
      ? data.status
      : data.dueDate && data.dueDate < options.today
        ? 'Vencida'
        : data.dueDate && data.dueDate <= dueSoonThrough
          ? 'Vence em breve'
          : 'Em aberto'
    const excelRow = sheet.addRow({
      ...data,
      status,
      amountCents: data.amountCents / 100,
      issueDate: data.issueDate ? new Date(`${data.issueDate}T00:00:00Z`) : null,
      dueDate: data.dueDate ? new Date(`${data.dueDate}T00:00:00Z`) : null,
      paidAt: data.paidAt ? new Date(`${data.paidAt.slice(0, 10)}T00:00:00Z`) : null,
    })
    excelRow.getCell('amountCents').numFmt = 'R$ #,##0.00'
    for (const column of ['issueDate', 'dueDate', 'paidAt']) excelRow.getCell(column).numFmt = 'dd/mm/yyyy'

    let fill: string | null = null
    if (status === 'Paga') fill = 'FFE8F5EE'
    else if (status === 'Vencida') fill = 'FFFFE6E4'
    else if (status === 'Vence em breve') fill = 'FFFFF2D8'
    if (fill) {
      excelRow.eachCell((cell) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fill as string } }
      })
    }
    excelRow.getCell('status').font = { bold: true }
  }

  sheet.autoFilter = { from: 'A1', to: 'H1' }
  return workbook
}

export async function downloadExcel(
  rows: ExportRow[],
  options: { today: string; dueSoonDays: number },
  fileName = 'fibra-relatorio-financeiro.xlsx',
): Promise<void> {
  const workbook = await createExcelWorkbook(rows, options)
  const buffer = await workbook.xlsx.writeBuffer()
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000)
}

