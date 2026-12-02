import { useEffect, useMemo, useState } from 'react'
import type ExcelJS from 'exceljs'
import { ArrowRight, Check, CircleDollarSign, ClipboardCheck, ExternalLink, FileSpreadsheet, FileText, Plus, RefreshCw, ShieldCheck, Trash2, Users, WalletCards } from 'lucide-react'
import { supabase } from './lib/supabase'
import { guessOrderColumns, parseOrderAmountCents, parseOrderCsv, type OrderImportColumn, type OrderImportColumnMap, type ParsedOrderSheet } from './domain/order-import'
import { readPurchaseOrderPdf, type ParsedPurchaseOrderPdf } from './domain/order-pdf-reader'
import { mapConcurrent } from './domain/async-pool'

type Unit = { id: string; name: string; kind: 'work' | 'headquarters'; active: boolean }
type Order = { id: string; order_number: string; supplier_name: string; billing_type: 'fibra' | 'direct'; status: string; description: string | null; amount_cents: number | null; work_unit_id: string; source_document_path?: string | null; source_document_name?: string | null; work_units?: { name: string } }
type Props = { organizationId: string; userId: string; role: string; canAdmin: boolean; canWrite: boolean; canApprove: boolean; canFinance: boolean; onToast: (text: string) => void }
type OrderPdfRow = { file: File; workUnitId: string; orderNumber: string; supplierName: string; billingType: 'fibra' | 'direct' | ''; amount: string; description: string; source: ParsedPurchaseOrderPdf['source'] | 'error'; error?: string }
const money = (n: number | null) => n === null ? 'Sem previsão' : new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(n / 100)
const MAX_ORDER_SHEET_BYTES = 10 * 1024 * 1024
const MAX_ORDER_SHEET_ROWS = 2000
const MAX_ORDER_PDF_BYTES = 50 * 1024 * 1024
function client() { if (!supabase) throw new Error('SUPABASE_NOT_CONFIGURED'); return supabase }

export function OrdersPage({ organizationId, userId, canWrite, onToast }: Props) {
  const [units, setUnits] = useState<Unit[]>([])
  const [orders, setOrders] = useState<Order[]>([])
  const [kind, setKind] = useState<'fibra' | 'direct'>('fibra')
  const [form, setForm] = useState({ work_unit_id: '', order_number: '', supplier_name: '', description: '', amount: '' })
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [importUnit, setImportUnit] = useState('')
  const [sheet, setSheet] = useState<ParsedOrderSheet | null>(null)
  const [sheetName, setSheetName] = useState('')
  const [columns, setColumns] = useState<OrderImportColumnMap>({ orderNumber: null, supplier: null, amount: null, description: null })
  const [importError, setImportError] = useState('')
  const [importing, setImporting] = useState(false)
  const [orderPdfs, setOrderPdfs] = useState<OrderPdfRow[]>([])
  const [readingPdfs, setReadingPdfs] = useState(false)
  const [pdfProgress, setPdfProgress] = useState({ done: 0, total: 0 })

  const readOrderPdfs = async (selected: FileList | File[]) => {
    if (!canWrite) return
    const allSelected = Array.from(selected)
    const oversized = allSelected.filter((file) => file.size > MAX_ORDER_PDF_BYTES)
    const incoming = allSelected.filter((file) => /\.pdf$/i.test(file.name) && file.size <= MAX_ORDER_PDF_BYTES)
    if (oversized.length) onToast(`${oversized.length} arquivo${oversized.length === 1 ? '' : 's'} acima de 50 MB não entrou no lote.`)
    if (!incoming.length) { onToast('Selecione os pedidos em PDF que recebeu por e-mail.'); return }
    if (incoming.length + orderPdfs.length > 600) { onToast('Selecione até 600 pedidos por lote. Você pode continuar no lote seguinte.'); return }
    setReadingPdfs(true)
    setPdfProgress({ done: 0, total: incoming.length })
    const rows = await mapConcurrent(incoming, 1, async (file): Promise<OrderPdfRow> => {
      try {
        const parsed = await readPurchaseOrderPdf(file)
        setPdfProgress((current) => ({ ...current, done: current.done + 1 }))
        return {
          file, workUnitId: importUnit || units[0]?.id || '', orderNumber: parsed.orderNumber,
          supplierName: parsed.supplierName, billingType: parsed.billingType ?? '',
          amount: parsed.amountCents === null ? '' : (parsed.amountCents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 }),
          description: parsed.description ?? '', source: parsed.source,
        }
      } catch (error) {
        setPdfProgress((current) => ({ ...current, done: current.done + 1 }))
        const code = error instanceof Error ? error.message : ''
        return { file, workUnitId: importUnit || units[0]?.id || '', orderNumber: '', supplierName: '', billingType: '', amount: '', description: '', source: 'error', error: code === 'ORDER_PDF_PAGE_LIMIT_EXCEEDED' ? 'PDF com mais de 40 páginas; revise manualmente.' : 'Não foi possível ler este PDF. Confira se está íntegro e tente novamente.' }
      }
    })
    setOrderPdfs((current) => [...current, ...rows])
    setReadingPdfs(false)
    const failed = rows.filter((row) => row.source === 'error').length
    onToast(`${rows.length - failed} de ${rows.length} pedido${rows.length === 1 ? '' : 's'} lido${rows.length === 1 ? '' : 's'} localmente para conferência${failed ? `; ${failed} precisa${failed === 1 ? '' : 'm'} de revisão manual` : ''}.`)
  }

  const saveOrderPdfs = async () => {
    const ready = orderPdfs.filter((row) => row.source !== 'error' && row.orderNumber.trim() && row.supplierName.trim() && row.billingType && row.workUnitId)
    if (!ready.length) { onToast('Revise os campos obrigatórios: obra, número do pedido, fornecedor e modalidade.'); return }
    const seen = new Set<string>()
    const rowByKey = new Map<string, OrderPdfRow>()
    let skipped = 0
    const rows = ready.flatMap((row) => {
      const key = `${row.workUnitId}:${row.orderNumber.trim().toLocaleLowerCase('pt-BR')}`
      const amountCents = row.amount.trim() ? parseOrderAmountCents(row.amount) : null
      if (seen.has(key) || (row.amount.trim() && amountCents === null)) { skipped += 1; return [] }
      seen.add(key)
      rowByKey.set(key, row)
      return [{ organization_id: organizationId, work_unit_id: row.workUnitId, order_number: row.orderNumber.trim(), supplier_name: row.supplierName.trim(), description: row.description.trim() || null, amount_cents: amountCents, billing_type: row.billingType, created_by: userId }]
    })
    if (!rows.length) { onToast('Não há pedidos válidos para salvar. Confira valores e duplicidades.'); return }
    setImporting(true)
    try {
      const db = client()
      const { data, error } = await db.from('purchase_orders').upsert(rows, {
        onConflict: 'organization_id,work_unit_id,order_number', ignoreDuplicates: true,
      }).select('id,work_unit_id,order_number')
      if (error) throw error
      const saved = data?.length ?? 0
      const created = (data ?? []) as Array<{ id: string; work_unit_id: string; order_number: string }>
      const insertedIds = created.map((order) => order.id)
      const uploadedPaths: string[] = []
      try {
        let uploadFailure: unknown
        await mapConcurrent(created, 2, async (order) => {
          if (uploadFailure) return
          const key = `${order.work_unit_id}:${order.order_number.trim().toLocaleLowerCase('pt-BR')}`
          const row = rowByKey.get(key)
          try {
            if (!row) throw new Error('ORDER_PDF_SOURCE_MISSING')
            const safeName = row.file.name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^\.+/, '').slice(-160) || `pedido-${order.order_number}.pdf`
            const storagePath = `${organizationId}/${order.work_unit_id}/${order.id}/order/${safeName}`
            const upload = await db.storage.from('financial-documents').upload(storagePath, row.file, { contentType: 'application/pdf', upsert: false })
            if (upload.error) throw upload.error
            uploadedPaths.push(storagePath)
            const update = await db.from('purchase_orders').update({ source_document_path: storagePath, source_document_name: row.file.name }).eq('id', order.id)
            if (update.error) throw update.error
          } catch (error) { uploadFailure ??= error }
        })
        if (uploadFailure) throw uploadFailure
      } catch (storageError) {
        if (uploadedPaths.length) await db.storage.from('financial-documents').remove(uploadedPaths)
        if (insertedIds.length) await db.from('purchase_orders').delete().in('id', insertedIds)
        throw storageError
      }
      await refresh()
      setOrderPdfs([])
      onToast(`${saved} pedido${saved === 1 ? '' : 's'} salvo${saved === 1 ? '' : 's'} com o PDF original privado; ${rows.length - saved + skipped} repetido${rows.length - saved + skipped === 1 ? '' : 's'} ou inválido${rows.length - saved + skipped === 1 ? '' : 's'} ignorado${rows.length - saved + skipped === 1 ? '' : 's'}.`)
    } catch {
      onToast('Não foi possível salvar o lote. Nenhum arquivo PDF foi enviado a um serviço externo; revise permissões e números repetidos.')
    } finally { setImporting(false) }
  }

  const refresh = async () => {
    const db = client()
    const [unitsResult, ordersResult] = await Promise.all([
      db.from('work_units').select('id,name,kind,active').eq('organization_id', organizationId).eq('active', true).order('name'),
      db.from('purchase_orders').select('id,order_number,supplier_name,billing_type,status,description,amount_cents,work_unit_id,source_document_path,source_document_name,work_units(name)')
        .eq('organization_id', organizationId).neq('status', 'cancelled').order('created_at', { ascending: false }),
    ])
    if (unitsResult.error) throw unitsResult.error
    if (ordersResult.error) throw ordersResult.error
    const nextUnits = unitsResult.data as Unit[]
    setUnits(nextUnits)
    setOrders(ordersResult.data as unknown as Order[])
    setImportUnit((current) => current || nextUnits[0]?.id || '')
    setForm((current) => ({ ...current, work_unit_id: current.work_unit_id || nextUnits[0]?.id || '' }))
  }

  useEffect(() => {
    void refresh().catch(() => onToast('Não foi possível carregar pedidos e obras.'))
      .finally(() => setLoading(false))
  }, [organizationId])

  const filtered = orders.filter((order) => order.billing_type === kind)
  const openOrderPdf = async (order: Order) => {
    if (!order.source_document_path) return
    const tab = window.open('about:blank', '_blank')
    try {
      const { data, error } = await client().storage.from('financial-documents').createSignedUrl(order.source_document_path, 300)
      if (error || !data?.signedUrl) throw error ?? new Error('SIGNED_URL_MISSING')
      if (tab) tab.location.href = data.signedUrl
      else window.location.href = data.signedUrl
    } catch {
      tab?.close()
      onToast('Não foi possível abrir o PDF privado. Confira seu acesso à obra e tente novamente.')
    }
  }
  const create = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!form.work_unit_id || !form.order_number.trim() || !form.supplier_name.trim()) {
      onToast('Informe obra, número do pedido e fornecedor. Valor previsto e descrição são opcionais.')
      return
    }
    const amount = form.amount.trim() ? parseOrderAmountCents(form.amount) : null
    if (form.amount.trim() && amount === null) {
      onToast('Confira o valor previsto ou deixe o campo em branco.')
      return
    }
    setSaving(true)
    try {
      const { error } = await client().from('purchase_orders').insert({
        organization_id: organizationId, work_unit_id: form.work_unit_id,
        order_number: form.order_number.trim(), supplier_name: form.supplier_name.trim(),
        description: form.description.trim() || null, amount_cents: amount,
        billing_type: kind, created_by: userId,
      })
      if (error) throw error
      setForm((current) => ({ ...current, order_number: '', supplier_name: '', description: '', amount: '' }))
      await refresh()
      onToast('Pedido cadastrado. Agora selecione as notas para leitura.')
    } catch {
      onToast('Não foi possível salvar o pedido. Confira se o número já existe nessa obra.')
    } finally {
      setSaving(false)
    }
  }

  const readSpreadsheet = async (file: File) => {
    setImportError('')
    setSheet(null)
    try {
      if (file.size > MAX_ORDER_SHEET_BYTES) throw new Error('A planilha excede o limite de 10 MB. Divida o arquivo em partes menores.')
      let parsed: ParsedOrderSheet
      if (/\.csv$/i.test(file.name)) {
        parsed = parseOrderCsv(await file.text())
        if (parsed.rows.length > MAX_ORDER_SHEET_ROWS) throw new Error(`A planilha excede o limite de ${MAX_ORDER_SHEET_ROWS} pedidos por importação.`)
      } else if (/\.xlsx$/i.test(file.name)) {
        const { default: ExcelJSRuntime } = await import('exceljs')
        const workbook = new ExcelJSRuntime.Workbook()
        await workbook.xlsx.load(await file.arrayBuffer())
        const worksheet = workbook.worksheets[0]
        if (!worksheet) throw new Error('Planilha sem aba com dados.')
        if (worksheet.rowCount > MAX_ORDER_SHEET_ROWS + 1) throw new Error(`A planilha excede o limite de ${MAX_ORDER_SHEET_ROWS} pedidos por importação.`)
        const values: string[][] = []
        worksheet.eachRow({ includeEmpty: false }, (row) => {
          const cells = (row.values as unknown[]).slice(1).map((value) => {
            if (value === null || value === undefined) return ''
            if (value instanceof Date) return value.toISOString().slice(0, 10)
            if (typeof value === 'object') {
              const cell = value as { text?: string; result?: unknown; richText?: Array<{ text: string }> }
              if (cell.text) return cell.text
              if (cell.richText) return cell.richText.map((part) => part.text).join('')
              if (cell.result !== undefined) return String(cell.result ?? '')
            }
            return String(value)
          })
          if (cells.some((cell) => cell.trim())) values.push(cells)
        })
        if (values.length < 2) throw new Error('A planilha precisa ter cabeçalho e pelo menos uma linha.')
        const bestHeaderIndex = values.findIndex((row) => {
          const guessed = guessOrderColumns(row)
          return guessed.orderNumber !== null && guessed.supplier !== null
        })
        const headerIndex = bestHeaderIndex >= 0 ? bestHeaderIndex : 0
        const headers = values[headerIndex]
        parsed = { headers, rows: values.slice(headerIndex + 1).map((row) => Array.from({ length: headers.length }, (_, index) => row[index] ?? '')) }
      } else {
        throw new Error('Envie uma planilha CSV ou XLSX.')
      }
      setSheet(parsed)
      setSheetName(file.name)
      setColumns(guessOrderColumns(parsed.headers))
    } catch (error) {
      setImportError(error instanceof Error ? error.message : 'Não foi possível ler a planilha.')
    }
  }

  const importSpreadsheet = async () => {
    if (!sheet || !importUnit || columns.orderNumber === null || columns.supplier === null) {
      setImportError('Selecione a obra e identifique as colunas de número do pedido e fornecedor.')
      return
    }
    const seen = new Set<string>()
    const existing = new Set(orders.filter((order) => order.work_unit_id === importUnit)
      .map((order) => order.order_number.trim().toLocaleLowerCase('pt-BR')))
    let skipped = 0
    const rows = sheet.rows.flatMap((row) => {
      const orderNumber = row[columns.orderNumber!]?.trim() ?? ''
      const supplierName = row[columns.supplier!]?.trim() ?? ''
      const description = columns.description === null ? '' : row[columns.description]?.trim() ?? ''
      const rawAmount = columns.amount === null ? '' : row[columns.amount]?.trim() ?? ''
      const amountCents = rawAmount ? parseOrderAmountCents(rawAmount) : null
      const key = orderNumber.toLocaleLowerCase('pt-BR')
      if (!orderNumber || !supplierName || (rawAmount && amountCents === null) || existing.has(key) || seen.has(key)) {
        skipped += 1
        return []
      }
      seen.add(key)
      return [{
        organization_id: organizationId, work_unit_id: importUnit, order_number: orderNumber,
        supplier_name: supplierName, description: description || null, amount_cents: amountCents,
        billing_type: kind, created_by: userId,
      }]
    })
    if (!rows.length) {
      setImportError('Nenhum pedido válido para importar. Confira as colunas, a obra e os números repetidos.')
      return
    }
    setImporting(true)
    setImportError('')
    try {
      const { error } = await client().from('purchase_orders').insert(rows)
      if (error) throw error
      await refresh()
      setSheet(null)
      setSheetName('')
      onToast(`${rows.length} pedido${rows.length === 1 ? '' : 's'} importado${rows.length === 1 ? '' : 's'} para Faturamento ${kind === 'direct' ? 'Direto' : 'Fibra'}${skipped ? `; ${skipped} linha${skipped === 1 ? '' : 's'} ignorada${skipped === 1 ? '' : 's'} por dados incompletos ou repetidos` : ''}.`)
    } catch {
      setImportError('Não foi possível salvar a planilha. Revise pedidos duplicados e permissões da obra.')
    } finally {
      setImporting(false)
    }
  }

  const columnSelector = (field: OrderImportColumn, label: string, optional = false) => (
    <label key={field}>{label}{optional && <span className="field-optional">opcional</span>}<select value={columns[field] ?? ''} onChange={(event) => setColumns((current) => ({ ...current, [field]: event.target.value === '' ? null : Number(event.target.value) }))}>
      <option value="">{optional ? 'Não importar' : 'Selecione a coluna'}</option>{sheet?.headers.map((header, index) => <option key={`${header}-${index}`} value={index}>{header || `Coluna ${index + 1}`}</option>)}
    </select></label>
  )

  return <>
    <div className="page-heading"><div><div className="eyebrow">PEDIDOS COMO ORIGEM</div><h1>Faturamento</h1><p>Comece pelos pedidos recebidos por e-mail. Importe os PDFs juntos, confira os dados lidos e vincule as notas quando forem emitidas.</p></div><span className="tag tag-review"><CircleDollarSign size={14}/>{orders.length} pedidos</span></div>
    <div className="workflow-switch"><button className={kind === 'fibra' ? 'selected' : ''} onClick={() => setKind('fibra')}>Faturamento Fibra</button><button className={kind === 'direct' ? 'selected' : ''} onClick={() => setKind('direct')}>Faturamento Direto</button></div>
    {!canWrite && <div className="import-note"><ShieldCheck size={17}/><span>Seu perfil pode consultar os pedidos, mas não pode cadastrar ou importar nesta unidade.</span></div>}
    {canWrite && <section className="panel order-pdf-import">
      <div className="panel-header"><div><div className="panel-kicker">IMPORTAÇÃO EM LOTE · COMEÇAR PELO PEDIDO</div><h2>Leia os pedidos em PDF</h2><p>Selecione vários anexos salvos do e-mail. O sistema tenta ler número, fornecedor, modalidade e valor; você confere e corrige antes de salvar.</p></div><FileText size={21}/></div>
      <div className="order-pdf-controls"><label>Obra/unidade sugerida<select value={importUnit} onChange={(event) => setImportUnit(event.target.value)} disabled={!units.length || readingPdfs}><option value="">Selecione a obra/unidade</option>{units.map((unit) => <option key={unit.id} value={unit.id}>{unit.name}{unit.kind === 'headquarters' ? ' · Sede' : ''}</option>)}</select></label><label className="button button-primary"><FileText size={16}/>{readingPdfs ? `Lendo ${pdfProgress.done}/${pdfProgress.total}…` : 'Selecionar PDFs dos pedidos'}<input type="file" accept="application/pdf,.pdf" multiple disabled={!units.length || readingPdfs || importing} onChange={(event) => { const selected = event.currentTarget.files; event.currentTarget.value = ''; if (selected?.length) void readOrderPdfs(selected) }}/></label></div>
      <p className="order-pdf-privacy">A leitura acontece no navegador e o PDF original fica no armazenamento privado da empresa. Nenhum pedido é salvo até você conferir e confirmar o lote. Limite: 600 PDFs por lote, 50 MB por arquivo e 40 páginas por PDF escaneado.</p>
      {orderPdfs.length > 0 && <><div className="order-pdf-review-heading"><strong>Conferência do lote · {orderPdfs.length} arquivos</strong><span>Campos obrigatórios: obra, modalidade, número e fornecedor.</span></div><div className="order-pdf-review-list">{orderPdfs.map((row, index) => <article className="order-pdf-review-row" key={`${row.file.name}-${row.file.size}-${index}`}>
        <div className="order-pdf-file"><FileText size={17}/><div><strong>{row.file.name}</strong><span>{(row.file.size / 1024 / 1024).toFixed(2)} MB · {row.source === 'local_ocr' ? 'OCR local' : row.source === 'pdf_text' ? 'texto do PDF' : row.error}</span></div><button className="icon-button" aria-label={`Remover ${row.file.name} do lote`} onClick={() => setOrderPdfs((current) => current.filter((_, rowIndex) => rowIndex !== index))} disabled={importing}><Trash2 size={16}/></button></div>
        <div className="order-pdf-fields"><label>Obra/unidade<select value={row.workUnitId} onChange={(event) => setOrderPdfs((current) => current.map((item, rowIndex) => rowIndex === index ? { ...item, workUnitId: event.target.value } : item))}><option value="">Selecione</option>{units.map((unit) => <option key={unit.id} value={unit.id}>{unit.name}{unit.kind === 'headquarters' ? ' · Sede' : ''}</option>)}</select></label><label>Pedido<input value={row.orderNumber} onChange={(event) => setOrderPdfs((current) => current.map((item, rowIndex) => rowIndex === index ? { ...item, orderNumber: event.target.value } : item))} placeholder="Número lido no PDF" maxLength={100}/></label><label>Fornecedor<input value={row.supplierName} onChange={(event) => setOrderPdfs((current) => current.map((item, rowIndex) => rowIndex === index ? { ...item, supplierName: event.target.value } : item))} placeholder="Fornecedor" maxLength={240}/></label><label>Faturamento<select value={row.billingType} onChange={(event) => setOrderPdfs((current) => current.map((item, rowIndex) => rowIndex === index ? { ...item, billingType: event.target.value as 'fibra' | 'direct' | '' } : item))}><option value="">Conferir modalidade</option><option value="fibra">Fibra</option><option value="direct">Direto</option></select></label><label>Valor previsto<input inputMode="decimal" value={row.amount} onChange={(event) => setOrderPdfs((current) => current.map((item, rowIndex) => rowIndex === index ? { ...item, amount: event.target.value } : item))} placeholder="Opcional"/></label><label>Descrição do pedido<input value={row.description} onChange={(event) => setOrderPdfs((current) => current.map((item, rowIndex) => rowIndex === index ? { ...item, description: event.target.value } : item))} placeholder="Lida do documento, se identificada" maxLength={240}/></label></div>
        {(row.source === 'error' || !row.orderNumber || !row.supplierName || !row.billingType) && <span className="order-pdf-needs-review">Confira os campos sem leitura antes de salvar.</span>}
      </article>)}</div><div className="order-pdf-save"><span>Você pode corrigir os dados e remover anexos que não sejam pedidos.</span><button className="button button-primary" disabled={importing || readingPdfs || !units.length} onClick={() => void saveOrderPdfs()}>{importing ? 'Salvando pedidos…' : 'Confirmar e salvar pedidos'} <ArrowRight size={15}/></button></div></>}
    </section>}
    {canWrite && <form className="panel workflow-form" onSubmit={create}>
      <div className="panel-header"><div><div className="panel-kicker">CADASTRO MANUAL · ALTERNATIVA</div><h2>Novo pedido</h2><p>Use somente quando não houver um PDF do pedido para importar.</p></div><Plus size={19}/></div>
      <div className="workflow-fields">
        <label>Obra / unidade<select value={form.work_unit_id} onChange={(event) => setForm((current) => ({ ...current, work_unit_id: event.target.value }))} required><option value="">Selecione</option>{units.map((unit) => <option key={unit.id} value={unit.id}>{unit.name}{unit.kind === 'headquarters' ? ' · Sede' : ''}</option>)}</select></label>
        <label>Número do pedido<input value={form.order_number} onChange={(event) => setForm((current) => ({ ...current, order_number: event.target.value }))} required maxLength={100}/></label>
        <label>Fornecedor<input value={form.supplier_name} onChange={(event) => setForm((current) => ({ ...current, supplier_name: event.target.value }))} required maxLength={240}/></label>
        <label>Valor previsto do pedido <span className="field-optional">opcional</span><input inputMode="decimal" placeholder="Pode deixar em branco" value={form.amount} onChange={(event) => setForm((current) => ({ ...current, amount: event.target.value }))}/></label>
        <label>Descrição <span className="field-optional">opcional</span><input placeholder="Pode deixar em branco" value={form.description} onChange={(event) => setForm((current) => ({ ...current, description: event.target.value }))}/></label>
      </div>
      <p className="order-form-hint">O valor da nota será lido do PDF/XML na importação e ficará disponível para conferência na revisão.</p>
      <button className="button button-primary" disabled={saving || units.length === 0}>{saving ? 'Salvando…' : 'Cadastrar pedido'} <ArrowRight size={15}/></button>
    </form>}
    {canWrite && <section className="panel spreadsheet-import-panel">
      <div className="panel-header"><div><div className="panel-kicker">ENTRADA ALTERNATIVA</div><h2>Importar planilha de pedidos</h2><p>Use esta opção apenas se já tiver uma planilha organizada. Para começar pelos arquivos recebidos por e-mail, importe os PDFs acima.</p></div><FileSpreadsheet size={20}/></div>
      <div className="spreadsheet-import-controls"><label>Obra / unidade<select value={importUnit} onChange={(event) => setImportUnit(event.target.value)} disabled={units.length === 0}><option value="">Selecione</option>{units.map((unit) => <option key={unit.id} value={unit.id}>{unit.name}{unit.kind === 'headquarters' ? ' · Sede' : ''}</option>)}</select></label><label className="button button-secondary"><FileSpreadsheet size={16}/>{sheetName || 'Selecionar CSV/XLSX'}<input type="file" accept=".csv,.xlsx" disabled={!units.length || importing} onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void readSpreadsheet(file) }}/></label></div><p className="order-form-hint">Limite por arquivo: 10 MB e 2.000 pedidos. Fibra e Direto são importados separadamente.</p>
      {!sheet && !importError && <p className="order-form-hint">A modalidade atual é <strong>{kind === 'direct' ? 'Faturamento Direto' : 'Faturamento Fibra'}</strong>. O sistema sugere os vínculos de coluna e permite revisá-los antes de salvar.</p>}
      {importError && <div className="review-warning" role="alert"><ShieldCheck size={16}/><span>{importError}</span></div>}
      {sheet && <><div className="spreadsheet-column-map">{columnSelector('orderNumber', 'Número do pedido')}{columnSelector('supplier', 'Fornecedor')}{columnSelector('amount', 'Valor previsto', true)}{columnSelector('description', 'Descrição', true)}</div><div className="spreadsheet-preview-list"><strong>Prévia · {sheet.rows.length} linhas</strong>{sheet.rows.slice(0, 5).map((row, index) => <div key={index}><span>{columns.orderNumber === null ? 'Pedido não mapeado' : row[columns.orderNumber] || 'Sem número'}</span><span>{columns.supplier === null ? 'Fornecedor não mapeado' : row[columns.supplier] || 'Sem fornecedor'}</span><strong>{columns.amount === null ? 'Sem previsão' : row[columns.amount] || '—'}</strong></div>)}{sheet.rows.length > 5 && <small>+ {sheet.rows.length - 5} linhas na planilha</small>}</div><button className="button button-primary" onClick={() => void importSpreadsheet()} disabled={importing || !importUnit}>{importing ? 'Importando pedidos…' : `Importar para ${kind === 'direct' ? 'Faturamento Direto' : 'Faturamento Fibra'}`} <ArrowRight size={15}/></button></>}
    </section>}
    <div className="workflow-cards">{loading ? <div className="panel">Carregando pedidos…</div> : filtered.length === 0 ? <div className="panel order-empty-card"><CircleDollarSign size={22}/><div><strong>Nenhum pedido de {kind === 'direct' ? 'Faturamento Direto' : 'Faturamento Fibra'} cadastrado</strong><span>Importe aqui os PDFs dos pedidos recebidos por e-mail. O cadastro manual e a planilha ficam como alternativas.</span></div></div> : filtered.map((order) => <article className="panel workflow-order" key={order.id}><div><span className={`billing-badge ${order.billing_type}`}>{order.billing_type === 'direct' ? 'Faturamento Direto' : 'Faturamento Fibra'}</span><h3>Pedido {order.order_number}</h3><p>{order.supplier_name} · {order.work_units?.name ?? units.find((unit) => unit.id === order.work_unit_id)?.name ?? 'Unidade'}</p>{order.description && <small>{order.description}</small>}{order.source_document_path && <button className="text-button" onClick={() => void openOrderPdf(order)}><ExternalLink size={14}/> Abrir PDF do pedido</button>}</div><div className="workflow-order-meta"><strong>{money(order.amount_cents)}</strong><span>{order.status === 'billed' ? 'Faturado' : order.status === 'partially_billed' ? 'Parcial' : 'Em andamento'}</span></div></article>)}</div>
  </>
}

export function ApprovalsPage({organizationId,canApprove,onToast}:Props){
 const [docs,setDocs]=useState<any[]>([]);const [loading,setLoading]=useState(true);const [busy,setBusy]=useState('');const [comments,setComments]=useState<Record<string,string>>({})
 const refresh=async()=>{const {data,error}=await client().from('documents').select('id,original_name,sha256,approval_status,work_unit_id,purchase_order_id,imported_at,work_units(name),purchase_orders(order_number,supplier_name,billing_type)').eq('organization_id',organizationId).eq('status','confirmed').in('approval_status',['pending','rejected']).order('imported_at',{ascending:false});if(error)throw error;setDocs(data??[])}
 useEffect(()=>{void refresh().catch(()=>onToast('Não foi possível carregar a fila de aprovação.')).finally(()=>setLoading(false))},[organizationId])
 const decide=async(id:string,decision:'approved'|'rejected')=>{setBusy(id);try{const {error}=await client().rpc('record_workflow_approval',{p_document_id:id,p_decision:decision,p_comment:comments[id]??null});if(error)throw error;await refresh();onToast(decision==='approved'?'Aprovação eletrônica registrada com usuário, data e hash do documento.':'Documento devolvido para correção; a decisão ficou registrada.')}catch{onToast('A aprovação não foi salva. Atualize a fila e verifique seu acesso de gestor.')}finally{setBusy('')}}
 return <><div className="page-heading"><div><div className="eyebrow">APROVAÇÃO AUTENTICADA</div><h1>Aprovações de gestores</h1><p>O gestor revisa e aprova com sua própria conta. Cada decisão guarda data, responsável, comentário e hash do arquivo.</p></div><span className="tag tag-review"><ShieldCheck size={14}/>{docs.length} pendentes</span></div>{!canApprove&&<div className="import-note"><ShieldCheck size={17}/><span>Esta fila é visível para consulta; somente administradores e gestores designados podem aprovar.</span></div>}{loading?<div className="panel">Carregando documentos…</div>:docs.length===0?<div className="panel empty-review"><ClipboardCheck size={28}/><h2>Fila de aprovação vazia</h2><p>Notas confirmadas e vinculadas a pedidos aparecerão aqui.</p></div>:<div className="workflow-cards">{docs.map(d=><article className="panel approval-card" key={d.id}><div className="approval-card-title"><div className="file-icon"><ClipboardCheck size={17}/></div><div><strong>{d.original_name}</strong><span>Pedido {d.purchase_orders?.order_number??'—'} · {d.purchase_orders?.supplier_name??'Fornecedor'} · {d.work_units?.name??'Obra'}</span><small>SHA-256: {d.sha256}</small></div><span className="billing-badge">{d.purchase_orders?.billing_type==='direct'?'Direto':'Fibra'}</span></div><label>Comentário da decisão<textarea rows={2} value={comments[d.id]??''} onChange={e=>setComments(c=>({...c,[d.id]:e.target.value}))} placeholder="Observação opcional para a trilha de auditoria"/></label><div className="approval-actions"><button className="button button-secondary" disabled={!canApprove||busy===d.id} onClick={()=>void decide(d.id,'rejected')}>Devolver para correção</button><button className="button button-primary" disabled={!canApprove||busy===d.id} onClick={()=>void decide(d.id,'approved')}><Check size={15}/>{busy===d.id?'Registrando…':'Aprovar documento'}</button></div></article>)}</div>}</>
}

function normalizeHeader(header:unknown){return String(header??'').toLocaleLowerCase('pt-BR').normalize('NFD').replace(/[\u0300-\u036f]/g,'')}
function paymentColumnIndexes(headers:unknown[]){const normalized=headers.map(normalizeHeader);const find=(opts:string[])=>normalized.findIndex(h=>opts.some(o=>h.includes(o)));const indexes={date:find(['data','date']),amount:find(['valor','amount','credito']),description:find(['descricao','historico','description','memo']),reference:find(['referencia','documento','pedido','reference'])};if(indexes.date<0||indexes.amount<0||indexes.description<0)throw new Error('Cabeçalhos necessários: data, valor e descrição.');return indexes}
function normalizePaymentDate(value:unknown){if(value instanceof Date&&!Number.isNaN(value.valueOf()))return value.toISOString().slice(0,10);if(typeof value==='number'&&Number.isFinite(value)){const date=new Date(Date.UTC(1899,11,30)+Math.floor(value)*86400000);return date.toISOString().slice(0,10)}const raw=String(value??'').trim();return /^\d{2}\/\d{2}\/\d{4}$/.test(raw)?`${raw.slice(6)}-${raw.slice(3,5)}-${raw.slice(0,2)}`:raw.slice(0,10)}
function normalizePaymentAmount(value:unknown){if(typeof value==='number'&&Number.isFinite(value))return Math.round(Math.abs(value)*100);const raw=String(value??'').replace(/R\$|\s/g,'');const normalized=raw.includes(',')?raw.replace(/\./g,'').replace(',','.'):raw;return Math.round(Math.abs(Number(normalized))*100)}
function normalizePaymentRows(headers:unknown[], rows:unknown[][]){const columns=paymentColumnIndexes(headers);return rows.filter(row=>row.some(value=>String(value??'').trim())).map((row,index)=>{const date=normalizePaymentDate(row[columns.date]);const amount=normalizePaymentAmount(row[columns.amount]);const description=String(row[columns.description]??'').trim();if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(amount)||amount<=0||!description)throw new Error(`Linha ${index+2}: data, valor ou descrição inválidos.`);return {transaction_date:date,amount_cents:amount,description:description.slice(0,500),reference:columns.reference>=0?String(row[columns.reference]??'').trim().slice(0,200)||null:null}})}
function parsePaymentCsv(text:string){const lines=text.replace(/^\uFEFF/,'').split(/\r?\n/).filter(line=>line.trim());if(lines.length<2)throw new Error('Arquivo sem linhas de pagamento.');const delimiter=(lines[0].match(/;/g)?.length??0)>(lines[0].match(/,/g)?.length??0)?';':',';const split=(line:string)=>{const out:string[]=[];let cur='',quoted=false;for(let i=0;i<line.length;i++){const c=line[i];if(c==='"'&&line[i+1]==='"'&&quoted){cur+='"';i++}else if(c==='"')quoted=!quoted;else if(c===delimiter&&!quoted){out.push(cur.trim());cur=''}else cur+=c}out.push(cur.trim());return out};const headers=split(lines[0]);return normalizePaymentRows(headers,lines.slice(1).map(split))}
async function readPaymentFile(file:File){if(/\.csv$/i.test(file.name))return parsePaymentCsv(await file.text());if(/\.xlsx$/i.test(file.name)){const {default:ExcelJSRuntime}=await import('exceljs');const book=new ExcelJSRuntime.Workbook();await book.xlsx.load(await file.arrayBuffer());const sheet=book.worksheets[0];if(!sheet)throw new Error('Planilha sem aba.');const rows:unknown[][]=[];sheet.eachRow((row)=>{const cells=row.values as ExcelJS.CellValue[];rows.push(cells.slice(1))});if(rows.length<2)throw new Error('Arquivo sem linhas de pagamento.');return normalizePaymentRows(rows[0],rows.slice(1))}throw new Error('Selecione um arquivo CSV ou XLSX.')}

export function ReconciliationPage({organizationId,userId,canFinance,onToast}:Props){
 const [units,setUnits]=useState<Unit[]>([]);const [unit,setUnit]=useState('');const [transactions,setTransactions]=useState<any[]>([]);const [installments,setInstallments]=useState<any[]>([]);const [match,setMatch]=useState<Record<string,string>>({});const [busy,setBusy]=useState(false)
 const refresh=async()=>{const db=client();const [u,t,i]=await Promise.all([db.from('work_units').select('id,name,kind,active').eq('organization_id',organizationId).eq('active',true).order('name'),db.from('payment_transactions').select('id,transaction_date,amount_cents,description,reference,status,work_unit_id').eq('organization_id',organizationId).order('transaction_date',{ascending:false}).limit(200),db.from('installments').select('id,installment_number,due_date,amount_cents,paid_cents,obligations!inner(supplier_name,document_number,work_unit_id)').eq('organization_id',organizationId).eq('status','open')]);if(u.error)throw u.error;if(t.error)throw t.error;if(i.error)throw i.error;setUnits(u.data as Unit[]);setUnit(old=>old||u.data?.[0]?.id||'');setTransactions(t.data??[]);setInstallments(i.data??[])}
 useEffect(()=>{void refresh().catch(()=>onToast('Não foi possível carregar conciliação.'))},[organizationId])
 const visible=transactions.filter(t=>!unit||t.work_unit_id===unit);const open=installments.filter(i=>!unit||i.obligations?.work_unit_id===unit)
 const importFile=async(e:React.ChangeEvent<HTMLInputElement>)=>{const file=e.target.files?.[0];e.target.value='';if(!file)return;if(!unit){onToast('Escolha a obra ou Sede antes de importar.');return}if(!canFinance){onToast('Somente financeiro da unidade pode importar pagamentos.');return}setBusy(true);try{const rows=await readPaymentFile(file);const digest=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());const sha=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');const db=client();const {data:batch,error}=await db.from('payment_import_batches').insert({organization_id:organizationId,work_unit_id:unit,original_name:file.name,sha256:sha,row_count:rows.length,imported_by:userId}).select('id').single();if(error)throw error;const {error:rowsError}=await db.from('payment_transactions').insert(rows.map(row=>({...row,organization_id:organizationId,work_unit_id:unit,batch_id:batch.id,imported_by:userId})));if(rowsError)throw rowsError;await refresh();onToast(`${rows.length} pagamentos importados; valores não foram conciliados automaticamente.`)}catch(err){onToast(err instanceof Error?err.message:'Falha ao importar. Confira o CSV/XLSX e tente novamente.')}finally{setBusy(false)}}
 const reconcile=async(id:string)=>{if(!match[id]){onToast('Selecione uma parcela para conciliar.');return}setBusy(true);try{const {error}=await client().rpc('reconcile_payment_transaction',{p_transaction_id:id,p_installment_id:match[id]});if(error)throw error;await refresh();onToast('Pagamento conciliado e auditado.')}catch{onToast('A conciliação foi recusada: confira unidade, valor restante e permissões.')}finally{setBusy(false)}}
 return <><div className="page-heading"><div><div className="eyebrow">CONCILIAÇÃO FINANCEIRA</div><h1>Importar pagamentos</h1><p>Importe extratos CSV/XLSX, confira as linhas e vincule cada crédito à parcela correta.</p></div><span className="tag tag-review"><WalletCards size={14}/>{visible.filter(x=>x.status==='unmatched').length} sem vínculo</span></div><div className="panel reconciliation-toolbar"><label>Unidade<select value={unit} onChange={e=>setUnit(e.target.value)}>{units.map(u=><option key={u.id} value={u.id}>{u.name}</option>)}</select></label><label className="button button-primary"><FileSpreadsheet size={16}/>{busy?'Processando…':'Importar CSV ou Excel'}<input hidden type="file" accept=".csv,.xlsx" onChange={e=>void importFile(e)} disabled={busy||!canFinance}/></label><button className="button button-secondary" onClick={()=>void refresh()}><RefreshCw size={15}/>Atualizar</button></div>{!canFinance&&<div className="import-note"><ShieldCheck size={17}/><span>Conciliação editável apenas pelo administrador e pelo financeiro designado para a unidade.</span></div>}<div className="workflow-cards">{visible.length===0?<div className="panel empty-upload">Ainda não há pagamentos importados para esta unidade.</div>:visible.map(t=><article className="panel reconciliation-row" key={t.id}><div className="reconciliation-main"><span className="billing-badge">{new Date(`${t.transaction_date}T12:00:00`).toLocaleDateString('pt-BR')}</span><h3>{t.description}</h3><p>{t.reference||'Sem referência'}</p></div><strong>{money(t.amount_cents)}</strong>{t.status==='reconciled'?<span className="status-pill paid">Conciliado</span>:<><label>Vincular parcela<select value={match[t.id]??''} onChange={e=>setMatch(m=>({...m,[t.id]:e.target.value}))}><option value="">Escolha a obrigação</option>{open.map(i=><option key={i.id} value={i.id}>{i.obligations?.supplier_name} · {i.obligations?.document_number??'sem número'} · {i.installment_number} · saldo {money(Number(i.amount_cents)-Number(i.paid_cents))} · venc. {i.due_date??'—'}</option>)}</select></label><button className="button button-primary button-small" disabled={!canFinance||busy||!match[t.id]} onClick={()=>void reconcile(t.id)}>Conciliar</button></>}</article>)}</div><p className="workflow-footnote">A importação é genérica por arquivo. Integração direta com banco não está habilitada; linhas sem correspondência não alteram parcelas até uma conciliação manual.</p></>
}

export function WorkAccessPage({organizationId,userId,canAdmin,onToast}:Props){
 const [units,setUnits]=useState<Unit[]>([]);const [members,setMembers]=useState<any[]>([]);const [assignments,setAssignments]=useState<any[]>([]);const [name,setName]=useState('');const [kind,setKind]=useState<'work'|'headquarters'>('work');const [email,setEmail]=useState('');const [selected,setSelected]=useState('');const [accessRole,setAccessRole]=useState('manager');const [saving,setSaving]=useState(false)
 const refresh=async()=>{const db=client();const [u,m]=await Promise.all([db.from('work_units').select('id,name,kind,active').eq('organization_id',organizationId).order('name'),db.from('organization_members').select('user_id,role,created_at').eq('organization_id',organizationId).order('created_at')]);if(u.error)throw u.error;if(m.error)throw m.error;setUnits(u.data as Unit[]);setMembers(m.data??[]);setSelected(old=>old||u.data?.[0]?.id||'');if(canAdmin){const {data:{session}}=await db.auth.getSession();if(session){const {data,error}=await db.functions.invoke('manage-work-access',{body:{action:'list',organization_id:organizationId},headers:{Authorization:`Bearer ${session.access_token}`}});if(error||data?.error)throw error??new Error(data?.error);setAssignments(data?.assignments??[])}else setAssignments([])}else setAssignments([])}
 useEffect(()=>{void refresh().catch(()=>onToast('Não foi possível carregar a administração.'))},[organizationId])
 const createUnit=async(e:React.FormEvent)=>{e.preventDefault();if(!canAdmin||!name.trim())return;setSaving(true);try{const {error}=await client().from('work_units').insert({organization_id:organizationId,name:name.trim(),kind,created_by:userId});if(error)throw error;setName('');await refresh();onToast('Unidade cadastrada.')}catch{onToast('Não foi possível cadastrar. Verifique se o nome já existe.')}finally{setSaving(false)}}
 const invite=async(e:React.FormEvent)=>{e.preventDefault();if(!canAdmin||!selected||!email.trim())return;setSaving(true);try{const {data:{session}}=await client().auth.getSession();if(!session?.access_token)throw new Error('Sessão expirada');const {data,error}=await client().functions.invoke('manage-work-access',{body:{organization_id:organizationId,email:email.trim(),work_unit_id:selected,work_role:accessRole},headers:{Authorization:`Bearer ${session.access_token}`}});if(error||data?.error)throw error??new Error(data?.error);setEmail('');await refresh();onToast(data?.invited?'Convite enviado e acesso por unidade configurado.':'Acesso vinculado ao usuário existente.')}catch{onToast('Não foi possível convidar ou vincular. Verifique o deploy da função e o e-mail.')}finally{setSaving(false)}}
 const visibleMembers=useMemo(()=>members, [members])
 const roleName=(role:string)=>role==='manager'?'Gestor':role==='finance'?'Financeiro':role==='operator'?'Operação':'Consulta'
 const changeAssignment=async(userIdValue:string,workUnitId:string,nextRole:string|null)=>{try{const db=client();const query=nextRole?db.from('work_unit_members').update({role:nextRole}).eq('organization_id',organizationId).eq('work_unit_id',workUnitId).eq('user_id',userIdValue):db.from('work_unit_members').delete().eq('organization_id',organizationId).eq('work_unit_id',workUnitId).eq('user_id',userIdValue);const {error}=await query;if(error)throw error;await refresh();onToast(nextRole?'Permissão atualizada.':'Acesso removido desta unidade.')}catch{onToast('Não foi possível alterar o acesso. Atualize e tente novamente.')}}
 return <><div className="page-heading"><div><div className="eyebrow">ACESSO POR UNIDADE</div><h1>Obras, sede e usuários</h1><p>Administre unidades, convide pessoas e ajuste as permissões por obra. Usuários convidados definem a própria senha pelo link do e-mail.</p></div><span className="tag tag-review"><Users size={14}/>{members.length} usuários</span></div>{!canAdmin&&<div className="import-note"><ShieldCheck size={17}/><span>Somente a administradora pode criar unidades, convidar usuários e mudar permissões.</span></div>}<div className="workflow-admin-grid"><form className="panel workflow-form" onSubmit={createUnit}><div className="panel-header"><div><h2>Cadastrar unidade</h2><p>Inclua obra ou Sede para filtrar pedidos e dados financeiros.</p></div></div><label>Nome<input value={name} onChange={e=>setName(e.target.value)} placeholder="Ex.: Obra Hospital Central" required disabled={!canAdmin}/></label><label>Tipo<select value={kind} onChange={e=>setKind(e.target.value as 'work'|'headquarters')} disabled={!canAdmin}><option value="work">Obra</option><option value="headquarters">Sede</option></select></label><button className="button button-primary" disabled={!canAdmin||saving}>Criar unidade <Plus size={15}/></button><div className="unit-list">{units.map(u=><div key={u.id}><span>{u.kind==='headquarters'?'Sede':'Obra'}</span><strong>{u.name}</strong></div>)}</div></form><form className="panel workflow-form" onSubmit={invite}><div className="panel-header"><div><h2>Convidar e liberar acesso</h2><p>O convite é enviado por e-mail; não crie nem envie senha compartilhada.</p></div></div><label>E-mail do usuário<input type="email" value={email} onChange={e=>setEmail(e.target.value)} required placeholder="pessoa@fibra.com.br" disabled={!canAdmin}/></label><label>Unidade<select value={selected} onChange={e=>setSelected(e.target.value)} disabled={!canAdmin}>{units.map(u=><option key={u.id} value={u.id}>{u.name}</option>)}</select></label><label>Permissão<select value={accessRole} onChange={e=>setAccessRole(e.target.value)} disabled={!canAdmin}><option value="manager">Gestor da obra · aprova notas</option><option value="finance">Financeiro · concilia pagamentos</option><option value="operator">Operação · pedidos e documentos</option><option value="viewer">Consulta</option></select></label><button className="button button-primary" disabled={!canAdmin||saving||!selected}>{saving?'Salvando…':'Enviar convite / liberar'} <ArrowRight size={15}/></button><div className="unit-list"><strong>Membros da organização</strong>{visibleMembers.map(m=><div key={m.user_id}><span>{m.role==='administrator'?'Administradora':m.role==='viewer'?'Consulta':'Operação'}</span><strong>{m.user_id===userId?'Você':`Usuário ${m.user_id.slice(0,8)}`}</strong></div>)}</div></form></div><section className="panel workflow-form access-assignments"><div className="panel-header"><div><h2>Permissões por obra</h2><p>Altere ou remova o acesso de cada usuário em uma unidade.</p></div></div>{assignments.length===0?<p>Nenhum perfil de obra configurado ainda.</p>:assignments.map(a=><div className="access-assignment" key={`${a.user_id}-${a.work_unit_id}`}><div><strong>{a.email??(a.user_id===userId?'Você':`Usuário ${a.user_id.slice(0,8)}`)}</strong><span>{units.find(u=>u.id===a.work_unit_id)?.name??'Unidade'} · {roleName(a.role)}</span></div><select value={a.role} aria-label={`Permissão para ${a.email??a.user_id}`} disabled={!canAdmin||saving} onChange={e=>void changeAssignment(a.user_id,a.work_unit_id,e.target.value)}><option value="manager">Gestor</option><option value="finance">Financeiro</option><option value="operator">Operação</option><option value="viewer">Consulta</option></select><button className="button button-secondary button-small" disabled={!canAdmin||saving} onClick={()=>void changeAssignment(a.user_id,a.work_unit_id,null)}>Remover acesso</button></div>)}</section></>
}
