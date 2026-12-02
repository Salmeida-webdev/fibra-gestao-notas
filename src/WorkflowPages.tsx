import { useEffect, useMemo, useState } from 'react'
import type ExcelJS from 'exceljs'
import { ArrowRight, Check, CircleDollarSign, ClipboardCheck, FileSpreadsheet, Plus, RefreshCw, ShieldCheck, Users, WalletCards } from 'lucide-react'
import { supabase } from './lib/supabase'
import { guessOrderColumns, parseOrderAmountCents, parseOrderCsv, type OrderImportColumn, type OrderImportColumnMap, type ParsedOrderSheet } from './domain/order-import'

type Unit = { id: string; name: string; kind: 'work' | 'headquarters'; active: boolean }
type Order = { id: string; order_number: string; supplier_name: string; billing_type: 'fibra' | 'direct'; status: string; description: string | null; amount_cents: number | null; work_unit_id: string; work_units?: { name: string } }
type Props = { organizationId: string; userId: string; role: string; canAdmin: boolean; canWrite: boolean; canApprove: boolean; canFinance: boolean; onToast: (text: string) => void }
const money = (n: number | null) => n === null ? 'Sem previsão' : new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(n / 100)
const MAX_ORDER_SHEET_BYTES = 10 * 1024 * 1024
const MAX_ORDER_SHEET_ROWS = 2000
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

  const refresh = async () => {
    const db = client()
    const [unitsResult, ordersResult] = await Promise.all([
      db.from('work_units').select('id,name,kind,active').eq('organization_id', organizationId).eq('active', true).order('name'),
      db.from('purchase_orders').select('id,order_number,supplier_name,billing_type,status,description,amount_cents,work_unit_id,work_units(name)')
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
    <div className="page-heading"><div><div className="eyebrow">PEDIDOS COMO ORIGEM</div><h1>Faturamento</h1><p>Cadastre os pedidos Fibra e Direto antes da leitura. Depois, vincule cada nota ao pedido correto.</p></div><span className="tag tag-review"><CircleDollarSign size={14}/>{orders.length} pedidos</span></div>
    <div className="workflow-switch"><button className={kind === 'fibra' ? 'selected' : ''} onClick={() => setKind('fibra')}>Faturamento Fibra</button><button className={kind === 'direct' ? 'selected' : ''} onClick={() => setKind('direct')}>Faturamento Direto</button></div>
    {!canWrite && <div className="import-note"><ShieldCheck size={17}/><span>Seu perfil pode consultar os pedidos, mas não pode cadastrar ou importar nesta unidade.</span></div>}
    {canWrite && <form className="panel workflow-form" onSubmit={create}>
      <div className="panel-header"><div><div className="panel-kicker">{kind === 'direct' ? 'FATURAMENTO DIRETO' : 'FATURAMENTO FIBRA'}</div><h2>Novo pedido</h2><p>Informe o número e o fornecedor. Valor previsto e descrição podem ficar em branco.</p></div><Plus size={19}/></div>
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
      <div className="panel-header"><div><div className="panel-kicker">ENTRADA EM LOTE</div><h2>Importar planilha de pedidos</h2><p>Importe a planilha da modalidade selecionada. As colunas de número e fornecedor são obrigatórias; Fibra e Direto entram separados.</p></div><FileSpreadsheet size={20}/></div>
      <div className="spreadsheet-import-controls"><label>Obra / unidade<select value={importUnit} onChange={(event) => setImportUnit(event.target.value)} disabled={units.length === 0}><option value="">Selecione</option>{units.map((unit) => <option key={unit.id} value={unit.id}>{unit.name}{unit.kind === 'headquarters' ? ' · Sede' : ''}</option>)}</select></label><label className="button button-secondary"><FileSpreadsheet size={16}/>{sheetName || 'Selecionar CSV/XLSX'}<input type="file" accept=".csv,.xlsx" disabled={!units.length || importing} onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void readSpreadsheet(file) }}/></label></div><p className="order-form-hint">Limite por arquivo: 10 MB e 2.000 pedidos. Fibra e Direto são importados separadamente.</p>
      {!sheet && !importError && <p className="order-form-hint">A modalidade atual é <strong>{kind === 'direct' ? 'Faturamento Direto' : 'Faturamento Fibra'}</strong>. O sistema sugere os vínculos de coluna e permite revisá-los antes de salvar.</p>}
      {importError && <div className="review-warning" role="alert"><ShieldCheck size={16}/><span>{importError}</span></div>}
      {sheet && <><div className="spreadsheet-column-map">{columnSelector('orderNumber', 'Número do pedido')}{columnSelector('supplier', 'Fornecedor')}{columnSelector('amount', 'Valor previsto', true)}{columnSelector('description', 'Descrição', true)}</div><div className="spreadsheet-preview-list"><strong>Prévia · {sheet.rows.length} linhas</strong>{sheet.rows.slice(0, 5).map((row, index) => <div key={index}><span>{columns.orderNumber === null ? 'Pedido não mapeado' : row[columns.orderNumber] || 'Sem número'}</span><span>{columns.supplier === null ? 'Fornecedor não mapeado' : row[columns.supplier] || 'Sem fornecedor'}</span><strong>{columns.amount === null ? 'Sem previsão' : row[columns.amount] || '—'}</strong></div>)}{sheet.rows.length > 5 && <small>+ {sheet.rows.length - 5} linhas na planilha</small>}</div><button className="button button-primary" onClick={() => void importSpreadsheet()} disabled={importing || !importUnit}>{importing ? 'Importando pedidos…' : `Importar para ${kind === 'direct' ? 'Faturamento Direto' : 'Faturamento Fibra'}`} <ArrowRight size={15}/></button></>}
    </section>}
    <div className="workflow-cards">{loading ? <div className="panel">Carregando pedidos…</div> : filtered.length === 0 ? <div className="panel order-empty-card"><CircleDollarSign size={22}/><div><strong>Nenhum pedido de {kind === 'direct' ? 'Faturamento Direto' : 'Faturamento Fibra'} cadastrado</strong><span>Cadastre um pedido acima ou importe a planilha para liberar a leitura das notas.</span></div></div> : filtered.map((order) => <article className="panel workflow-order" key={order.id}><div><span className={`billing-badge ${order.billing_type}`}>{order.billing_type === 'direct' ? 'Faturamento Direto' : 'Faturamento Fibra'}</span><h3>Pedido {order.order_number}</h3><p>{order.supplier_name} · {order.work_units?.name ?? units.find((unit) => unit.id === order.work_unit_id)?.name ?? 'Unidade'}</p>{order.description && <small>{order.description}</small>}</div><div className="workflow-order-meta"><strong>{money(order.amount_cents)}</strong><span>{order.status === 'billed' ? 'Faturado' : order.status === 'partially_billed' ? 'Parcial' : 'Em andamento'}</span></div></article>)}</div>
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
