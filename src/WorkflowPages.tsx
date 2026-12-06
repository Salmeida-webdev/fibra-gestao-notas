import { useEffect, useMemo, useState } from 'react'
import type ExcelJS from 'exceljs'
import { ArrowRight, Check, CircleDollarSign, ClipboardCheck, FileSpreadsheet, FileText, Plus, RefreshCw, ShieldCheck, Trash2, Upload, Users, WalletCards } from 'lucide-react'
import { parseMoneyCents } from './domain/money'
import { readPurchaseOrderPdf } from './domain/order-pdf-reader'
import { safeStorageFileName } from './domain/storage-key'
import { supabase } from './lib/supabase'

type Unit = { id: string; name: string; kind: 'work' | 'headquarters'; active: boolean }
type Order = { id: string; order_number: string; supplier_name: string; billing_type: 'fibra' | 'direct'; status: string; description: string | null; amount_cents: number | null; work_unit_id: string; source_document_path?: string | null; source_document_name?: string | null; work_units?: { name: string } }
type Props = { organizationId: string; userId: string; role: string; canAdmin: boolean; canWrite: boolean; canApprove: boolean; canFinance: boolean; onToast: (text: string) => void }
const money = (n: number | null) => n === null ? 'Sem previsão' : new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(n / 100)
function client() { if (!supabase) throw new Error('SUPABASE_NOT_CONFIGURED'); return supabase }

export function OrdersPage({ organizationId, userId, canWrite, onToast }: Props) {
  const [units, setUnits] = useState<Unit[]>([]); const [orders, setOrders] = useState<Order[]>([]); const [kind, setKind] = useState<'fibra' | 'direct'>('fibra')
  const [form, setForm] = useState({ work_unit_id: '', order_number: '', supplier_name: '', description: '', amount: '', billing_type: 'fibra' as 'fibra' | 'direct' })
  const [loading, setLoading] = useState(true); const [saving, setSaving] = useState(false)
  const [entryMode, setEntryMode] = useState<'manual' | 'pdf'>('manual')
  const [selectedFiles, setSelectedFiles] = useState<File[]>([])
  const [processing, setProcessing] = useState(false)
  const [progress, setProgress] = useState<Record<string, string>>({})
  const [drafts, setDrafts] = useState<Array<{ id: string; import_id?: string; work_unit_id: string; billing_type: 'fibra' | 'direct'; filename: string; preview_url?: string; order_number: string; supplier_name: string; description: string; amount: string; page_number: number | null; status: 'review' | 'saved' | 'error'; error?: string }>>([])
  const refresh = async () => { const db = client(); const [u,o] = await Promise.all([db.from('work_units').select('id,name,kind,active').eq('organization_id',organizationId).eq('active',true).order('name'),db.from('purchase_orders').select('id,order_number,supplier_name,billing_type,status,description,amount_cents,work_unit_id,work_units(name)').eq('organization_id',organizationId).neq('status','cancelled').order('created_at',{ascending:false})]); if(u.error) throw u.error; if(o.error) throw o.error; setUnits(u.data as Unit[]); setOrders(o.data as unknown as Order[]); setForm(f=>({...f,work_unit_id:f.work_unit_id || u.data?.[0]?.id || ''})) }
  useEffect(()=>{ void refresh().catch(()=>onToast('Não foi possível carregar pedidos e obras.')).finally(()=>setLoading(false)) },[organizationId])
  const filtered = orders.filter(o=>o.billing_type===kind)
  const create = async (event: React.FormEvent) => { event.preventDefault(); if(!form.work_unit_id||!form.order_number.trim()||!form.supplier_name.trim()){onToast('Informe obra, número do pedido e fornecedor.');return}; setSaving(true); try { const amount = form.amount.trim() ? parseMoneyCents(form.amount) : null; if(form.amount.trim()&&amount===null)throw new Error('Valor inválido. Use o formato 1.234,56.'); const {error}=await client().from('purchase_orders').insert({organization_id:organizationId,work_unit_id:form.work_unit_id,order_number:form.order_number.trim(),supplier_name:form.supplier_name.trim(),description:form.description.trim()||null,amount_cents:amount,billing_type:form.billing_type,created_by:userId}); if(error) throw error; setForm(f=>({...f,order_number:'',supplier_name:'',description:'',amount:''})); setKind(form.billing_type); await refresh(); onToast('Pedido cadastrado. Ele agora é o ponto de partida do faturamento.') } catch(err) {onToast(err instanceof Error&&err.message.startsWith('Valor inválido')?err.message:'Não foi possível salvar o pedido. Confira se o número já existe nessa obra.')} finally {setSaving(false)} }

  const chooseFiles = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (!files.length) return
    const invalid = files.find(file => !file.name.toLocaleLowerCase().endsWith('.pdf') || file.type && file.type !== 'application/pdf')
    if (invalid) { onToast(`“${invalid.name}” não parece ser um PDF. Selecione somente pedidos em PDF.`); return }
    const tooLarge = files.find(file => file.size <= 0 || file.size > 50 * 1024 * 1024)
    if (tooLarge) { onToast(`“${tooLarge.name}” excede o limite de 50 MB por arquivo.`); return }
    if (files.length + selectedFiles.length > 100) { onToast('O limite é de 100 PDFs por lote.'); return }
    setSelectedFiles(current => [...current, ...files])
  }

  const processPdf = async (file: File, workUnitId: string, billingType: 'fibra' | 'direct') => {
    const db = client()
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
    const sha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
    const existing = await db.from('purchase_order_imports').select('id,status,storage_path,provider_operation_id,extraction_data,work_unit_id,billing_type').eq('organization_id', organizationId).eq('sha256', sha256).maybeSingle()
    if (existing.error) throw existing.error
    if (existing.data?.status === 'created') throw new Error('Os pedidos deste PDF já foram cadastrados.')
    const importId = existing.data?.id ?? crypto.randomUUID()
    const targetWorkUnitId = existing.data?.work_unit_id ?? workUnitId
    const targetBillingType = (existing.data?.billing_type as 'fibra'|'direct' | undefined) ?? billingType
    const safeName = safeStorageFileName(file.name, 'pedido.pdf')
    const storagePath = existing.data?.storage_path ?? `${organizationId}/${targetWorkUnitId}/order-imports/${importId}/${safeName}`
    let alreadyRunning = existing.data?.status === 'processing' && Boolean(existing.data.provider_operation_id)
    let cachedOrders: Array<{ order_number?: string | null; supplier_name?: string | null; description?: string | null; total_amount?: string | null; billing_type?: 'fibra' | 'direct' | null; page_number?: number | null }> = []
    if (existing.data?.status === 'review_required') {
      const cached = (existing.data.extraction_data as { orders?: unknown[] } | null)?.orders
      cachedOrders = Array.isArray(cached) ? cached as typeof cachedOrders : []
      if (cachedOrders.length) return makeDrafts(cachedOrders, importId, file, existing.data.work_unit_id, existing.data.billing_type)
    }
    if (!alreadyRunning) {
      const uploaded = await db.storage.from('financial-documents').upload(storagePath, file, { contentType: 'application/pdf', upsert: Boolean(existing.data) })
      if (uploaded.error) throw uploaded.error
      if (existing.data) {
        const reset = await db.from('purchase_order_imports').update({ status: 'uploaded', provider_operation_id: null, extraction_data: {}, error_code: null, created_count: 0, work_unit_id: targetWorkUnitId, billing_type: targetBillingType, original_name: file.name.slice(0, 255), size_bytes: file.size }).eq('id', importId).eq('organization_id', organizationId)
        if (reset.error) throw reset.error
      } else {
        const inserted = await db.from('purchase_order_imports').insert({
          id: importId, organization_id: organizationId, work_unit_id: workUnitId, created_by: userId,
          original_name: file.name.slice(0, 255), storage_path: storagePath, sha256, size_bytes: file.size, billing_type: billingType,
        })
        if (inserted.error) { await db.storage.from('financial-documents').remove([storagePath]); throw inserted.error }
      }
    }
    const saveLocalExtraction = async (parsed: Awaited<ReturnType<typeof readPurchaseOrderPdf>>) => {
      const localOrder = {
        order_number: parsed.orderNumber || null,
        supplier_name: parsed.supplierName || null,
        description: parsed.description,
        total_amount: parsed.amountCents === null ? null : (parsed.amountCents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
        billing_type: parsed.billingType,
        page_number: 1,
      }
      const saved = await db.from('purchase_order_imports').update({
        status: 'review_required', provider_operation_id: null,
        extraction_data: { orders: [localOrder], reader: parsed.source }, error_code: null,
      }).eq('id', importId).eq('organization_id', organizationId)
      if (saved.error) throw new Error('A leitura foi feita, mas não foi possível salvar a conferência. Tente novamente.')
      return makeDrafts([localOrder], importId, file, targetWorkUnitId, targetBillingType)
    }

    let localRead: Awaited<ReturnType<typeof readPurchaseOrderPdf>> | null = null
    if (!alreadyRunning) {
      try { localRead = await readPurchaseOrderPdf(file) } catch { /* A leitura complementar do servidor tenta recuperar o PDF. */ }
      // Text based Fibra order PDFs are more reliable with the local layout-aware reader and do not need an external OCR charge.
      if (localRead?.orderNumber && localRead.supplierName && localRead.amountCents !== null && localRead.billingType) {
        return await saveLocalExtraction(localRead)
      }
    }

    const invoke = async (action: 'start' | 'poll') => {
      const result = await db.functions.invoke('process-purchase-order-import', { body: { action, organization_id: organizationId, import_id: importId } })
      if (result.error) throw new Error(action === 'start' ? 'Não foi possível iniciar a leitura. Verifique a configuração da leitura de PDFs.' : 'Não foi possível consultar o andamento da leitura.')
      if (result.data?.error_code) throw new Error(result.data.error_code)
      return result.data
    }
    try {
      let result = alreadyRunning ? { status: 'processing' } : await invoke('start')
      for (let attempt = 0; result?.status === 'processing' && attempt < 100; attempt += 1) {
        await new Promise(resolve => window.setTimeout(resolve, 2000))
        result = await invoke('poll')
      }
      if (result?.status !== 'completed') throw new Error(result?.error_code || 'A leitura demorou mais que o esperado. Tente novamente mais tarde.')
      const extracted = Array.isArray(result.orders) ? result.orders as Array<{ order_number?: string | null; supplier_name?: string | null; description?: string | null; total_amount?: string | null; billing_type?: 'fibra'|'direct'|null; page_number?: number | null }> : []
      if (!extracted.length) throw new Error('Nenhum pedido foi identificado neste arquivo. Confira se é um pedido de compra em PDF.')
      return makeDrafts(extracted, importId, file, targetWorkUnitId, targetBillingType)
    } catch (error) {
      if (localRead?.orderNumber && localRead.supplierName) return await saveLocalExtraction(localRead)
      throw error
    }
  }

  const makeDrafts = (extracted: Array<{ order_number?: string | null; supplier_name?: string | null; description?: string | null; total_amount?: string | null; billing_type?: 'fibra'|'direct'|null; page_number?: number | null }>, importId: string, file: File, workUnitId: string, billingType: 'fibra'|'direct') => {
    const previewUrl = URL.createObjectURL(file)
    return extracted.map((item, index) => ({
      id: `${importId}-${index}`, import_id: importId, work_unit_id: workUnitId, billing_type: item.billing_type ?? billingType, filename: file.name, preview_url: previewUrl,
      order_number: item.order_number ?? '', supplier_name: item.supplier_name ?? '',
      description: item.description ?? '', amount: (item.total_amount ?? '').replace(/R\$|\s/g, ''), page_number: item.page_number ?? null,
      status: 'review' as const,
    }))
  }

  const readSelected = async () => {
    if (!canWrite) { onToast('Você não tem permissão para cadastrar pedidos nesta unidade.'); return }
    if (!form.work_unit_id) { onToast('Escolha a obra ou Sede antes de ler os pedidos.'); return }
    if (!selectedFiles.length) { onToast('Selecione um ou mais PDFs de pedidos.'); return }
    const batch = [...selectedFiles]
    setSelectedFiles([]); setProcessing(true)
    setProgress(Object.fromEntries(batch.map(file => [file.name, 'Aguardando leitura'])))
    const results: typeof drafts = []
    let cursor = 0
    const worker = async () => {
      while (cursor < batch.length) {
        const file = batch[cursor++]
        setProgress(current => ({ ...current, [file.name]: 'Enviando e lendo PDF…' }))
        try {
          const rows = await processPdf(file, form.work_unit_id, form.billing_type)
          results.push(...rows)
          setProgress(current => ({ ...current, [file.name]: `${rows.length} pedido(s) para revisar` }))
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Falha ao processar o PDF.'
          results.push({ id: crypto.randomUUID(), work_unit_id: form.work_unit_id, billing_type: form.billing_type, filename: file.name, preview_url: URL.createObjectURL(file), order_number: '', supplier_name: '', description: '', amount: '', page_number: null, status: 'error', error: message })
          setProgress(current => ({ ...current, [file.name]: `Falha: ${message}` }))
        }
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(2, batch.length) }, () => worker()))
      setDrafts(current => [...current, ...results])
      const successes = results.filter(row => row.status === 'review').length
      onToast(successes ? `${successes} pedido(s) preparado(s) para conferência. Nada foi cadastrado ainda.` : 'Nenhum pedido foi preparado. Confira as mensagens ao lado dos arquivos.')
    } finally { setProcessing(false) }
  }

  const updateDraft = (id: string, field: 'order_number' | 'supplier_name' | 'description' | 'amount' | 'work_unit_id' | 'billing_type', value: string) => {
    setDrafts(current => current.map(row => row.id === id ? { ...row, [field]: value } : row))
  }

  const draftIsDuplicate = (draft: typeof drafts[number]) => {
    if (!draft.order_number.trim()) return false
    const number = draft.order_number.trim().toLocaleLowerCase('pt-BR')
    return orders.some(order => order.work_unit_id === draft.work_unit_id && order.order_number.trim().toLocaleLowerCase('pt-BR') === number)
      || drafts.some(other => other.id !== draft.id && other.status === 'review' && other.work_unit_id === draft.work_unit_id && other.order_number.trim().toLocaleLowerCase('pt-BR') === number)
  }

  const saveReviewed = async () => {
    const ready = drafts.filter(row => row.status === 'review')
    if (!ready.length) { onToast('Não há pedidos prontos para cadastrar.'); return }
    const invalid = ready.find(row => !row.order_number.trim() || !row.supplier_name.trim() || draftIsDuplicate(row) || (row.amount.trim() && parseMoneyCents(row.amount) === null))
    if (invalid) { onToast('Revise os campos obrigatórios, os valores e os números repetidos antes de confirmar.'); return }
    setSaving(true)
    const savedIds: string[] = []
    try {
      const importIds = [...new Set(ready.map(row => row.import_id).filter((id): id is string => Boolean(id)))]
      const sourceByImport = new Map<string, { storage_path: string; original_name: string }>()
      if (importIds.length) {
        const { data, error } = await client().from('purchase_order_imports')
          .select('id,storage_path,original_name')
          .eq('organization_id', organizationId)
          .in('id', importIds)
        if (error) throw new Error('Não foi possível recuperar os PDFs originais dos pedidos.')
        for (const source of data ?? []) sourceByImport.set(source.id, source)
      }
      if (ready.some(row => row.import_id && !sourceByImport.has(row.import_id))) {
        throw new Error('Um PDF original não foi encontrado. Atualize a página e tente novamente.')
      }
      for (const row of ready) {
        const source = row.import_id ? sourceByImport.get(row.import_id) : undefined
        const { error } = await client().from('purchase_orders').insert({
          organization_id: organizationId, work_unit_id: row.work_unit_id,
          order_number: row.order_number.trim(), supplier_name: row.supplier_name.trim(),
          description: row.description.trim() || null, amount_cents: row.amount.trim() ? parseMoneyCents(row.amount) : null,
          billing_type: row.billing_type, created_by: userId,
          source_document_path: source?.storage_path ?? null,
          source_document_name: source?.original_name ?? row.filename,
        })
        if (error) throw new Error(`Pedido ${row.order_number}: ${error.message}`)
        savedIds.push(row.id)
      }
      for (const importId of importIds) {
        const count = drafts.filter(row => row.import_id === importId && (row.status === 'saved' || savedIds.includes(row.id))).length
        const { error } = await client().from('purchase_order_imports').update({ status: 'created', created_count: count }).eq('id', importId).eq('organization_id', organizationId)
        if (error) throw new Error('Os pedidos foram cadastrados, mas o registro da importação não foi atualizado.')
      }
      setDrafts(current => current.map(row => savedIds.includes(row.id) ? { ...row, status: 'saved' } : row))
      setKind(form.billing_type); await refresh()
      onToast(`${savedIds.length} pedido(s) cadastrado(s) após sua conferência.`)
    } catch (error) {
      if (savedIds.length) {
        setDrafts(current => current.map(row => savedIds.includes(row.id) ? { ...row, status: 'saved' } : row))
        await refresh()
      }
      onToast(error instanceof Error ? `${savedIds.length} pedido(s) foram salvos; o restante não foi concluído. ${error.message}` : 'Não foi possível salvar os pedidos restantes.')
    } finally { setSaving(false) }
  }

  return <><div className="page-heading"><div><div className="eyebrow">PEDIDOS COMO ORIGEM</div><h1>Faturamento</h1><p>Cadastre ou acompanhe os pedidos antes de importar notas. O tipo é definido no pedido e não pela leitura automática.</p></div><span className="tag tag-review"><CircleDollarSign size={14}/>{orders.length} pedidos</span></div>
    <div className="workflow-switch"><button className={kind==='fibra'?'selected':''} onClick={()=>{setKind('fibra');setForm(f=>({...f,billing_type:'fibra'}))}}>Faturamento Fibra</button><button className={kind==='direct'?'selected':''} onClick={()=>{setKind('direct');setForm(f=>({...f,billing_type:'direct'}))}}>Faturamento Direto</button></div>
    <div className="workflow-switch entry-switch"><button className={entryMode==='manual'?'selected':''} onClick={()=>setEntryMode('manual')}>Cadastrar manualmente</button><button className={entryMode==='pdf'?'selected':''} onClick={()=>setEntryMode('pdf')}>Ler pedidos em PDF</button></div>
    {entryMode==='manual'&&canWrite&&<form className="panel workflow-form" onSubmit={create}><div className="panel-header"><div><h2>Novo pedido</h2><p>Escolha a modalidade explicitamente. As notas serão vinculadas a este pedido.</p></div><Plus size={19}/></div><div className="workflow-fields"><label>Obra / unidade<select value={form.work_unit_id} onChange={e=>setForm(f=>({...f,work_unit_id:e.target.value}))} required><option value="">Selecione</option>{units.map(u=><option key={u.id} value={u.id}>{u.name}{u.kind==='headquarters'?' · Sede':''}</option>)}</select></label><label>Modalidade<select value={form.billing_type} onChange={e=>setForm(f=>({...f,billing_type:e.target.value as 'fibra'|'direct'}))}><option value="fibra">Faturamento Fibra</option><option value="direct">Faturamento Direto</option></select></label><label>Número do pedido<input value={form.order_number} onChange={e=>setForm(f=>({...f,order_number:e.target.value}))} required maxLength={100}/></label><label>Fornecedor<input value={form.supplier_name} onChange={e=>setForm(f=>({...f,supplier_name:e.target.value}))} required maxLength={240}/></label><label>Valor previsto (opcional)<input inputMode="decimal" placeholder="0,00" value={form.amount} onChange={e=>setForm(f=>({...f,amount:e.target.value}))}/></label><label>Descrição<input value={form.description} onChange={e=>setForm(f=>({...f,description:e.target.value}))}/></label></div><button className="button button-primary" disabled={saving}>{saving?'Salvando…':'Cadastrar pedido'} <ArrowRight size={15}/></button></form>}
    {entryMode==='pdf'&&<section className="panel workflow-form order-import-panel"><div className="panel-header"><div><h2>Importar vários pedidos de uma vez</h2><p>Selecione PDFs dos pedidos que recebeu por e-mail. A modalidade e o número podem ser identificados no próprio pedido; confira unidade, modalidade e campos antes de cadastrar.</p></div><Upload size={19}/></div><div className="workflow-fields"><label>Obra / unidade padrão<select value={form.work_unit_id} onChange={e=>setForm(f=>({...f,work_unit_id:e.target.value}))} disabled={processing||drafts.some(row=>row.status==='review')}><option value="">Selecione</option>{units.map(u=><option key={u.id} value={u.id}>{u.name}{u.kind==='headquarters'?' · Sede':''}</option>)}</select></label><label>Modalidade padrão quando o PDF não identificar<select value={form.billing_type} onChange={e=>setForm(f=>({...f,billing_type:e.target.value as 'fibra'|'direct'}))} disabled={processing||drafts.some(row=>row.status==='review')}><option value="fibra">Faturamento Fibra</option><option value="direct">Faturamento Direto</option></select></label></div><label className="button button-secondary order-file-picker"><FileText size={16}/>Selecionar PDFs<input hidden type="file" accept="application/pdf,.pdf" multiple disabled={processing} onChange={chooseFiles}/></label><p className="workflow-footnote">Você pode selecionar até 100 PDFs por lote, com até 50 MB por arquivo. Primeiro, o sistema tenta ler os campos do pedido no próprio computador; se a leitura não for suficiente, usa o serviço LlamaParse no servidor. A modalidade e a obra podem ser ajustadas em cada pedido antes de salvar. O LlamaParse pode gerar cobrança conforme a conta/configuração. Não conectamos a caixa de e-mail: baixe os pedidos recebidos e selecione os arquivos aqui.</p>{selectedFiles.length>0&&<div className="order-file-list"><div className="panel-header"><strong>{selectedFiles.length} arquivo(s) selecionado(s)</strong><button className="button button-secondary button-small" disabled={processing} onClick={()=>setSelectedFiles([])}>Limpar</button></div>{selectedFiles.map((file,index)=><div className="order-file-row" key={`${file.name}-${file.size}-${index}`}><FileText size={16}/><span>{file.name}</span><small>{(file.size/1024/1024).toFixed(1)} MB</small><button aria-label={`Remover ${file.name}`} disabled={processing} onClick={()=>setSelectedFiles(current=>current.filter((_,i)=>i!==index))}><Trash2 size={15}/></button></div>)}</div>}<button className="button button-primary" disabled={processing||!canWrite||!form.work_unit_id||!selectedFiles.length} onClick={()=>void readSelected()}>{processing?'Lendo PDFs…':`Ler ${selectedFiles.length||''} pedido(s)`}<ArrowRight size={15}/></button>{Object.keys(progress).length>0&&<div className="order-progress-list" aria-live="polite">{Object.entries(progress).map(([filename,state])=><div key={filename}><span>{filename}</span><small>{state}</small></div>)}</div>}</section>}
    {entryMode==='pdf'&&drafts.length>0&&<section className="order-review-batch"><div className="panel-header"><div><div className="eyebrow">CONFERÊNCIA HUMANA</div><h2>Revise os pedidos encontrados</h2><p>Confira os dados com o PDF original. A leitura pode errar, especialmente em digitalizações ou documentos com layout incomum.</p></div><span className="tag tag-review">{drafts.filter(row=>row.status==='review').length} para revisar</span></div>{drafts.map(row=><article className={`panel order-draft-card ${row.status==='saved'?'is-saved':''}`} key={row.id}><div className="order-draft-file"><FileText size={16}/><strong>{row.filename}</strong>{row.page_number&&<small>Página {row.page_number}</small>}{row.preview_url&&<a href={row.preview_url} target="_blank" rel="noreferrer">Abrir PDF</a>}{row.status==='saved'&&<span className="status-pill paid">Cadastrado</span>}</div>{row.error?<div className="import-note"><ShieldCheck size={16}/><span>{row.error} Você pode cadastrar os dados manualmente pela aba anterior.</span></div>:<><div className="workflow-fields"><label>Obra / unidade<select value={row.work_unit_id} onChange={e=>updateDraft(row.id,'work_unit_id',e.target.value)} disabled={row.status==='saved'} required><option value="">Selecione</option>{units.map(unit=><option key={unit.id} value={unit.id}>{unit.name}{unit.kind==='headquarters'?' · Sede':''}</option>)}</select></label><label>Modalidade<select value={row.billing_type} onChange={e=>updateDraft(row.id,'billing_type',e.target.value)} disabled={row.status==='saved'}><option value="fibra">Faturamento Fibra</option><option value="direct">Faturamento Direto</option></select></label><label>Número do pedido<input value={row.order_number} onChange={e=>updateDraft(row.id,'order_number',e.target.value)} disabled={row.status==='saved'} required/></label><label>Fornecedor<input value={row.supplier_name} onChange={e=>updateDraft(row.id,'supplier_name',e.target.value)} disabled={row.status==='saved'} required/></label><label>Valor previsto<input inputMode="decimal" placeholder="Não identificado" value={row.amount} onChange={e=>updateDraft(row.id,'amount',e.target.value)} disabled={row.status==='saved'}/></label><label className="order-draft-description">Descrição<input value={row.description} onChange={e=>updateDraft(row.id,'description',e.target.value)} disabled={row.status==='saved'}/></label></div>{row.status!=='saved'&&<div className="order-draft-actions"><span>{draftIsDuplicate(row)?'Número repetido nesta obra — altere ou remova este pedido.':`Modalidade: ${row.billing_type==='direct'?'Faturamento Direto':'Faturamento Fibra'} · ${units.find(unit=>unit.id===row.work_unit_id)?.name??'Obra não selecionada'}`}</span><button className="button button-secondary button-small" onClick={()=>setDrafts(current=>current.filter(item=>item.id!==row.id))}><Trash2 size={14}/>Remover da revisão</button></div>}</>}</article>)}<div className="order-review-confirm"><span>A confirmação cria os pedidos nas unidades e modalidades indicadas em cada cartão. Depois você poderá vincular as notas a cada pedido.</span><button className="button button-primary" disabled={saving||processing||!drafts.some(row=>row.status==='review')} onClick={()=>void saveReviewed()}>{saving?'Cadastrando…':'Confirmar pedidos revisados'}<Check size={15}/></button></div></section>}
    <div className="workflow-cards">{loading?<div className="panel">Carregando pedidos…</div>:filtered.length===0?<div className="panel empty-upload">Nenhum pedido nessa modalidade ainda.</div>:filtered.map(o=><article className="panel workflow-order" key={o.id}><div><span className={`billing-badge ${o.billing_type}`}>{o.billing_type==='direct'?'Faturamento Direto':'Faturamento Fibra'}</span><h3>Pedido {o.order_number}</h3><p>{o.supplier_name} · {o.work_units?.name ?? units.find(u=>u.id===o.work_unit_id)?.name ?? 'Unidade'}</p>{o.description&&<small>{o.description}</small>}</div><div className="workflow-order-meta"><strong>{money(o.amount_cents)}</strong><span>{o.status==='billed'?'Faturado':o.status==='partially_billed'?'Parcial':'Em andamento'}</span></div></article>)}</div>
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
