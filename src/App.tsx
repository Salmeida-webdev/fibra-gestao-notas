import { useMemo, useRef, useState } from 'react'
import {
  AlertCircle, ArrowRight, Bell, CalendarDays, Check, CheckCircle2,
  ChevronDown, CircleDollarSign, ClipboardCheck, CloudUpload, Download,
  FileCheck2, FileInput, FileText, Filter, LayoutDashboard, Menu, MoreHorizontal,
  Plus, Search, Settings2, ShieldCheck, Sparkles, Trash2, WalletCards, X,
} from 'lucide-react'
import { calculateDashboardMetrics } from './domain/dashboard'
import { buildExportRows, downloadExcel } from './domain/excel-export'
import { isReviewConfirmable, obligationFromReview, parseEditableAmount, reviewDraftFromXml } from './domain/review-drafts'
import { extractPdfTextPages, summarizePdfTextPages, type PdfTextLayerSummary } from './domain/pdf-text-reader'
import { parseFiscalXml } from './domain/xml-reader'
import type { InstallmentRecord, ObligationRecord, ReviewDraft, ReviewedFieldValues, ReviewedInstallmentValues } from './domain/types'
import './App.css'

type Page = 'dashboard' | 'import' | 'review' | 'obligations' | 'payments' | 'reports' | 'settings'
type FilterMode = 'all' | 'open' | 'overdue' | 'soon' | 'paid'

function localDateOnly(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

const today = localDateOnly()
const relativeDate = (days: number) => {
  const date = new Date(`${today}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

const demoObligations: ObligationRecord[] = [
  {
    id: 'demo-1', supplier: 'Fornecedor Exemplo A', documentNumber: 'DOC-EX-1042', orderNumber: 'PED-EX-221',
    issueDate: relativeDate(-7), createdAt: `${today}T10:00:00Z`,
    installments: [
      { id: '01/02', dueDate: relativeDate(-2), amountCents: 184900, status: 'open', paidAt: null },
      { id: '02/02', dueDate: relativeDate(18), amountCents: 184900, status: 'open', paidAt: null },
    ],
  },
  {
    id: 'demo-2', supplier: 'Fornecedor Exemplo B', documentNumber: 'DOC-EX-2081', orderNumber: 'PED-EX-349',
    issueDate: relativeDate(-10), createdAt: `${today}T11:00:00Z`,
    installments: [{ id: '01/01', dueDate: relativeDate(2), amountCents: 92500, status: 'open', paidAt: null }],
  },
  {
    id: 'demo-3', supplier: 'Serviços Demonstrativos Ltda.', documentNumber: 'DOC-EX-3007', orderNumber: null,
    issueDate: relativeDate(-14), createdAt: `${relativeDate(-14)}T12:00:00Z`,
    installments: [{ id: '01/01', dueDate: relativeDate(5), amountCents: 438000, status: 'open', paidAt: null }],
  },
  {
    id: 'demo-4', supplier: 'Fornecedor Exemplo C', documentNumber: 'DOC-EX-1190', orderNumber: 'PED-EX-410',
    issueDate: relativeDate(-26), createdAt: `${relativeDate(-22)}T12:00:00Z`,
    installments: [{ id: '01/01', dueDate: relativeDate(-11), amountCents: 76000, status: 'paid', paidAt: relativeDate(-12) }],
  },
]

const demoReviewItems: ReviewDraft[] = [
  {
    id: 'review-1', fileName: 'Documento_Exemplo_01.pdf', kindLabel: 'Fatura',
    issue: 'Referência do pedido precisa de conferência', supplier: 'Fornecedor Exemplo D',
    documentNumber: 'DOC-EX-4082', orderNumber: null, issueDate: relativeDate(-1),
    dueDate: relativeDate(12), amountCents: 214500, confidence: 0.86, warnings: ['ORDER_NUMBER_NOT_DETECTED'], source: 'demo', installments: [],
  },
  {
    id: 'review-2', fileName: 'Documento_Exemplo_02.pdf', kindLabel: 'Boleto',
    issue: 'Vínculo com título não confirmado', supplier: 'Fornecedor Exemplo E',
    documentNumber: 'DOC-EX-6110', orderNumber: null, issueDate: null,
    dueDate: relativeDate(6), amountCents: 83500, confidence: 0.74, warnings: ['DOCUMENT_LINK_NOT_CONFIRMED'], source: 'demo', installments: [],
  },
]

const navItems: Array<{ id: Page; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'dashboard', label: 'Visão geral', icon: LayoutDashboard },
  { id: 'import', label: 'Importar documentos', icon: FileInput },
  { id: 'review', label: 'Revisar leitura', icon: ClipboardCheck },
  { id: 'obligations', label: 'Obrigações', icon: FileText },
  { id: 'payments', label: 'Pagamentos', icon: WalletCards },
  { id: 'reports', label: 'Relatórios e Excel', icon: Download },
  { id: 'settings', label: 'Administração', icon: Settings2 },
]

function formatMoney(cents: number | null): string {
  if (cents === null) return 'Não identificado'
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100)
}

function formatDate(value: string | null): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return 'Não identificada'
  const parsed = new Date(`${value.slice(0, 10)}T00:00:00`)
  if (Number.isNaN(parsed.valueOf())) return 'Não identificada'
  return new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: 'short' }).format(parsed).replace('.', '')
}

function formatLongDate(value: string): string {
  return new Intl.DateTimeFormat('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(`${value}T12:00:00`))
}

function statusFor(installment: InstallmentRecord, dueSoonDays: number): { label: string; tone: string } {
  if (installment.status === 'paid') return { label: 'Paga', tone: 'paid' }
  if (installment.status === 'cancelled') return { label: 'Cancelada', tone: 'neutral' }
  if (installment.dueDate && installment.dueDate < today) return { label: 'Vencida', tone: 'overdue' }
  if (installment.dueDate && installment.dueDate <= relativeDate(dueSoonDays)) return { label: 'Vence em breve', tone: 'soon' }
  return { label: 'Em aberto', tone: 'open' }
}

function App() {
  const [page, setPage] = useState<Page>('dashboard')
  const [obligationFilter, setObligationFilter] = useState<FilterMode>('all')
  const [obligations, setObligations] = useState(demoObligations)
  const [reviews, setReviews] = useState(demoReviewItems)
  const [dueSoonDays, setDueSoonDays] = useState(7)
  const [toast, setToast] = useState('')
  const [query, setQuery] = useState('')
  const [sidebarOpen, setSidebarOpen] = useState(false)

  const metrics = useMemo(() => calculateDashboardMetrics(obligations, {
    today, dueSoonDays, awaitingReviewCount: reviews.length,
  }), [obligations, dueSoonDays, reviews.length])

  const openPage = (nextPage: Page, filter: FilterMode = 'all') => {
    setPage(nextPage)
    setObligationFilter(filter)
    setSidebarOpen(false)
  }

  const showToast = (message: string) => {
    setToast(message)
    window.setTimeout(() => setToast(''), 3200)
  }

  const markPaid = (obligationId: string, installmentId: string) => {
    setObligations((current) => current.map((obligation) => obligation.id !== obligationId ? obligation : {
      ...obligation,
      installments: obligation.installments.map((installment) => installment.id !== installmentId ? installment : {
        ...installment, status: 'paid', paidAt: today,
      }),
    }))
    showToast('Pagamento registrado nesta prévia. A integração com o banco ainda não está conectada.')
  }

  const confirmReview = (draft: ReviewDraft, fields: ReviewedFieldValues) => {
    const obligation = obligationFromReview(fields, {
      id: `session-${Date.now()}`,
      createdAt: new Date().toISOString(),
    })
    if (!obligation) {
      showToast('Preencha fornecedor, vencimento válido e valor antes de confirmar.')
      return
    }
    setObligations((current) => [obligation, ...current])
    setReviews((current) => current.filter((item) => item.id !== draft.id))
    showToast('Obrigação adicionada à prévia desta sessão. Ainda não foi salva no banco.')
  }

  const filteredObligations = useMemo(() => obligations.filter((obligation) => {
    const textMatches = [obligation.supplier, obligation.documentNumber, obligation.orderNumber ?? '']
      .join(' ').toLocaleLowerCase('pt-BR').includes(query.toLocaleLowerCase('pt-BR'))
    if (!textMatches) return false
    if (obligationFilter === 'all') return true
    return obligation.installments.some((installment) => {
      const status = statusFor(installment, dueSoonDays)
      if (obligationFilter === 'open') return installment.status === 'open'
      if (obligationFilter === 'paid') return installment.status === 'paid'
      if (obligationFilter === 'overdue') return status.tone === 'overdue'
      return status.tone === 'soon'
    })
  }), [obligations, obligationFilter, dueSoonDays, query])

  const pageTitle = navItems.find((item) => item.id === page)?.label ?? 'Visão geral'

  return (
    <div className="app-shell">
      <aside className={`sidebar ${sidebarOpen ? 'sidebar-open' : ''}`}>
        <div className="brand-lockup">
          <div className="brand-mark" aria-hidden="true"><span>F</span><i /></div>
          <div className="brand-copy"><strong>FIBRA</strong><span>GESTÃO DE NOTAS</span></div>
          <button className="icon-button sidebar-close" onClick={() => setSidebarOpen(false)} aria-label="Fechar menu"><X size={19} /></button>
        </div>

        <div className="workspace-label">ÁREA FINANCEIRA</div>
        <nav className="side-nav" aria-label="Navegação principal">
          {navItems.map((item) => {
            const Icon = item.icon
            return (
              <button
                key={item.id}
                className={`nav-item ${page === item.id ? 'active' : ''}`}
                onClick={() => openPage(item.id)}
                aria-current={page === item.id ? 'page' : undefined}
              >
                <Icon size={18} strokeWidth={1.8} />
                <span>{item.label}</span>
                {item.id === 'review' && reviews.length > 0 && <b className="nav-count">{reviews.length}</b>}
              </button>
            )
          })}
        </nav>

        <div className="sidebar-spacer" />
        <div className="sidebar-help">
          <div className="help-icon"><ShieldCheck size={18} /></div>
          <div><strong>Seus dados protegidos</strong><span>Acesso privado à sua empresa</span></div>
        </div>
        <button className="account-switcher" onClick={() => openPage('settings')}>
          <div className="avatar avatar-sidebar">G</div>
          <div className="account-copy"><strong>Glaucia</strong><span>Administradora</span></div>
          <ChevronDown size={16} />
        </button>
      </aside>

      {sidebarOpen && <button className="mobile-scrim" onClick={() => setSidebarOpen(false)} aria-label="Fechar menu" />}

      <main className="main-area">
        <header className="topbar">
          <div className="topbar-left">
            <button className="icon-button mobile-menu" onClick={() => setSidebarOpen(true)} aria-label="Abrir menu"><Menu size={20} /></button>
            <div className="breadcrumb"><span>FIBRA</span><i>/</i><strong>{pageTitle}</strong></div>
          </div>
          <div className="topbar-actions">
            <label className="global-search">
              <Search size={16} />
              <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Buscar fornecedor ou documento" aria-label="Buscar fornecedor ou documento" />
            </label>
            <button className="icon-button notification-button" aria-label="Notificações" onClick={() => openPage('obligations', 'soon')}>
              <Bell size={18} /><span className="notification-dot" />
            </button>
            <button className="avatar avatar-top" onClick={() => openPage('settings')} aria-label="Abrir administração">G</button>
          </div>
        </header>

        <div className="page-content">
          <div className="preview-banner">
            <div className="preview-banner-icon"><Sparkles size={16} /></div>
            <span><strong>Prévia de desenvolvimento.</strong> Dados demonstrativos; Supabase e OCR ainda não conectados. Arquivos selecionados não são enviados.</span>
            <button aria-label="Fechar aviso" onClick={(event) => event.currentTarget.parentElement?.remove()}><X size={15} /></button>
          </div>

          {page === 'dashboard' && (
            <DashboardPage
              metrics={metrics}
              obligations={obligations}
              reviews={reviews}
              dueSoonDays={dueSoonDays}
              onNavigate={openPage}
              onImport={() => openPage('import')}
            />
          )}
          {page === 'import' && <ImportPage onToast={showToast} onParsedDrafts={(drafts) => {
            setReviews((current) => [...drafts, ...current])
            openPage('review')
          }} />}
          {page === 'review' && <ReviewPage items={reviews} onConfirm={confirmReview} />}
          {(page === 'obligations' || page === 'payments') && (
            <ObligationsPage
              title={page === 'payments' ? 'Pagamentos' : 'Obrigações'}
              obligations={filteredObligations}
              dueSoonDays={dueSoonDays}
              filter={page === 'payments' && obligationFilter === 'all' ? 'open' : obligationFilter}
              onFilter={setObligationFilter}
              onMarkPaid={markPaid}
              onImport={() => openPage('import')}
            />
          )}
          {page === 'reports' && <ReportsPage obligations={obligations} dueSoonDays={dueSoonDays} onToast={showToast} />}
          {page === 'settings' && <SettingsPage dueSoonDays={dueSoonDays} onChange={setDueSoonDays} />}
        </div>
      </main>
      {toast && <div className="toast" role="status"><CheckCircle2 size={18} />{toast}</div>}
    </div>
  )
}

interface DashboardPageProps {
  metrics: ReturnType<typeof calculateDashboardMetrics>
  obligations: ObligationRecord[]
  reviews: ReviewDraft[]
  dueSoonDays: number
  onNavigate: (page: Page, filter?: FilterMode) => void
  onImport: () => void
}

function DashboardPage({ metrics, obligations, reviews, dueSoonDays, onNavigate, onImport }: DashboardPageProps) {
  const weekday = new Intl.DateTimeFormat('pt-BR', { weekday: 'long' }).format(new Date(`${today}T12:00:00`)).toLocaleUpperCase('pt-BR')
  const cards = [
    { label: 'Em aberto', value: metrics.openCount, detail: formatMoney(metrics.openCents), icon: CircleDollarSign, tone: 'blue', filter: 'open' as FilterMode },
    { label: 'Vencidas', value: metrics.overdueCount, detail: formatMoney(metrics.overdueCents), icon: AlertCircle, tone: 'red', filter: 'overdue' as FilterMode },
    { label: 'Vencem em breve', value: metrics.dueSoonCount, detail: formatMoney(metrics.dueSoonCents), icon: CalendarDays, tone: 'amber', filter: 'soon' as FilterMode },
    { label: 'Aguardando revisão', value: metrics.awaitingReviewCount, detail: 'documentos para conferir', icon: ClipboardCheck, tone: 'purple', filter: 'all' as FilterMode },
    { label: 'Recebidas neste mês', value: metrics.receivedThisMonthCount, detail: 'notas e títulos registrados', icon: FileCheck2, tone: 'green', filter: 'all' as FilterMode },
  ]
  const upcoming = obligations.flatMap((obligation) => obligation.installments.map((installment) => ({ obligation, installment })))
    .filter(({ installment }) => installment.status === 'open' && installment.dueDate && installment.dueDate >= today)
    .sort((a, b) => (a.installment.dueDate ?? '').localeCompare(b.installment.dueDate ?? ''))
    .slice(0, 4)

  return (
    <>
      <div className="page-heading heading-dashboard">
        <div><div className="eyebrow">{weekday} · VISÃO FINANCEIRA</div><h1>Bom dia, Glaucia <span className="wave">✦</span></h1><p>Acompanhe suas notas, compromissos e vencimentos em um só lugar.</p></div>
        <div className="heading-actions"><span className="date-pill"><CalendarDays size={15} />{formatLongDate(today)}</span><button className="button button-primary" onClick={onImport}><FileInput size={17} />Importar documentos</button></div>
      </div>

      <section className="metric-grid" aria-label="Indicadores financeiros">
        {cards.map((card) => {
          const Icon = card.icon
          return (
            <button className="metric-card" key={card.label} onClick={() => onNavigate(card.label === 'Aguardando revisão' ? 'review' : 'obligations', card.filter)}>
              <span className={`metric-icon ${card.tone}`}><Icon size={19} strokeWidth={1.8} /></span>
              <span className="metric-label">{card.label}<ArrowRight className="metric-arrow" size={15} /></span>
              <strong className="metric-value">{card.value}</strong>
              <span className="metric-detail">{card.detail}</span>
            </button>
          )
        })}
      </section>

      <section className="dashboard-grid">
        <div className="panel flow-panel">
          <div className="panel-header">
            <div><div className="panel-kicker">ACOMPANHAMENTO</div><h2>Fluxo de documentos</h2><p>Notas registradas ao longo dos últimos meses</p></div>
            <button className="select-button">Últimos 4 meses <ChevronDown size={15} /></button>
          </div>
          <div className="chart-legend"><span><i className="legend-dot legend-primary" />Notas recebidas</span><span><i className="legend-dot legend-muted" />Média mensal</span></div>
          <div className="bar-chart" role="img" aria-label="Gráfico demonstrativo de notas recebidas por mês">
            {[{ month: 'Ago', value: 46 }, { month: 'Set', value: 35 }, { month: 'Out', value: 57 }, { month: 'Nov', value: 42 }].map((item) => (
              <div className="bar-column" key={item.month}>
                <span className="bar-value">{item.value}</span><div className="bar-track"><div className={`bar-fill ${item.month === 'Nov' ? 'bar-current' : ''}`} style={{ height: `${Math.max(14, item.value / 60 * 100)}%` }} /></div><span className="bar-month">{item.month}</span>
              </div>
            ))}
            <div className="average-line"><span>média de referência · 30 a 60 notas/mês</span></div>
          </div>
          <div className="chart-footnote"><span><span className="footnote-dot" />Dentro da faixa mensal esperada</span><button onClick={() => onNavigate('obligations')}>Ver documentos <ArrowRight size={15} /></button></div>
        </div>

        <div className="panel due-panel">
          <div className="panel-header">
            <div><div className="panel-kicker">ATENÇÃO</div><h2>Próximos vencimentos</h2><p>Hoje e próximos {dueSoonDays} dias</p></div>
            <button className="icon-button panel-more" aria-label="Mais opções"><MoreHorizontal size={20} /></button>
          </div>
          <div className="due-list">
            {upcoming.map(({ obligation, installment }) => {
              const status = statusFor(installment, dueSoonDays)
              return <div className="due-item" key={`${obligation.id}-${installment.id}`}>
                <div className={`due-date ${status.tone}`}><strong>{formatDate(installment.dueDate).split(' ')[0]}</strong><span>{formatDate(installment.dueDate).split(' ').slice(1).join(' ')}</span></div>
                <div className="due-main"><strong>{obligation.supplier}</strong><span>{obligation.documentNumber} {installment.id ? `· Parcela ${installment.id}` : ''}</span></div>
                <div className="due-amount"><strong>{formatMoney(installment.amountCents)}</strong><span className={`status-dot-label ${status.tone}`}><i />{status.label}</span></div>
              </div>
            })}
          </div>
          <button className="panel-link" onClick={() => onNavigate('obligations', 'soon')}>Ver todos os vencimentos <ArrowRight size={15} /></button>
        </div>
      </section>

      <section className="panel review-panel">
        <div className="panel-header review-panel-header">
          <div><div className="panel-kicker">FILA DE CONFERÊNCIA</div><h2>Precisam da sua revisão <span className="small-count">{reviews.length}</span></h2><p>Confira as evidências antes de confirmar os dados.</p></div>
          <button className="button button-secondary" onClick={() => onNavigate('review')}>Abrir fila <ArrowRight size={16} /></button>
        </div>
        <ReviewTable items={reviews.slice(0, 3)} compact onReview={() => onNavigate('review')} />
      </section>
    </>
  )
}

function ReviewTable({ items, compact = false, onReview }: { items: ReviewDraft[]; compact?: boolean; onReview: (id?: string) => void }) {
  return (
    <div className={`table-wrap ${compact ? 'compact' : ''}`}>
      <table className="data-table">
        <thead><tr><th>Documento</th><th>Fornecedor</th><th>Vencimento</th><th>Valor</th><th>O que conferir</th><th /></tr></thead>
        <tbody>{items.length === 0 ? <tr><td className="empty-cell" colSpan={6}>Nenhum documento aguardando revisão.</td></tr> : items.map((item) => (
          <tr key={item.id}>
            <td><div className="doc-cell"><span className="file-icon"><FileText size={17} /></span><div><strong>{item.fileName}</strong><span>{item.kindLabel} · {item.documentNumber ?? 'Número não identificado'}</span></div></div></td>
            <td>{item.supplier ?? 'Não identificado'}</td><td>{formatDate(item.dueDate)}</td><td className="money-cell">{formatMoney(item.amountCents)}</td>
            <td><span className="review-reason"><AlertCircle size={14} />{item.issue}</span></td>
            <td><button className="text-button" onClick={() => onReview(item.id)}>Revisar</button></td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  )
}

interface SelectedImportFile {
  file: File
  status: 'selected' | 'read' | 'pdf_text' | 'pdf_mixed' | 'pdf_scan' | 'ocr_pending' | 'error'
  pdfSummary?: PdfTextLayerSummary
}

function ImportPage({ onToast, onParsedDrafts }: {
  onToast: (message: string) => void
  onParsedDrafts: (drafts: ReviewDraft[]) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [files, setFiles] = useState<SelectedImportFile[]>([])
  const [dragging, setDragging] = useState(false)
  const [processing, setProcessing] = useState(false)
  const addFiles = (selected: FileList | File[]) => {
    const incoming = Array.from(selected).filter((file) => /\.(pdf|xml|png|jpe?g|tiff?)$/i.test(file.name))
    setFiles((current) => [
      ...current,
      ...incoming.filter((file) => !current.some((old) => old.file.name === file.name && old.file.size === file.size))
        .map((file) => ({ file, status: 'selected' as const })),
    ])
    if (incoming.length === 0) onToast('Selecione um PDF, XML ou imagem compatível.')
  }
  const processFiles = async () => {
    const xmlFiles = files.filter((item) => item.file.name.toLocaleLowerCase('pt-BR').endsWith('.xml'))
    const pdfFiles = files.filter((item) => item.file.name.toLocaleLowerCase('pt-BR').endsWith('.pdf'))
    const imageFiles = files.filter((item) => !item.file.name.toLocaleLowerCase('pt-BR').endsWith('.xml') && !item.file.name.toLocaleLowerCase('pt-BR').endsWith('.pdf'))
    if (files.length === 0) {
      onToast('Adicione um PDF, XML ou imagem antes de iniciar a análise.')
      return
    }

    setProcessing(true)
    const drafts: ReviewDraft[] = []
    const failedIds = new Set<string>()
    const pdfSummaries = new Map<string, PdfTextLayerSummary>()
    try {
      for (const entry of xmlFiles) {
        try {
          const xml = await entry.file.text()
          if (!xml.trim() || xml.length > 15_000_000) throw new Error('invalid xml size')
          drafts.push(reviewDraftFromXml(entry.file.name, parseFiscalXml(xml)))
        } catch {
          failedIds.add(`${entry.file.name}:${entry.file.size}:${entry.file.lastModified}`)
        }
      }
      for (const entry of pdfFiles) {
        const key = `${entry.file.name}:${entry.file.size}:${entry.file.lastModified}`
        try {
          const pages = await extractPdfTextPages(entry.file)
          pdfSummaries.set(key, summarizePdfTextPages(pages))
        } catch {
          failedIds.add(key)
        }
      }
      setFiles((current) => current.map((entry) => {
        const key = `${entry.file.name}:${entry.file.size}:${entry.file.lastModified}`
        if (failedIds.has(key)) return { ...entry, status: 'error', pdfSummary: undefined }
        if (entry.file.name.toLocaleLowerCase('pt-BR').endsWith('.xml')) return { ...entry, status: 'read' }
        const pdfSummary = pdfSummaries.get(key)
        if (pdfSummary) {
          const status = pdfSummary.pagesWithText === 0
            ? 'pdf_scan'
            : pdfSummary.pagesWithoutText > 0 ? 'pdf_mixed' : 'pdf_text'
          return { ...entry, status, pdfSummary }
        }
        return { ...entry, status: 'ocr_pending' }
      }))
      if (drafts.length) onParsedDrafts(drafts)
      const messages: string[] = []
      if (xmlFiles.length) messages.push(`${drafts.length} de ${xmlFiles.length} XML lido${drafts.length === 1 ? '' : 's'} localmente para revisão.`)
      if (pdfSummaries.size) {
        const pagesWithText = [...pdfSummaries.values()].reduce((sum, summary) => sum + summary.pagesWithText, 0)
        const pagesWithoutText = [...pdfSummaries.values()].reduce((sum, summary) => sum + summary.pagesWithoutText, 0)
        messages.push(`${pdfSummaries.size} PDF analisado${pdfSummaries.size === 1 ? '' : 's'} no navegador: ${pagesWithText} página${pagesWithText === 1 ? '' : 's'} com texto selecionável e ${pagesWithoutText} sem texto pesquisável; OCR ainda pendente.`)
      }
      if (imageFiles.length) messages.push(`${imageFiles.length} imagem${imageFiles.length === 1 ? '' : 's'} aguardando OCR.`)
      if (failedIds.size) messages.push(`${failedIds.size} arquivo${failedIds.size === 1 ? '' : 's'} não pôde${failedIds.size === 1 ? '' : 'ram'} ser analisado.`)
      onToast(messages.join(' '))
    } finally {
      setProcessing(false)
    }
  }
  return (
    <>
      <div className="page-heading"><div><div className="eyebrow">ENTRADA DE DOCUMENTOS</div><h1>Importar documentos</h1><p>Adicione notas, faturas e boletos para iniciar a conferência.</p></div><span className="tag tag-demo"><Sparkles size={14} />Prévia</span></div>
      <div className="import-layout">
        <div className={`upload-zone ${dragging ? 'dragging' : ''}`} onDragOver={(event) => { event.preventDefault(); setDragging(true) }} onDragLeave={() => setDragging(false)} onDrop={(event) => { event.preventDefault(); setDragging(false); addFiles(event.dataTransfer.files) }}>
          <div className="upload-illustration"><CloudUpload size={30} strokeWidth={1.6} /></div>
          <h2>Arraste seus arquivos para cá</h2><p>ou escolha os documentos no computador</p>
          <button className="button button-primary" onClick={() => inputRef.current?.click()}><FileInput size={17} />Selecionar arquivos</button>
          <input ref={inputRef} className="visually-hidden" type="file" multiple accept=".pdf,.xml,.png,.jpg,.jpeg,.tif,.tiff" onChange={(event) => {
            if (event.currentTarget.files) addFiles(event.currentTarget.files)
            event.currentTarget.value = ''
          }} />
          <div className="upload-formats"><span>PDF</span><span>XML</span><span>JPG</span><span>PNG</span><span>TIFF</span></div>
          <small>XML é lido localmente. PDFs são verificados quanto à camada de texto; páginas escaneadas e imagens aguardam OCR.</small>
        </div>
        <aside className="panel import-guide">
          <div className="panel-kicker">COMO FUNCIONARÁ</div><h2>Do arquivo à conferência</h2>
          <ol className="step-list">
            <li><span className="step-number">1</span><div><strong>Importação segura</strong><p>Arquivos só serão armazenados quando a conexão privada estiver configurada.</p></div></li>
            <li><span className="step-number">2</span><div><strong>Leitura e organização</strong><p>XML é lido localmente; o PDF é analisado página a página para identificar texto pesquisável.</p></div></li>
            <li><span className="step-number">3</span><div><strong>Revisão simples</strong><p>Você confere os campos e confirma quando estiverem corretos.</p></div></li>
          </ol>
          <div className="import-note"><ShieldCheck size={17} /><span>Nesta versão, os arquivos ficam no navegador; nenhum documento é enviado ao Supabase ou a um serviço de OCR.</span></div>
        </aside>
      </div>
      <section className="panel selected-files">
        <div className="panel-header"><div><h2>Arquivos selecionados</h2><p>{files.length} arquivo{files.length === 1 ? '' : 's'} nesta sessão do navegador</p></div>{files.length > 0 && <button className="text-button muted" onClick={() => setFiles([])}>Limpar lista</button>}</div>
        {files.length === 0 ? <div className="empty-upload"><FileText size={22} /><span>Os arquivos selecionados aparecerão aqui antes da leitura.</span></div> : <div className="selected-file-list">{files.map((entry, index) => {
          const label = entry.status === 'read' ? 'XML lido localmente · revisar'
            : entry.status === 'pdf_text' ? 'Texto pesquisável · campos pendentes'
              : entry.status === 'pdf_mixed' ? 'Texto e scans · OCR pendente'
                : entry.status === 'pdf_scan' ? 'Sem texto pesquisável · OCR pendente'
                  : entry.status === 'ocr_pending' ? 'Imagem · OCR pendente'
                    : entry.status === 'error' ? 'Falha na análise local' : 'Selecionado · não enviado'
          const tone = entry.status === 'read' ? 'paid' : entry.status === 'error' ? 'overdue' : 'neutral'
          const pdfDetail = entry.pdfSummary ? ` · ${entry.pdfSummary.pageCount} pág. · ${entry.pdfSummary.pagesWithText} com texto · ${entry.pdfSummary.pagesWithoutText} sem texto` : ''
          return <div className="selected-file" key={`${entry.file.name}-${index}`}><span className="file-icon"><FileText size={17} /></span><div><strong>{entry.file.name}</strong><span>{(entry.file.size / 1024 / 1024).toFixed(2)} MB · {entry.file.type || 'tipo não informado'}{pdfDetail}</span></div><span className={`status-pill ${tone}`}>{label}</span><button className="icon-button" aria-label={`Remover ${entry.file.name}`} onClick={() => setFiles((current) => current.filter((_, i) => i !== index))}><X size={16} /></button></div>
        })}</div>}
        {files.length > 0 && <div className="selected-files-footer"><span><ShieldCheck size={16} />XML e camada de texto do PDF são analisados localmente; OCR ainda não está ativo.</span><button className="button button-primary" onClick={processFiles} disabled={processing}>{processing ? 'Analisando arquivos…' : 'Analisar localmente'} <ArrowRight size={16} /></button></div>}
      </section>
    </>
  )
}

function editableFieldsFor(item: ReviewDraft): ReviewedFieldValues {
  const installments: ReviewedInstallmentValues[] = item.installments.length > 0
    ? item.installments.map((installment, index) => ({
      installmentNumber: installment.installmentNumber?.trim() || String(index + 1).padStart(2, '0'),
      dueDate: installment.dueDate ?? '',
      amount: installment.amountCents === null ? '' : (installment.amountCents / 100).toFixed(2),
    }))
    : [{
      installmentNumber: '01',
      dueDate: item.dueDate ?? '',
      amount: item.amountCents === null ? '' : (item.amountCents / 100).toFixed(2),
    }]

  return {
    supplier: item.supplier ?? '',
    documentNumber: item.documentNumber ?? '',
    orderNumber: item.orderNumber ?? '',
    issueDate: item.issueDate && /^\d{4}-\d{2}-\d{2}$/.test(item.issueDate) ? item.issueDate : '',
    installments,
  }
}

function ReviewPage({ items, onConfirm }: { items: ReviewDraft[]; onConfirm: (draft: ReviewDraft, fields: ReviewedFieldValues) => void }) {
  const [selected, setSelected] = useState(items[0]?.id ?? '')
  const [edits, setEdits] = useState<Record<string, ReviewedFieldValues>>({})
  const activeItem = items.find((item) => item.id === selected) ?? items[0]
  const activeFields = activeItem ? edits[activeItem.id] ?? editableFieldsFor(activeItem) : null
  const updateField = (name: Exclude<keyof ReviewedFieldValues, 'installments'>, value: string) => {
    if (!activeItem || !activeFields) return
    setEdits((current) => ({ ...current, [activeItem.id]: { ...activeFields, [name]: value } }))
  }
  const updateInstallment = (index: number, name: keyof ReviewedInstallmentValues, value: string) => {
    if (!activeItem || !activeFields) return
    const installments = activeFields.installments.map((item, itemIndex) => itemIndex === index ? { ...item, [name]: value } : item)
    setEdits((current) => ({ ...current, [activeItem.id]: { ...activeFields, installments } }))
  }
  const addInstallment = () => {
    if (!activeItem || !activeFields) return
    const nextNumber = String(activeFields.installments.length + 1).padStart(2, '0')
    setEdits((current) => ({
      ...current,
      [activeItem.id]: {
        ...activeFields,
        installments: [...activeFields.installments, { installmentNumber: nextNumber, dueDate: '', amount: '' }],
      },
    }))
  }
  const removeInstallment = (index: number) => {
    if (!activeItem || !activeFields || activeFields.installments.length < 2) return
    setEdits((current) => ({
      ...current,
      [activeItem.id]: {
        ...activeFields,
        installments: activeFields.installments.filter((_, itemIndex) => itemIndex !== index),
      },
    }))
  }
  const canConfirm = Boolean(activeFields && isReviewConfirmable(activeFields))
  const parsedTotal = activeFields?.installments.reduce((sum, item) => sum + (parseEditableAmount(item.amount) ?? 0), 0) ?? 0
  const sourceInstallmentTotalDiffers = Boolean(
    activeItem?.installments.length
    && activeItem.amountCents !== null
    && activeFields?.installments.every((item) => parseEditableAmount(item.amount) !== null)
    && parsedTotal !== activeItem.amountCents,
  )
  return (
    <>
      <div className="page-heading"><div><div className="eyebrow">CONFERÊNCIA HUMANA</div><h1>Revisar leitura</h1><p>Os dados extraídos serão propostas até você confirmar.</p></div><span className="tag tag-review"><ClipboardCheck size={14} />{items.length} aguardando</span></div>
      {items.length === 0 || !activeItem ? <div className="panel empty-review"><CheckCircle2 size={28} /><h2>Fila conferida</h2><p>Não há documentos aguardando revisão nesta prévia.</p></div> : <div className="review-workspace">
        <div className="panel review-queue"><div className="panel-header"><div><h2>Fila de revisão</h2><p>Escolha um documento para conferir</p></div><span className="small-count">{items.length}</span></div>
          {items.map((item) => <button key={item.id} className={`queue-item ${selected === item.id ? 'selected' : ''}`} onClick={() => setSelected(item.id)}><span className="file-icon"><FileText size={17} /></span><span className="queue-copy"><strong>{item.fileName}</strong><small>{item.kindLabel} · {item.issue}</small></span><ChevronDown size={15} /></button>)}
        </div>
        <div className="panel review-detail"><div className="review-detail-header"><div><div className="panel-kicker">{activeItem.kindLabel.toUpperCase()} · {activeItem.documentNumber ?? 'NÚMERO NÃO IDENTIFICADO'}</div><h2>Confira os campos identificados</h2><p>Os campos continuam editáveis até a confirmação.</p></div><span className="confidence"><span className="confidence-ring">{activeItem.confidence === null ? 'XML' : `${Math.round(activeItem.confidence * 100)}%`}</span><small>{activeItem.source === 'xml' ? 'estrutura fiscal' : 'dado demonstrativo'}</small></span></div>
          <div className="review-fields">
            {activeFields && <>
              <ReviewField label="Fornecedor" value={activeFields.supplier} type="text" onChange={(value) => updateField('supplier', value)} state={activeFields.supplier ? 'Conferir' : 'Não identificado'} missing={!activeFields.supplier} />
              <ReviewField label="Número do pedido" value={activeFields.orderNumber} type="text" onChange={(value) => updateField('orderNumber', value)} state={activeFields.orderNumber ? 'Conferir' : 'Opcional / não identificado'} missing={!activeFields.orderNumber} />
              <ReviewField label="Número do documento" value={activeFields.documentNumber} type="text" onChange={(value) => updateField('documentNumber', value)} state={activeFields.documentNumber ? 'Conferir' : 'Opcional / não identificado'} missing={!activeFields.documentNumber} />
              <ReviewField label="Data de emissão" value={activeFields.issueDate} type="date" onChange={(value) => updateField('issueDate', value)} state={activeFields.issueDate ? 'Conferir' : 'Não identificada'} missing={!activeFields.issueDate} />
            </>}
          </div>
          {activeFields && <section className="review-installments" aria-labelledby="review-installments-title">
            <div className="review-installments-heading">
              <div><h3 id="review-installments-title">Vencimentos e parcelas</h3><p>Confira cada vencimento e valor antes de confirmar.</p></div>
              <button className="button button-secondary button-small" type="button" onClick={addInstallment}><Plus size={14} />Adicionar parcela</button>
            </div>
            <div className="review-installment-list">
              {activeFields.installments.map((installment, index) => {
                const rowLabel = `Parcela ${index + 1}`
                const amountValid = parseEditableAmount(installment.amount) !== null
                return <fieldset className="review-installment" key={`${activeItem.id}-installment-${index}`}>
                  <legend>{rowLabel} de {activeFields.installments.length}</legend>
                  <ReviewField label={`${rowLabel} — Identificação`} value={installment.installmentNumber} type="text" onChange={(value) => updateInstallment(index, 'installmentNumber', value)} state="Conferir no documento" />
                  <ReviewField label={`${rowLabel} — Vencimento`} value={installment.dueDate} type="date" onChange={(value) => updateInstallment(index, 'dueDate', value)} state={installment.dueDate ? 'Conferir' : 'Necessário'} missing={!installment.dueDate} />
                  <ReviewField label={`${rowLabel} — Valor`} value={installment.amount} type="text" inputMode="decimal" placeholder="0,00" onChange={(value) => updateInstallment(index, 'amount', value)} state={amountValid ? 'Conferir' : 'Necessário'} missing={!amountValid} />
                  <button className="icon-button installment-remove" type="button" onClick={() => removeInstallment(index)} disabled={activeFields.installments.length < 2} aria-label={`Remover ${rowLabel.toLocaleLowerCase('pt-BR')}`}><Trash2 size={15} /></button>
                </fieldset>
              })}
            </div>
            <div className="review-installments-total"><span>Total das parcelas · {activeFields.installments.length}</span><strong>{formatMoney(parsedTotal)}</strong></div>
            {sourceInstallmentTotalDiffers && <div className="review-warning installment-total-warning"><AlertCircle size={16} /><span>A soma das parcelas difere do total identificado no XML. Confira o documento antes de confirmar.</span></div>}
          </section>}
          <div className="review-warning"><AlertCircle size={17} /><span><strong>{activeItem.issue}.</strong> Confirme o documento de origem. Cada parcela precisa ter vencimento e valor válidos para incluir a obrigação.</span></div>
          <div className="review-actions"><button className="button button-primary" disabled={!canConfirm} onClick={() => activeFields && onConfirm(activeItem, activeFields)}><Check size={16} />Confirmar e incluir na prévia</button></div>
        </div>
      </div>}
    </>
  )
}

function ReviewField({ label, value, type, state, onChange, missing = false, inputMode, placeholder }: {
  label: string
  value: string
  type: 'text' | 'date'
  state: string
  onChange: (value: string) => void
  missing?: boolean
  inputMode?: 'text' | 'decimal'
  placeholder?: string
}) {
  return <label className={`review-field ${missing ? 'field-missing' : ''}`}><span>{label}</span><input aria-label={label} type={type} value={value} inputMode={inputMode} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} /><small>{missing ? <AlertCircle size={13} /> : <CheckCircle2 size={13} />}{state}</small></label>
}

function ObligationsPage({ title, obligations, dueSoonDays, filter, onFilter, onMarkPaid, onImport }: {
  title: string
  obligations: ObligationRecord[]
  dueSoonDays: number
  filter: FilterMode
  onFilter: (filter: FilterMode) => void
  onMarkPaid: (obligationId: string, installmentId: string) => void
  onImport: () => void
}) {
  const filterOptions: Array<{ id: FilterMode; label: string }> = [
    { id: 'all', label: 'Todas' }, { id: 'open', label: 'Em aberto' }, { id: 'overdue', label: 'Vencidas' }, { id: 'soon', label: 'Próximas' }, { id: 'paid', label: 'Pagas' },
  ]
  const rows = obligations.flatMap((obligation) => obligation.installments.map((installment) => ({ obligation, installment })))
  return (
    <>
      <div className="page-heading"><div><div className="eyebrow">CONTAS A PAGAR</div><h1>{title}</h1><p>Consulte títulos, boletos, parcelas e situação de pagamento.</p></div><button className="button button-primary" onClick={onImport}><FileInput size={17} />Importar documentos</button></div>
      <div className="panel list-panel">
        <div className="list-toolbar"><div className="filter-tabs">{filterOptions.map((option) => <button key={option.id} className={filter === option.id ? 'selected' : ''} onClick={() => onFilter(option.id)}>{option.label}</button>)}</div><button className="select-button"><Filter size={15} />Filtros <ChevronDown size={14} /></button></div>
        <div className="table-wrap"><table className="data-table obligations-table"><thead><tr><th>Fornecedor / documento</th><th>Pedido</th><th>Parcela</th><th>Vencimento</th><th>Valor</th><th>Situação</th><th>Ação</th></tr></thead>
          <tbody>{rows.length === 0 ? <tr><td className="empty-cell" colSpan={7}>Nenhuma obrigação neste filtro.</td></tr> : rows.map(({ obligation, installment }) => {
            const status = statusFor(installment, dueSoonDays)
            return <tr key={`${obligation.id}-${installment.id}`}><td><div className="supplier-cell"><span className="supplier-avatar">{obligation.supplier.charAt(0)}</span><div><strong>{obligation.supplier}</strong><span>{obligation.documentNumber ?? 'Sem número documental'}</span></div></div></td><td>{obligation.orderNumber ?? '—'}</td><td>{installment.id}</td><td>{formatDate(installment.dueDate)}</td><td className="money-cell">{formatMoney(installment.amountCents)}</td><td><span className={`status-pill ${status.tone}`}><i />{status.label}</span></td><td>{installment.status === 'open' ? <button className="text-button" onClick={() => onMarkPaid(obligation.id, installment.id)}>Marcar paga</button> : <span className="paid-check"><CheckCircle2 size={15} />Concluída</span>}</td></tr>
          })}</tbody></table></div>
        <div className="table-footer"><span>Exibindo {rows.length} parcelas demonstrativas</span><span>Atualizado agora · prévia</span></div>
      </div>
    </>
  )
}

function ReportsPage({ obligations, dueSoonDays, onToast }: { obligations: ObligationRecord[]; dueSoonDays: number; onToast: (message: string) => void }) {
  const [from, setFrom] = useState('')
  const [through, setThrough] = useState('')
  const [dateField, setDateField] = useState<'dueDate' | 'issueDate'>('dueDate')
  const [working, setWorking] = useState(false)
  const exportRows = buildExportRows(obligations, { from: from || null, through: through || null, dateField })
  const handleExport = async () => {
    try {
      setWorking(true)
      await downloadExcel(exportRows, { today, dueSoonDays })
      onToast(`${exportRows.length} linhas exportadas para Excel.`)
    } catch {
      onToast('Não foi possível gerar o Excel nesta prévia.')
    } finally {
      setWorking(false)
    }
  }
  return (
    <>
      <div className="page-heading"><div><div className="eyebrow">DADOS PARA ANÁLISE</div><h1>Relatórios e Excel</h1><p>Selecione um intervalo e gere uma planilha formatada para conferência.</p></div></div>
      <div className="reports-layout"><section className="panel report-filters"><div className="panel-kicker">CONFIGURAR EXPORTAÇÃO</div><h2>Escolha o período</h2><p>O filtro é aplicado à data de vencimento ou de emissão.</p>
        <div className="field-row"><label className="form-field"><span>Data inicial</span><input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label><label className="form-field"><span>Data final</span><input type="date" value={through} onChange={(event) => setThrough(event.target.value)} /></label></div>
        <label className="form-field"><span>Filtrar por</span><select value={dateField} onChange={(event) => setDateField(event.target.value as 'dueDate' | 'issueDate')}><option value="dueDate">Data de vencimento</option><option value="issueDate">Data de emissão</option></select></label>
        <button className="button button-primary full-button" onClick={handleExport} disabled={working}><Download size={17} />{working ? 'Gerando Excel…' : 'Baixar planilha Excel'}</button>
      </section>
      <section className="panel report-preview"><div className="panel-header"><div><div className="panel-kicker">PRÉVIA DO ARQUIVO</div><h2>O que vai na planilha</h2><p>{exportRows.length} linha{exportRows.length === 1 ? '' : 's'} encontrada{exportRows.length === 1 ? '' : 's'}</p></div><span className="excel-mark">XLSX</span></div>
        <div className="export-columns">{['Fornecedor', 'Documento', 'Pedido', 'Parcela', 'Emissão', 'Vencimento', 'Valor', 'Situação', 'Pagamento'].map((column, index) => <div className="export-column" key={column}><span>{String(index + 1).padStart(2, '0')}</span>{column}</div>)}</div>
        <div className="export-color-legend"><span><i className="legend-red" />Vencida</span><span><i className="legend-amber" />Vence em breve</span><span><i className="legend-green" />Paga</span></div>
        <div className="export-footnote"><ShieldCheck size={16} />As cores também terão o texto da situação para facilitar a leitura.</div>
      </section></div>
    </>
  )
}

function SettingsPage({ dueSoonDays, onChange }: { dueSoonDays: number; onChange: (days: number) => void }) {
  return (
    <>
      <div className="page-heading"><div><div className="eyebrow">PREFERÊNCIAS</div><h1>Administração</h1><p>Configure avisos e revise os dados da empresa.</p></div></div>
      <div className="settings-grid">
        <section className="panel settings-card"><div className="settings-icon"><CalendarDays size={19} /></div><h2>Avisos de vencimento</h2><p>Escolha com quantos dias de antecedência o painel destaca um vencimento.</p><label className="form-field"><span>Alertar quando faltarem</span><select value={dueSoonDays} onChange={(event) => onChange(Number(event.target.value))}>{[3, 5, 7, 10, 15, 30].map((days) => <option key={days} value={days}>{days} dias</option>)}</select></label><div className="settings-helper"><CheckCircle2 size={15} />Essa regra atualiza os indicadores da prévia.</div></section>
        <section className="panel settings-card"><div className="settings-icon mint"><ShieldCheck size={19} /></div><h2>Empresa e acesso</h2><p>Os perfis individuais e a identidade visual serão conectados ao ambiente Supabase.</p><div className="admin-row"><span>Perfil atual</span><strong>Administradora</strong></div><div className="admin-row"><span>Armazenamento</span><strong>Privado e protegido</strong></div><div className="settings-helper"><AlertCircle size={15} />Nenhuma conta ou documento real está conectado.</div></section>
      </div>
    </>
  )
}

export default App
