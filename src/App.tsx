import { useEffect, useMemo, useRef, useState } from 'react'
import type { User } from '@supabase/supabase-js'
import AuthScreen, { PasswordSetupScreen } from './AuthScreen'
import { ReviewDocumentPreview } from './ReviewDocumentPreview'
import { supabase } from './lib/supabase'
import { confirmReview as saveConfirmedReview, excludeReviewFromAccounting, loadWorkspace, persistXmlImport, saveDueSoonDays, setInstallmentPaid, uploadAndProcessDocument, type WorkspaceSnapshot } from './lib/workspace-repository'
import {
  AlertCircle, ArrowRight, Bell, CalendarDays, Check, CheckCircle2,
  ChevronDown, CircleDollarSign, ClipboardCheck, CloudUpload, Download,
  FileCheck2, FileInput, FileText, Filter, LayoutDashboard, Menu, MoreHorizontal,
  Plus, Search, Settings2, ShieldCheck, Sparkles, Trash2, WalletCards, X,
} from 'lucide-react'
import { calculateDashboardMetrics } from './domain/dashboard'
import { buildExportRows, downloadExcel } from './domain/excel-export'
import { editableFieldsFor, isReviewConfirmable, obligationFromReview, parseEditableAmount, reviewDraftFromXml } from './domain/review-drafts'
import { extractPdfTextPages, summarizePdfTextPages, type PdfTextLayerSummary } from './domain/pdf-text-reader'
import { extractInvoiceOrderReference } from './domain/purchase-order-reference'
import { parseFiscalXml } from './domain/xml-reader'
import { mapConcurrent } from './domain/async-pool'
import { parseMoneyCents } from './domain/money'
import { ApprovalsPage, OrdersPage, ReconciliationPage, WorkAccessPage } from './WorkflowPages'
import { BadgeCheck, ShoppingCart } from 'lucide-react'
import type { InstallmentRecord, ObligationRecord, ReviewDraft, ReviewedFieldValues } from './domain/types'
import './App.css'

type Page = 'dashboard' | 'orders' | 'import' | 'review' | 'approvals' | 'obligations' | 'payments' | 'reconciliation' | 'reports' | 'settings'
type FilterMode = 'all' | 'open' | 'overdue' | 'soon' | 'paid'

function localDateOnly(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function formatElapsed(startedAt: number | undefined, now: number): string {
  if (!startedAt) return ''
  const totalSeconds = Math.max(0, Math.floor((now - startedAt) / 1000))
  return `${String(Math.floor(totalSeconds / 60)).padStart(2, '0')}:${String(totalSeconds % 60).padStart(2, '0')}`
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
  { id: 'orders', label: 'Pedidos e faturamento', icon: ShoppingCart },
  { id: 'import', label: 'Importar documentos', icon: FileInput },
  { id: 'review', label: 'Revisar leitura', icon: ClipboardCheck },
  { id: 'approvals', label: 'Aprovações', icon: BadgeCheck },
  { id: 'obligations', label: 'Obrigações', icon: FileText },
  { id: 'payments', label: 'Pagamentos', icon: WalletCards },
  { id: 'reconciliation', label: 'Conciliação', icon: CircleDollarSign },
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

const demoMode = import.meta.env.MODE === 'test' || import.meta.env.VITE_DEMO_MODE === 'true'

function App() {
  const [page, setPage] = useState<Page>('dashboard')
  const [obligationFilter, setObligationFilter] = useState<FilterMode>('all')
  const [obligations, setObligations] = useState<ObligationRecord[]>(demoMode ? demoObligations : [])
  const [reviews, setReviews] = useState<ReviewDraft[]>(demoMode ? demoReviewItems : [])
  const [dueSoonDays, setDueSoonDays] = useState(7)
  const [toast, setToast] = useState('')
  const [query, setQuery] = useState('')
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [user, setUser] = useState<User | null>(null)
  const [authState, setAuthState] = useState<'loading' | 'signed_in' | 'signed_out'>(() =>
    demoMode ? 'signed_in' : supabase ? 'loading' : 'signed_out',
  )
  const [needsPasswordSetup, setNeedsPasswordSetup] = useState(() => {
    if (typeof window === 'undefined') return false
    const inviteType = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('type')
    return inviteType === 'invite' || inviteType === 'recovery'
  })
  const [workspace, setWorkspace] = useState<WorkspaceSnapshot | null>(null)
  const [workspaceState, setWorkspaceState] = useState<'loading' | 'ready' | 'missing' | 'error'>('loading')
  const [workRoles, setWorkRoles] = useState<string[]>([])

  useEffect(() => {
    if (demoMode || !supabase) return
    let active = true
    const currentUserIdRef = { current: null as string | null }
    const updateSession = (sessionUser: User | null) => {
      const nextUserId = sessionUser?.id ?? null
      if (currentUserIdRef.current !== nextUserId) {
        currentUserIdRef.current = nextUserId
        setWorkspace(null)
        setWorkspaceState('loading')
        setObligations([])
        setReviews([])
        setDueSoonDays(7)
      }
      setUser(sessionUser)
      setAuthState(sessionUser ? 'signed_in' : 'signed_out')
    }
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (!active) return
      if (event === 'PASSWORD_RECOVERY') setNeedsPasswordSetup(true)
      updateSession(session?.user ?? null)
    })
    void supabase.auth.getSession().then(({ data, error }) => {
      if (!active) return
      const sessionUser = error ? null : data.session?.user ?? null
      updateSession(sessionUser)
    })
    return () => {
      active = false
      subscription.unsubscribe()
    }
  }, [])

  const workspaceUserId = user?.id

  useEffect(() => {
    if (demoMode || !workspaceUserId) return
    let active = true
    void loadWorkspace(workspaceUserId).then((snapshot) => {
      if (!active) return
      if (!snapshot) {
        setWorkspace(null)
        setWorkspaceState('missing')
        return
      }
      setWorkspace(snapshot)
      setObligations(snapshot.obligations)
      setReviews(snapshot.reviews)
      setDueSoonDays(snapshot.dueSoonDays)
      setWorkspaceState('ready')
    }).catch(() => {
      if (!active) return
      setWorkspaceState('error')
    })
    return () => { active = false }
  }, [workspaceUserId])

  useEffect(() => {
    const organizationId = workspace?.organization.id
    if (!organizationId || !user || !workspace) { setWorkRoles([]); return }
    if (workspace.role === 'administrator') { setWorkRoles(['manager','finance','operator','viewer']); return }
    let active = true
    void supabase?.from('work_unit_members').select('role').eq('organization_id', organizationId).eq('user_id', user.id)
      .then(({ data }) => { if (active) setWorkRoles((data ?? []).map((row) => row.role)) })
    return () => { active = false }
  }, [workspace?.organization.id, workspace?.role, user?.id])

  const refreshWorkspace = async (silent = false): Promise<WorkspaceSnapshot | null> => {
    if (demoMode || !user) return null
    try {
      const snapshot = await loadWorkspace(user.id)
      if (!snapshot) {
        setWorkspaceState('missing')
        return null
      }
      setWorkspace(snapshot)
      setObligations(snapshot.obligations)
      setReviews(snapshot.reviews)
      setDueSoonDays(snapshot.dueSoonDays)
      setWorkspaceState('ready')
      return snapshot
    } catch {
      if (!silent) showToast('Não foi possível atualizar os dados agora. Tente novamente.')
      return null
    }
  }

  const importedDates = demoMode
    ? obligations.map((obligation) => obligation.createdAt)
    : workspace?.receivedAtDates ?? []
  const importedThisMonth = importedDates.filter((value) => value.slice(0, 7) === today.slice(0, 7)).length
  const metrics = useMemo(() => {
    const calculated = calculateDashboardMetrics(obligations, {
      today, dueSoonDays, awaitingReviewCount: reviews.length,
    })
    return { ...calculated, receivedThisMonthCount: importedThisMonth }
  }, [obligations, dueSoonDays, reviews.length, importedThisMonth])

  const openPage = (nextPage: Page, filter: FilterMode = 'all') => {
    setPage(nextPage)
    setObligationFilter(filter)
    setSidebarOpen(false)
  }

  const showToast = (message: string) => {
    setToast(message)
    window.setTimeout(() => setToast(''), 3200)
  }

  const markPaid = async (obligationId: string, installmentId: string) => {
    if (demoMode) {
      setObligations((current) => current.map((obligation) => obligation.id !== obligationId ? obligation : {
        ...obligation,
        installments: obligation.installments.map((installment) => installment.id !== installmentId ? installment : {
          ...installment, status: 'paid', paidAt: today,
        }),
      }))
      showToast('Pagamento registrado na prévia desta sessão.')
      return
    }
    if (!user || !workspace) return
    try {
      const match = obligations.find((obligation) => obligation.id === obligationId)
        ?.installments.find((installment) => installment.id === installmentId)
      if (!match) throw new Error('INSTALLMENT_NOT_FOUND')
      await setInstallmentPaid({
        organizationId: workspace.organization.id,
        installmentId,
        paidAt: today,
        paidCents: match.amountCents,
        userId: user.id,
      })
      await refreshWorkspace()
      showToast('Pagamento registrado.')
    } catch {
      showToast('Não foi possível registrar o pagamento. Atualize a lista e tente novamente.')
    }
  }

  const confirmReview = async (draft: ReviewDraft, fields: ReviewedFieldValues): Promise<boolean> => {
    const obligation = obligationFromReview(fields, {
      id: `session-${Date.now()}`,
      createdAt: new Date().toISOString(),
    })
    if (!obligation) {
      showToast('Preencha fornecedor, vencimento válido e valor antes de confirmar.')
      return false
    }
    if (demoMode) {
      setObligations((current) => [obligation, ...current])
      setReviews((current) => current.filter((item) => item.id !== draft.id))
      showToast('Obrigação adicionada à prévia desta sessão.')
      return true
    }
    if (!user || !workspace) {
      showToast('Sua sessão expirou. Entre novamente antes de confirmar.')
      return false
    }
    try {
      const confirmation = await saveConfirmedReview({
        organizationId: workspace.organization.id,
        userId: user.id,
        draft,
        fields,
      })
      setObligations((current) => [{ ...obligation, id: confirmation.obligationId }, ...current])
      setReviews((current) => current.filter((item) => item.id !== draft.id))
      void refreshWorkspace(true)
      showToast(confirmation.linkedToOrder ? 'Obrigação confirmada e vinculada ao pedido identificado.' : 'Obrigação confirmada. Não foi encontrada correspondência única de pedido; o registro foi salvo sem vínculo automático.')
      return true
    } catch {
      void refreshWorkspace(true)
      showToast('A confirmação não retornou a tempo ou falhou. Atualize a fila antes de tentar novamente; o sistema impede confirmar o mesmo documento duas vezes.')
      return false
    }
  }

  const excludeReview = async (draft: ReviewDraft): Promise<boolean> => {
    if (demoMode) {
      setReviews((current) => current.filter((item) => item.id !== draft.id))
      showToast('Documento retirado da contabilização nesta prévia.')
      return true
    }
    if (!user || !workspace) {
      showToast('Sua sessão expirou. Entre novamente antes de atualizar a revisão.')
      return false
    }
    try {
      await excludeReviewFromAccounting({ organizationId: workspace.organization.id, draft })
      setReviews((current) => current.filter((item) => item.id !== draft.id))
      void refreshWorkspace(true)
      showToast('Documento retirado da contabilização. O arquivo original foi mantido e nenhuma obrigação foi criada.')
      return true
    } catch {
      void refreshWorkspace(true)
      showToast('Não foi possível retirar o arquivo. Atualize a fila e tente novamente.')
      return false
    }
  }

  const changeDueSoonDays = async (days: number) => {
    if (demoMode) {
      setDueSoonDays(days)
      return
    }
    if (!workspace) return
    try {
      await saveDueSoonDays({ organizationId: workspace.organization.id, days })
      setDueSoonDays(days)
      showToast('Prazo do alerta atualizado.')
    } catch {
      showToast('Não foi possível salvar o prazo do alerta.')
    }
  }

  const handleParsedDrafts = async (drafts: ReviewDraft[]) => {
    if (demoMode) {
      setReviews((current) => [...drafts, ...current])
      if (drafts.length) openPage('review')
      return
    }
    await refreshWorkspace()
    if (drafts.length) openPage('review')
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

  if (!demoMode) {
    if (authState === 'loading') return <LoadingScreen message="Verificando acesso seguro…" />
    const liveSupabase = supabase
    if (!liveSupabase || authState === 'signed_out') return <AuthScreen />
    if (needsPasswordSetup) return <PasswordSetupScreen onComplete={() => setNeedsPasswordSetup(false)} />
    if (workspaceState === 'loading') return <LoadingScreen message="Carregando o painel…" />
    if (workspaceState === 'missing') {
      return <AccessScreen onSignOut={() => { void liveSupabase.auth.signOut() }} message="Sua conta ainda não está vinculada à empresa. Peça à administradora para liberar o acesso." />
    }
    if (workspaceState === 'error') {
      return <AccessScreen onSignOut={() => { void liveSupabase.auth.signOut() }} message="Não foi possível carregar os dados da empresa. Confira a conexão e tente entrar novamente." />
    }
  }

  const pageTitle = navItems.find((item) => item.id === page)?.label ?? 'Visão geral'
  const displayName = user
    ? String(user.user_metadata?.full_name ?? user.email?.split('@')[0] ?? 'Equipe')
    : 'Glaucia'
  const organizationName = workspace?.organization.name ?? 'FIBRA Engenharia'
  const roleLabel = workspace?.role === 'administrator' ? 'Administradora'
    : workspace?.role === 'operator' ? 'Operação' : workspace?.role === 'viewer' ? 'Consulta' : 'Prévia'
  const canWrite = demoMode || workspace?.role === 'administrator' || workspace?.role === 'operator'
  const canAdmin = demoMode || workspace?.role === 'administrator'
  const canApprove = demoMode || workspace?.role === 'administrator' || workRoles.includes('manager')
  const canFinance = demoMode || workspace?.role === 'administrator' || workRoles.includes('finance')

  return (
    <div className="app-shell">
      <aside className={`sidebar ${sidebarOpen ? 'sidebar-open' : ''}`}>
        <div className="brand-lockup">
          <img className="brand-logo" src="/fibra-logo.png" alt="FIBRA — engenharia de instalações" />
          <button className="icon-button sidebar-close" onClick={() => setSidebarOpen(false)} aria-label="Fechar menu"><X size={19} /></button>
        </div>

        <div className="workspace-label">{organizationName.toLocaleUpperCase('pt-BR')}</div>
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
        <button className="account-switcher" onClick={() => demoMode ? openPage('settings') : void supabase?.auth.signOut()} title={demoMode ? 'Abrir administração' : 'Sair da conta'}>
          <div className="avatar avatar-sidebar">{displayName.slice(0, 1).toLocaleUpperCase('pt-BR')}</div>
          <div className="account-copy"><strong>{displayName}</strong><span>{roleLabel}</span></div>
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
            <button className="avatar avatar-top" onClick={() => demoMode ? openPage('settings') : void supabase?.auth.signOut()} aria-label={demoMode ? 'Abrir administração' : 'Sair da conta'}>{displayName.slice(0, 1).toLocaleUpperCase('pt-BR')}</button>
          </div>
        </header>

        <div className="page-content">
          {demoMode && <div className="preview-banner">
            <div className="preview-banner-icon"><Sparkles size={16} /></div>
            <span><strong>Prévia de desenvolvimento.</strong> Dados demonstrativos; arquivos não saem do navegador nesta prévia.</span>
            <button aria-label="Fechar aviso" onClick={(event) => event.currentTarget.parentElement?.remove()}><X size={15} /></button>
          </div>}

          {page === 'dashboard' && (
            <DashboardPage
              metrics={metrics}
              obligations={obligations}
              reviews={reviews}
              dueSoonDays={dueSoonDays}
              onNavigate={openPage}
              onImport={() => openPage('import')}
              receivedAtDates={importedDates}
              userName={displayName}
            />
          )}
          {page === 'orders' && !demoMode && user && workspace && <OrdersPage organizationId={workspace.organization.id} userId={user.id} role={workspace.role} canAdmin={canAdmin} canWrite={canWrite || workRoles.includes('operator') || workRoles.includes('manager')} canApprove={canApprove} canFinance={canFinance} onToast={showToast} />}
          {page === 'import' && <ImportPage
            onToast={showToast}
            onParsedDrafts={handleParsedDrafts}
            demoMode={demoMode}
            onOpenOrders={() => openPage('orders')}
            onOpenSettings={() => openPage('settings')}
            liveContext={!demoMode && user && workspace ? {
              organizationId: workspace.organization.id,
              userId: user.id,
              canWrite: canWrite || workRoles.includes('operator') || workRoles.includes('manager'),
            } : null}
          />}
          {page === 'approvals' && !demoMode && user && workspace && <ApprovalsPage organizationId={workspace.organization.id} userId={user.id} role={workspace.role} canAdmin={canAdmin} canWrite={canWrite} canApprove={canApprove} canFinance={canFinance} onToast={showToast} />}
          {page === 'reconciliation' && !demoMode && user && workspace && <ReconciliationPage organizationId={workspace.organization.id} userId={user.id} role={workspace.role} canAdmin={canAdmin} canWrite={canWrite} canApprove={canApprove} canFinance={canFinance} onToast={showToast} />}
          {page === 'review' && <ReviewPage
            items={reviews}
            onConfirm={confirmReview}
            onExclude={excludeReview}
            canWrite={canWrite}
            confirmedCount={obligations.length}
            onOpenReports={() => openPage('reports')}
            onRefresh={() => refreshWorkspace()}
            demoMode={demoMode}
          />}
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
          {page === 'settings' && <>{!demoMode && user && workspace && <WorkAccessPage organizationId={workspace.organization.id} userId={user.id} role={workspace.role} canAdmin={canAdmin} canWrite={canWrite} canApprove={canApprove} canFinance={canFinance} onToast={showToast} />}<SettingsPage dueSoonDays={dueSoonDays} onChange={changeDueSoonDays} organizationName={organizationName} roleLabel={roleLabel} /></>}
        </div>
      </main>
      {toast && <div className="toast" role="status"><CheckCircle2 size={18} />{toast}</div>}
    </div>
  )
}

function LoadingScreen({ message }: { message: string }) {
  return <main className="auth-shell"><section className="auth-card"><div className="auth-brand"><img className="brand-logo" src="/fibra-logo.png" alt="FIBRA — engenharia de instalações" /></div><p>{message}</p></section></main>
}

function AccessScreen({ message, onSignOut }: { message: string; onSignOut: () => void }) {
  return <main className="auth-shell"><section className="auth-card"><div className="auth-brand"><img className="brand-logo" src="/fibra-logo.png" alt="FIBRA — engenharia de instalações" /></div><div className="auth-icon"><ShieldCheck size={21} /></div><h1>Acesso não liberado</h1><p>{message}</p><button className="button button-secondary auth-signout" onClick={onSignOut}>Sair</button></section></main>
}

interface DashboardPageProps {
  metrics: ReturnType<typeof calculateDashboardMetrics>
  obligations: ObligationRecord[]
  reviews: ReviewDraft[]
  dueSoonDays: number
  onNavigate: (page: Page, filter?: FilterMode) => void
  onImport: () => void
  receivedAtDates: string[]
  userName: string
}

function DashboardPage({ metrics, obligations, reviews, dueSoonDays, onNavigate, onImport, receivedAtDates, userName }: DashboardPageProps) {
  const weekday = new Intl.DateTimeFormat('pt-BR', { weekday: 'long' }).format(new Date(`${today}T12:00:00`)).toLocaleUpperCase('pt-BR')
  const cards = [
    { label: 'Em aberto', value: metrics.openCount, detail: formatMoney(metrics.openCents), icon: CircleDollarSign, tone: 'blue', filter: 'open' as FilterMode },
    { label: 'Vencidas', value: metrics.overdueCount, detail: formatMoney(metrics.overdueCents), icon: AlertCircle, tone: 'red', filter: 'overdue' as FilterMode },
    { label: 'Vencem em breve', value: metrics.dueSoonCount, detail: formatMoney(metrics.dueSoonCents), icon: CalendarDays, tone: 'amber', filter: 'soon' as FilterMode },
    { label: 'Aguardando revisão', value: metrics.awaitingReviewCount, detail: 'documentos para conferir', icon: ClipboardCheck, tone: 'purple', filter: 'all' as FilterMode },
    { label: 'Importadas neste mês', value: metrics.receivedThisMonthCount, detail: 'pela data de envio ao sistema', icon: FileCheck2, tone: 'green', filter: 'all' as FilterMode },
  ]
  const monthlyFlow = Array.from({ length: 4 }, (_, index) => {
    const monthsBack = 3 - index
    const date = new Date(`${today}T12:00:00`)
    date.setDate(1)
    date.setMonth(date.getMonth() - monthsBack)
    const monthKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
    return {
      key: monthKey,
      month: new Intl.DateTimeFormat('pt-BR', { month: 'short' }).format(date).replace('.', ''),
      value: receivedAtDates.filter((value) => value.slice(0, 7) === monthKey).length,
      current: monthsBack === 0,
    }
  })
  const chartMax = Math.max(60, ...monthlyFlow.map((item) => item.value))
  const withinMonthlyRange = metrics.receivedThisMonthCount >= 30 && metrics.receivedThisMonthCount <= 60
  const upcoming = obligations.flatMap((obligation) => obligation.installments.map((installment) => ({ obligation, installment })))
    .filter(({ installment }) => installment.status === 'open' && installment.dueDate && installment.dueDate >= today)
    .sort((a, b) => (a.installment.dueDate ?? '').localeCompare(b.installment.dueDate ?? ''))
    .slice(0, 4)

  return (
    <>
      <div className="page-heading heading-dashboard">
        <div><div className="eyebrow">{weekday} · VISÃO FINANCEIRA</div><h1>Bom dia, {userName} <span className="wave">✦</span></h1><p>Acompanhe suas notas, compromissos e vencimentos em um só lugar.</p></div>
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
            <div><div className="panel-kicker">ACOMPANHAMENTO</div><h2>Fluxo de documentos</h2><p>Contagem pela data de importação, não pela emissão da nota.</p></div>
            <button className="select-button">Últimos 4 meses <ChevronDown size={15} /></button>
          </div>
          <div className="chart-legend"><span><i className="legend-dot legend-primary" />Documentos importados</span><span><i className="legend-dot legend-muted" />Média mensal</span></div>
          <div className="bar-chart" role="img" aria-label="Quantidade real de documentos importados por mês">
            {monthlyFlow.map((item) => (
              <div className="bar-column" key={item.key}>
                <span className="bar-value">{item.value}</span><div className="bar-track"><div className={`bar-fill ${item.current ? 'bar-current' : ''}`} style={{ height: `${Math.max(5, item.value / chartMax * 100)}%` }} /></div><span className="bar-month">{item.month}</span>
              </div>
            ))}
            <div className="average-line"><span>faixa de fluxo esperada · 30 a 60 notas/mês</span></div>
          </div>
          <div className="chart-footnote"><span><span className="footnote-dot" />{withinMonthlyRange ? 'Dentro da faixa mensal esperada' : 'Fora da faixa mensal de referência'}</span><button onClick={() => onNavigate('obligations')}>Ver documentos <ArrowRight size={15} /></button></div>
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
  purchaseOrderId?: string
  status: 'selected' | 'uploading' | 'reading' | 'saving' | 'read' | 'manual_review' | 'pdf_text' | 'pdf_mixed' | 'pdf_scan' | 'ocr_pending' | 'duplicate' | 'error'
  processingStartedAt?: number
  pdfSummary?: PdfTextLayerSummary
}

interface LiveImportContext {
  organizationId: string
  userId: string
  canWrite: boolean
}

type ImportOrderOption = { id: string; work_unit_id: string; order_number: string; supplier_name: string; billing_type: 'fibra' | 'direct'; work_units?: { name: string } }
type ImportUnitOption = { id: string; name: string; kind: 'work' | 'headquarters' }

function ImportPage({ onToast, onParsedDrafts, demoMode, onOpenOrders, onOpenSettings, liveContext }: {
  onToast: (message: string) => void
  onParsedDrafts: (drafts: ReviewDraft[]) => void | Promise<void>
  demoMode: boolean
  onOpenOrders: () => void
  onOpenSettings: () => void
  liveContext: LiveImportContext | null
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [files, setFiles] = useState<SelectedImportFile[]>([])
  const [dragging, setDragging] = useState(false)
  const [processing, setProcessing] = useState(false)
  const [availableOrders, setAvailableOrders] = useState<ImportOrderOption[]>([])
  const [units, setUnits] = useState<ImportUnitOption[]>([])
  const [ordersLoading, setOrdersLoading] = useState(false)
  const [quickOrderOpen, setQuickOrderOpen] = useState(false)
  const [quickOrderSaving, setQuickOrderSaving] = useState(false)
  const [quickOrder, setQuickOrder] = useState({ workUnitId: '', orderNumber: '', supplierName: '', amount: '', description: '', billingType: 'fibra' as 'fibra' | 'direct' })
  const [selectedOrderId, setSelectedOrderId] = useState('')
  const [selectedWorkUnitId, setSelectedWorkUnitId] = useState('')
  const selectedOrder = availableOrders.find((order) => order.id === selectedOrderId)
  const orderForFile = (entry: SelectedImportFile) => availableOrders.find((order) => order.id === (entry.purchaseOrderId || selectedOrderId))
  const [clockNow, setClockNow] = useState(0)
  useEffect(() => {
    if (!processing) return
    const timer = window.setInterval(() => setClockNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [processing])
  useEffect(() => {
    if (!liveContext || !supabase) return
    let active = true
    setOrdersLoading(true)
    void Promise.all([
      supabase.from('purchase_orders').select('id,work_unit_id,order_number,supplier_name,billing_type,work_units(name)')
        .eq('organization_id', liveContext.organizationId).in('status', ['open','partially_billed'])
        .order('created_at', { ascending: false }),
      supabase.from('work_units').select('id,name,kind').eq('organization_id', liveContext.organizationId).eq('active', true).order('name'),
    ]).then(([ordersResult, unitsResult]) => {
        if (!active) return
        if (ordersResult.error || unitsResult.error) { onToast('Não foi possível carregar pedidos e obras. Atualize a página e tente novamente.'); return }
        const orderRows = (ordersResult.data ?? []) as unknown as ImportOrderOption[]
        const unitRows = (unitsResult.data ?? []) as ImportUnitOption[]
        setAvailableOrders(orderRows)
        setUnits(unitRows)
        setSelectedWorkUnitId((current) => current || unitRows[0]?.id || '')
        setQuickOrder((current) => ({ ...current, workUnitId: current.workUnitId || unitRows[0]?.id || '' }))
        setSelectedOrderId((current) => current)
      })
      .catch(() => { if (active) onToast('Não foi possível carregar pedidos e obras.') })
      .finally(() => { if (active) setOrdersLoading(false) })
    return () => { active = false }
  }, [liveContext?.organizationId])

  const createQuickOrder = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!liveContext || !supabase || !liveContext.canWrite || !quickOrder.workUnitId) {
      onToast('Escolha uma obra ou Sede e confira sua permissão para cadastrar pedidos.')
      return
    }
    if (!quickOrder.orderNumber.trim() || !quickOrder.supplierName.trim()) {
      onToast('Informe o número do pedido e o fornecedor. Valor e descrição são opcionais.')
      return
    }
    const amountCents = quickOrder.amount.trim() ? parseMoneyCents(quickOrder.amount) : null
    if (quickOrder.amount.trim() && (amountCents === null || amountCents < 0)) {
      onToast('Confira o valor previsto ou deixe o campo em branco.')
      return
    }
    setQuickOrderSaving(true)
    try {
      const { data, error } = await supabase.from('purchase_orders').insert({
        organization_id: liveContext.organizationId,
        work_unit_id: quickOrder.workUnitId,
        order_number: quickOrder.orderNumber.trim(),
        supplier_name: quickOrder.supplierName.trim(),
        description: quickOrder.description.trim() || null,
        amount_cents: amountCents,
        billing_type: quickOrder.billingType,
        created_by: liveContext.userId,
      }).select('id,work_unit_id,order_number,supplier_name,billing_type,work_units(name)').single()
      if (error) throw error
      const created = data as unknown as ImportOrderOption
      setAvailableOrders((current) => [created, ...current])
      setSelectedOrderId(created.id)
      setFiles((current) => current.map((entry) => entry.purchaseOrderId ? entry : { ...entry, purchaseOrderId: created.id }))
      setQuickOrder((current) => ({ ...current, orderNumber: '', supplierName: '', amount: '', description: '' }))
      setQuickOrderOpen(false)
      onToast('Pedido cadastrado e selecionado para os arquivos sem vínculo. A leitura vai preencher os dados da nota para conferência.')
    } catch {
      onToast('Não foi possível cadastrar esse pedido. Verifique a obra e se o número já existe nela.')
    } finally {
      setQuickOrderSaving(false)
    }
  }
  const updateFileStatus = (file: File, status: SelectedImportFile['status']) => {
    setFiles((current) => current.map((item) => item.file === file
      ? { ...item, status, ...(status === 'uploading' ? { processingStartedAt: Date.now() } : {}) }
      : item))
  }

  const addFiles = (selected: FileList | File[]) => {
    if (processing) {
      onToast('Aguarde a conclusão da leitura atual antes de adicionar outros arquivos.')
      return
    }
    const incoming = Array.from(selected).filter((file) => /\.(pdf|xml|png|jpe?g|tiff?)$/i.test(file.name))
    setFiles((current) => [
      ...current,
      ...incoming.filter((file) => !current.some((old) => old.file.name === file.name && old.file.size === file.size))
        .map((file) => ({ file, status: 'selected' as const })),
    ])
    if (incoming.length === 0) onToast('Selecione um PDF, XML ou imagem compatível.')
  }

  const processFiles = async () => {
    if (files.length === 0) {
      onToast('Adicione um PDF, XML ou imagem antes de iniciar a análise.')
      return
    }
    if (!demoMode && !liveContext) {
      onToast('A sessão ainda não está vinculada a uma empresa.')
      return
    }
    if (liveContext && !liveContext.canWrite) {
      onToast('Seu perfil pode consultar dados, mas não pode importar documentos.')
      return
    }
    setProcessing(true)
    const drafts: ReviewDraft[] = []
    const failed = new Set<string>()
    const manualReviewFiles = new Set<File>()
    const duplicateFiles = new Set<File>()
    const pdfSummaries = new Map<string, PdfTextLayerSummary>()
    try {
      if (demoMode) {
        const xmlFiles = files.filter((item) => item.file.name.toLocaleLowerCase('pt-BR').endsWith('.xml'))
        const pdfFiles = files.filter((item) => item.file.name.toLocaleLowerCase('pt-BR').endsWith('.pdf'))
        const imageFiles = files.filter((item) => !item.file.name.toLocaleLowerCase('pt-BR').endsWith('.xml') && !item.file.name.toLocaleLowerCase('pt-BR').endsWith('.pdf'))
        for (const entry of xmlFiles) {
          try {
            const xml = await entry.file.text()
            if (!xml.trim() || xml.length > 15_000_000) throw new Error('invalid xml size')
            drafts.push(reviewDraftFromXml(entry.file.name, parseFiscalXml(xml)))
          } catch {
            failed.add(`${entry.file.name}:${entry.file.size}:${entry.file.lastModified}`)
          }
        }
        for (const entry of pdfFiles) {
          const key = `${entry.file.name}:${entry.file.size}:${entry.file.lastModified}`
          try {
            const pages = await extractPdfTextPages(entry.file)
            pdfSummaries.set(key, summarizePdfTextPages(pages))
          } catch {
            failed.add(key)
          }
        }
        setFiles((current) => current.map((entry) => {
          const key = `${entry.file.name}:${entry.file.size}:${entry.file.lastModified}`
          if (failed.has(key)) return { ...entry, status: 'error', pdfSummary: undefined }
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
        if (drafts.length) await onParsedDrafts(drafts)
        const messages: string[] = []
        if (xmlFiles.length) messages.push(`${drafts.length} de ${xmlFiles.length} XML lido${drafts.length === 1 ? '' : 's'} localmente para revisão.`)
        if (pdfSummaries.size) {
          const pagesWithText = [...pdfSummaries.values()].reduce((sum, summary) => sum + summary.pagesWithText, 0)
          const pagesWithoutText = [...pdfSummaries.values()].reduce((sum, summary) => sum + summary.pagesWithoutText, 0)
          messages.push(`${pdfSummaries.size} PDF analisado${pdfSummaries.size === 1 ? '' : 's'} no navegador: ${pagesWithText} página${pagesWithText === 1 ? '' : 's'} com texto selecionável e ${pagesWithoutText} sem texto pesquisável; OCR ainda não está ativo na prévia.`)
        }
        if (imageFiles.length) messages.push(`${imageFiles.length} imagem${imageFiles.length === 1 ? '' : 's'} aguardando OCR.`)
        if (failed.size) messages.push(`${failed.size} arquivo${failed.size === 1 ? '' : 's'} não pôde${failed.size === 1 ? '' : 'ram'} ser analisado.`)
        onToast(messages.join(' '))
        return
      }

      const liveFiles = files.filter((entry) => entry.status !== 'read' && entry.status !== 'manual_review' && entry.status !== 'duplicate')
      if (liveFiles.length === 0) {
        onToast('Todos os arquivos desta lista já foram analisados. Selecione novos documentos para continuar.')
        return
      }
      const xmlFiles = liveFiles.filter((item) => item.file.name.toLocaleLowerCase('pt-BR').endsWith('.xml'))
      const nonXmlFiles = liveFiles.filter((item) => !item.file.name.toLocaleLowerCase('pt-BR').endsWith('.xml'))
      const results = await mapConcurrent(liveFiles, 2, async (entry) => {
        const key = `${entry.file.name}:${entry.file.size}:${entry.file.lastModified}`
        const fileOrder = orderForFile(entry)
        updateFileStatus(entry.file, 'uploading')
        try {
          let parsed: ReviewDraft[]
          if (entry.file.name.toLocaleLowerCase('pt-BR').endsWith('.xml')) {
            updateFileStatus(entry.file, 'reading')
            const xml = await entry.file.text()
            if (!xml.trim() || xml.length > 15_000_000) throw new Error('XML_SIZE_NOT_ALLOWED')
            const draft = reviewDraftFromXml(entry.file.name, parseFiscalXml(xml))
            updateFileStatus(entry.file, 'saving')
            parsed = [await persistXmlImport({
              organizationId: liveContext!.organizationId,
              userId: liveContext!.userId,
              file: entry.file,
              draft,
              workUnitId: fileOrder?.work_unit_id ?? selectedWorkUnitId,
              purchaseOrderId: fileOrder?.id,
            })]
          } else {
            parsed = await uploadAndProcessDocument({
              organizationId: liveContext!.organizationId,
              userId: liveContext!.userId,
              file: entry.file,
              workUnitId: fileOrder?.work_unit_id ?? selectedWorkUnitId,
              purchaseOrderId: fileOrder?.id,
              onProgress: (stage) => updateFileStatus(entry.file, stage),
            })
          }
          if (entry.file.name.toLocaleLowerCase('pt-BR').endsWith('.pdf') && parsed.length === 1 && !parsed[0].orderNumber) {
            try {
              const pages = await extractPdfTextPages(entry.file)
              const detectedOrder = extractInvoiceOrderReference(pages.map((page) => page.text).join('\n'))
              if (detectedOrder) parsed = [{ ...parsed[0], orderNumber: detectedOrder }]
            } catch { /* A leitura principal já foi concluída; deixe o campo para conferência humana. */ }
          }
          if (parsed.some((draft) => draft.source === 'manual')) {
            manualReviewFiles.add(entry.file)
            updateFileStatus(entry.file, 'manual_review')
          } else {
            updateFileStatus(entry.file, 'read')
          }
          return parsed
        } catch (error) {
          const code = error instanceof Error ? error.message : ''
          if (code === 'DOCUMENT_ALREADY_IMPORTED') {
            duplicateFiles.add(entry.file)
            updateFileStatus(entry.file, 'duplicate')
          } else {
            failed.add(key)
            updateFileStatus(entry.file, 'error')
          }
          return []
        }
      })
      drafts.push(...results.flat())
      if (drafts.length) await onParsedDrafts(drafts)
      const successfulNonXml = nonXmlFiles.filter((entry) =>
        !failed.has(`${entry.file.name}:${entry.file.size}:${entry.file.lastModified}`) && !manualReviewFiles.has(entry.file) && !duplicateFiles.has(entry.file),
      ).length
      const manualReviewCount = nonXmlFiles.filter((entry) => manualReviewFiles.has(entry.file)).length
      const messages: string[] = []
      if (xmlFiles.length) messages.push(`${xmlFiles.length - [...failed].filter((key) => xmlFiles.some((entry) => key.startsWith(`${entry.file.name}:`))).length} XML processado${xmlFiles.length === 1 ? '' : 's'} e salvo para revisão.`)
      if (successfulNonXml) {
        const completedVerb = successfulNonXml === 1 ? 'teve' : 'tiveram'
        const waitVerb = successfulNonXml === 1 ? 'aguarda' : 'aguardam'
        messages.push(`${successfulNonXml} arquivo${successfulNonXml === 1 ? '' : 's'} PDF/imagem ${completedVerb} a leitura automática concluída e ${waitVerb} confirmação.`)
      }
      if (manualReviewCount) {
        const failedVerb = manualReviewCount === 1 ? 'não concluiu' : 'não concluíram'
        const reviewVerb = manualReviewCount === 1 ? 'requer' : 'requerem'
        messages.push(`A leitura automática ${failedVerb}; ${manualReviewCount} arquivo${manualReviewCount === 1 ? '' : 's'} PDF/imagem ${reviewVerb} conferência manual.`)
      }
      if (drafts.length === 0 && failed.size === 0 && duplicateFiles.size === 0) messages.push('Os arquivos foram registrados como documentos de apoio; nenhuma cobrança foi criada.')
      if (duplicateFiles.size) messages.push(`${duplicateFiles.size} documento${duplicateFiles.size === 1 ? '' : 's'} já havia${duplicateFiles.size === 1 ? '' : 'm'} sido importado${duplicateFiles.size === 1 ? '' : 's'}; nenhuma nova leitura foi iniciada.`)
      if (failed.size) messages.push(`${failed.size} arquivo${failed.size === 1 ? '' : 's'} não concluiu a leitura. O documento permanece para conferência.`)
      onToast(messages.join(' '))
    } finally {
      setProcessing(false)
    }
  }

  const activeCount = files.filter((entry) => entry.status === 'uploading' || entry.status === 'reading' || entry.status === 'saving').length
  const waitingCount = files.filter((entry) => entry.status === 'selected').length
  const processedCount = Math.max(0, files.length - waitingCount - activeCount)
  const pendingImportCount = files.filter((entry) => entry.status !== 'read' && entry.status !== 'manual_review' && entry.status !== 'duplicate').length

  return (
    <>
      <div className="page-heading"><div><div className="eyebrow">ENTRADA DE DOCUMENTOS</div><h1>Importar documentos</h1><p>Selecione várias notas, faturas e boletos de uma vez; cada arquivo entra na fila para conferência.</p></div><span className="tag tag-demo"><Sparkles size={14} />{demoMode ? 'Prévia' : 'Leitura controlada'}</span></div>
      <div className="import-layout">
        {!demoMode && liveContext && <section className="panel import-order-select">
          <div><div className="panel-kicker">VÍNCULO COM O PEDIDO</div><h2>Vincule agora ou deixe o sistema localizar</h2><p>Se o número do pedido estiver na nota, o sistema busca um vínculo único depois da leitura. Escolha a obra padrão para documentos sem vínculo confirmado.</p></div>
          <label>Obra/unidade padrão<select value={selectedWorkUnitId} onChange={(event) => setSelectedWorkUnitId(event.target.value)} disabled={processing || ordersLoading || units.length === 0}><option value="">Selecione uma obra/unidade</option>{units.map((unit) => <option key={unit.id} value={unit.id}>{unit.name}{unit.kind === 'headquarters' ? ' · Sede' : ''}</option>)}</select></label>
          <label>Pedido padrão<select value={selectedOrderId} onChange={(event) => setSelectedOrderId(event.target.value)} disabled={processing || ordersLoading || availableOrders.length === 0}><option value="">{ordersLoading ? 'Carregando pedidos…' : 'Nenhum pedido disponível'}</option>{availableOrders.map((order) => <option key={order.id} value={order.id}>{order.billing_type === 'direct' ? 'Direto' : 'Fibra'} · {order.order_number} · {order.supplier_name} · {order.work_units?.name ?? 'Obra'}</option>)}</select></label>
          {selectedOrder && <span className={`billing-badge ${selectedOrder.billing_type}`}>{selectedOrder.billing_type === 'direct' ? 'Faturamento Direto' : 'Faturamento Fibra'} · {selectedOrder.work_units?.name ?? 'Obra'}</span>}
          {!ordersLoading && availableOrders.length === 0 && <div className="import-order-empty" role="status"><strong>A leitura da nota não depende de cadastro prévio do pedido</strong><span>Você pode importar e revisar a nota agora. Para vincular automaticamente, importe antes os PDFs dos pedidos em “Pedidos e faturamento”.</span><div><button className="button button-primary button-small" onClick={onOpenOrders}>Importar pedidos em PDF</button>{units.length === 0 && <button className="text-button" onClick={onOpenSettings}>Cadastrar obra/Sede</button>}</div></div>}
          {!ordersLoading && availableOrders.length > 0 && <p className="import-order-hint">Se o número do pedido não estiver na nota ou houver mais de uma correspondência, o vínculo não será adivinhado; confira a revisão.</p>}
        </section>}
        {quickOrderOpen && liveContext && <section className="panel quick-order-panel"><div className="panel-header"><div><div className="panel-kicker">CADASTRO RÁPIDO</div><h2>Novo pedido para liberar a leitura</h2><p>Informe o número e o fornecedor. Valor previsto e descrição podem ficar em branco.</p></div><button className="icon-button" aria-label="Fechar cadastro rápido" onClick={() => setQuickOrderOpen(false)} disabled={quickOrderSaving}><X size={17}/></button></div>
          {units.length === 0 ? <div className="import-order-empty"><span>Cadastre uma obra ou Sede antes de criar o pedido.</span><button className="button button-secondary button-small" onClick={onOpenSettings}>Abrir Administração</button></div> : <form className="quick-order-fields" onSubmit={(event) => void createQuickOrder(event)}>
            <label>Obra / unidade<select value={quickOrder.workUnitId} onChange={(event) => setQuickOrder((current) => ({ ...current, workUnitId: event.target.value }))} required><option value="">Selecione</option>{units.map((unit) => <option key={unit.id} value={unit.id}>{unit.name}{unit.kind === 'headquarters' ? ' · Sede' : ''}</option>)}</select></label>
            <label>Modalidade<select value={quickOrder.billingType} onChange={(event) => setQuickOrder((current) => ({ ...current, billingType: event.target.value as 'fibra' | 'direct' }))}><option value="fibra">Faturamento Fibra</option><option value="direct">Faturamento Direto</option></select></label>
            <label>Número do pedido<input value={quickOrder.orderNumber} onChange={(event) => setQuickOrder((current) => ({ ...current, orderNumber: event.target.value }))} required maxLength={100}/></label>
            <label>Fornecedor<input value={quickOrder.supplierName} onChange={(event) => setQuickOrder((current) => ({ ...current, supplierName: event.target.value }))} required maxLength={240}/></label>
            <label>Valor previsto do pedido <span className="field-optional">opcional</span><input inputMode="decimal" placeholder="Pode deixar em branco" value={quickOrder.amount} onChange={(event) => setQuickOrder((current) => ({ ...current, amount: event.target.value }))}/></label>
            <label>Descrição <span className="field-optional">opcional</span><input placeholder="Pode deixar em branco" value={quickOrder.description} onChange={(event) => setQuickOrder((current) => ({ ...current, description: event.target.value }))}/></label>
            <div className="quick-order-footer"><span>A leitura do PDF/XML preencherá os dados e o valor da nota na revisão.</span><button className="button button-primary" disabled={quickOrderSaving}>{quickOrderSaving ? 'Salvando pedido…' : 'Salvar e selecionar'} <ArrowRight size={15}/></button></div>
          </form>}
        </section>}
        <div className={`upload-zone ${dragging ? 'dragging' : ''}`} onDragOver={(event) => { event.preventDefault(); setDragging(true) }} onDragLeave={() => setDragging(false)} onDrop={(event) => { event.preventDefault(); setDragging(false); addFiles(event.dataTransfer.files) }}>
          <div className="upload-illustration"><CloudUpload size={30} strokeWidth={1.6} /></div>
          <h2>Arraste seus arquivos para cá</h2><p>ou escolha os documentos no computador</p>
          <button className="button button-primary" onClick={() => inputRef.current?.click()} disabled={processing}><FileInput size={17} />Selecionar arquivos</button>
          <input ref={inputRef} className="visually-hidden" type="file" multiple disabled={processing} accept=".pdf,.xml,.png,.jpg,.jpeg,.tif,.tiff" onChange={(event) => {
            if (event.currentTarget.files) addFiles(event.currentTarget.files)
            event.currentTarget.value = ''
          }} />
          <div className="upload-formats"><span>PDF</span><span>XML</span><span>JPG</span><span>PNG</span><span>TIFF</span></div>
          <small>{demoMode ? 'Prévia: XML lido no navegador; PDFs apenas avaliados quanto à camada de texto.' : 'XML é analisado localmente. PDFs e imagens são enviados ao armazenamento privado e ao LlamaParse após sua ação.'} No computador, segure Ctrl para selecionar vários arquivos.</small>
        </div>
        <aside className="panel import-guide">
          <div className="panel-kicker">COMO FUNCIONA</div><h2>Do arquivo à conferência</h2>
          <ol className="step-list">
            <li><span className="step-number">1</span><div><strong>Importação privada</strong><p>O documento é guardado no Supabase Storage privado da empresa.</p></div></li>
            <li><span className="step-number">2</span><div><strong>Leitura e organização</strong><p>XML é estruturado localmente; PDF e imagem passam por uma única análise LlamaParse, sem reenvio automático.</p></div></li>
            <li><span className="step-number">3</span><div><strong>Revisão antes de salvar</strong><p>Confirme os campos e vínculos. Nenhuma obrigação é criada antes da confirmação.</p></div></li>
          </ol>
          <div className="import-note"><ShieldCheck size={17} /><span>PDFs e imagens são processados pelo serviço externo LlamaParse. Se uma NFS-e vier sem valor total, o navegador tenta uma leitura local complementar e marca a sugestão para conferência. Faça o envio somente para documentos autorizados; a chave da API permanece no servidor.</span></div>
        </aside>
      </div>
      <section className="panel selected-files">
        <div className="panel-header"><div><h2>Arquivos selecionados</h2><p>{files.length} arquivo{files.length === 1 ? '' : 's'} nesta sessão</p></div>{files.length > 0 && <button className="text-button muted" onClick={() => setFiles([])} disabled={processing}>Limpar lista</button>}</div>
        {files.length === 0 ? <div className="empty-upload"><FileText size={22} /><span>Os arquivos selecionados aparecerão aqui antes da leitura.</span></div> : <div className="selected-file-list">{files.map((entry, index) => {
          const elapsed = formatElapsed(entry.processingStartedAt, clockNow)
          const label = entry.status === 'read' ? (demoMode ? 'XML lido localmente · revisar' : 'Leitura pronta · revisar')
            : entry.status === 'uploading' ? `Enviando · ${elapsed}`
              : entry.status === 'reading' ? `Lendo documento · ${elapsed}`
                : entry.status === 'saving' ? `Preparando revisão · ${elapsed}`
                  : entry.status === 'pdf_text' ? 'Texto pesquisável · campos pendentes'
                    : entry.status === 'pdf_mixed' ? 'Texto e scans · OCR pendente'
                      : entry.status === 'pdf_scan' ? 'Sem texto pesquisável · OCR pendente'
                        : entry.status === 'ocr_pending' ? (demoMode ? 'Imagem · OCR pendente' : 'Enviado · leitura em andamento')
                          : entry.status === 'manual_review' ? 'Leitura incompleta · conferir campos'
                            : entry.status === 'duplicate' ? 'Já importado neste espaço'
                              : entry.status === 'error' ? 'Falha na leitura · verificar'
                              : 'Selecionado · aguardando envio'
          const isActive = entry.status === 'uploading' || entry.status === 'reading' || entry.status === 'saving'
          const tone = entry.status === 'read' ? 'paid' : entry.status === 'error' ? 'overdue' : isActive || entry.status === 'manual_review' ? 'soon' : 'neutral'
          const pdfDetail = entry.pdfSummary ? ` · ${entry.pdfSummary.pageCount} pág. · ${entry.pdfSummary.pagesWithText} com texto · ${entry.pdfSummary.pagesWithoutText} sem texto` : ''
          const fileOrder = orderForFile(entry)
          return <div className="selected-file" key={`${entry.file.name}-${index}`}><span className="file-icon"><FileText size={17} /></span><div><strong>{entry.file.name}</strong><span>{(entry.file.size / 1024 / 1024).toFixed(2)} MB · {entry.file.type || 'tipo não informado'}{pdfDetail}</span></div>{!demoMode && liveContext && <label className="selected-file-order">Vínculo com pedido<select value={entry.purchaseOrderId ?? ''} onChange={(event) => setFiles((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, purchaseOrderId: event.target.value || undefined } : item))} disabled={processing || availableOrders.length === 0}><option value="">Tentar localizar após a leitura</option>{availableOrders.map((order) => <option key={order.id} value={order.id}>{order.billing_type === 'direct' ? 'Direto' : 'Fibra'} · {order.order_number} · {order.supplier_name}</option>)}</select><small>{fileOrder ? `${fileOrder.billing_type === 'direct' ? 'Faturamento Direto' : 'Faturamento Fibra'} · ${fileOrder.work_units?.name ?? 'Obra'}` : 'Vínculo automático se o número for identificado e único'}</small></label>}<span className={`status-pill ${tone}`}>{label}</span><button className="icon-button" aria-label={`Remover ${entry.file.name}`} onClick={() => setFiles((current) => current.filter((_, i) => i !== index))} disabled={processing}><X size={16} /></button></div>
        })}</div>}
        {processing && !demoMode && <div className="import-progress" role="status" aria-live="polite">
          <strong>{processedCount} de {files.length} arquivos processados · {activeCount} em andamento</strong>
          <span>{waitingCount > 0 ? `${waitingCount} na fila. ` : ''}Até dois PDFs/imagens são processados ao mesmo tempo; o restante aguarda a vez. O tempo e a etapa de cada arquivo aparecem na lista.</span>
        </div>}
        {files.length > 0 && <div className="selected-files-footer"><span><ShieldCheck size={16} />{demoMode ? 'Na prévia, vários XML podem ser analisados de uma vez.' : 'Escolher o pedido antes do envio é opcional. Sem escolha, o vínculo é buscado pela referência lida; casos ambíguos ficam para conferência.'} Confirme as obrigações e baixe um único Excel.</span><button className="button button-primary" onClick={processFiles} disabled={processing || (!demoMode && pendingImportCount === 0)}>{processing ? 'Processando arquivos…' : demoMode ? 'Analisar localmente' : pendingImportCount === 0 ? 'Nenhum arquivo novo' : `Enviar ${pendingImportCount} arquivo${pendingImportCount === 1 ? '' : 's'} para leitura`} <ArrowRight size={16} /></button></div>}
      </section>
    </>
  )
}

function sourcePageRoleLabel(role: string): string {
  if (role === 'financial_title') return 'Título financeiro'
  if (role === 'payment_slip') return 'Boleto'
  if (role === 'continuation') return 'Continuação'
  if (role === 'support') return 'Documento de apoio'
  return 'Classificação pendente'
}

function sourceEvidenceLabel(kind: string | null): string {
  const labels: Record<string, string> = {
    document_number: 'número documental',
    order_reference: 'referência de pedido',
    service_period: 'período de serviço',
    our_number: 'nosso número',
    payment_line: 'linha digitável/código',
  }
  return labels[kind ?? ''] ?? 'sem evidência de vínculo'
}

function ReviewPage({ items, confirmedCount, onConfirm, onExclude, canWrite, onOpenReports, onRefresh, demoMode }: {
  items: ReviewDraft[]
  confirmedCount: number
  onConfirm: (draft: ReviewDraft, fields: ReviewedFieldValues) => boolean | Promise<boolean>
  onExclude: (draft: ReviewDraft) => boolean | Promise<boolean>
  canWrite: boolean
  onOpenReports: () => void
  onRefresh: () => void | Promise<unknown>
  demoMode: boolean
}) {
  const [selected, setSelected] = useState(items[0]?.id ?? '')
  const [edits, setEdits] = useState<Record<string, ReviewedFieldValues>>({})
  const [saving, setSaving] = useState(false)
  const [excludeTarget, setExcludeTarget] = useState<ReviewDraft | null>(null)
  const [confirmationFeedback, setConfirmationFeedback] = useState<'success' | 'error' | null>(null)
  const activeItem = items.find((item) => item.id === selected) ?? items[0]
  const activeFields = activeItem ? edits[activeItem.id] ?? editableFieldsFor(activeItem) : null
  const updateField = (name: Exclude<keyof ReviewedFieldValues, 'installments'>, value: string) => {
    if (!activeItem || !activeFields) return
    setConfirmationFeedback(null)
    setEdits((current) => ({ ...current, [activeItem.id]: { ...activeFields, [name]: value } }))
  }
  const updateInstallment = (index: number, name: 'dueDate' | 'amount', value: string) => {
    if (!activeItem || !activeFields) return
    setConfirmationFeedback(null)
    const installments = activeFields.installments.map((item, itemIndex) => itemIndex === index ? { ...item, [name]: value } : item)
    setEdits((current) => ({ ...current, [activeItem.id]: { ...activeFields, installments } }))
  }
  const addInstallment = () => {
    if (!activeItem || !activeFields) return
    setConfirmationFeedback(null)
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
    setConfirmationFeedback(null)
    setEdits((current) => ({
      ...current,
      [activeItem.id]: {
        ...activeFields,
        installments: activeFields.installments.filter((_, itemIndex) => itemIndex !== index),
      },
    }))
  }
  const canConfirm = Boolean(activeFields && isReviewConfirmable(activeFields))
  const activeInstallmentCount = activeFields?.installments.length ?? 0
  const confirmationBlockers = activeFields ? [
    ...(!activeFields.supplier.trim() ? ['fornecedor'] : []),
    ...(activeInstallmentCount === 0 ? ['ao menos um vencimento'] : []),
    ...activeFields.installments.flatMap((installment, index) => {
      const isSingleCharge = activeInstallmentCount === 1
      const isFiscalInvoice = /^(NF-e|NFS-e|DANFE)/i.test(activeItem?.kindLabel ?? '')
      const label = index + 1
      const date = installment.dueDate
      const parsedDate = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : null
      const dateIsValid = Boolean(parsedDate && !Number.isNaN(parsedDate.valueOf()) && parsedDate.toISOString().slice(0, 10) === date)
      return [
        ...(!dateIsValid ? [isSingleCharge ? 'vencimento' : `vencimento ${label}`] : []),
        ...(parseEditableAmount(installment.amount) === null
          ? [isSingleCharge ? isFiscalInvoice ? 'valor total da NF' : 'valor total do documento' : `valor do vencimento ${label}`]
          : []),
      ]
    }),
  ] : []
  const parsedTotal = activeFields?.installments.reduce((sum, item) => sum + (parseEditableAmount(item.amount) ?? 0), 0) ?? 0
  const sourceInstallmentTotalDiffers = Boolean(
    activeItem?.installments.length
    && activeItem.amountCents !== null
    && activeFields?.installments.every((item) => parseEditableAmount(item.amount) !== null)
    && parsedTotal !== activeItem.amountCents,
  )
  const sourceBadge = activeItem
    ? activeItem.source === 'xml' ? 'XML'
      : activeItem.source === 'ocr' && activeItem.confidence !== null ? `${Math.round(activeItem.confidence * 100)}%`
        : activeItem.source === 'ocr' ? 'OCR'
          : activeItem.source === 'manual' ? 'Manual' : 'Demo'
    : ''
  const sourceDescription = activeItem
    ? activeItem.source === 'xml' ? 'XML estruturado · confira os campos'
      : activeItem.source === 'ocr' ? 'LlamaParse · confira os campos'
        : activeItem.source === 'manual' ? 'Revisão manual'
          : 'Dados demonstrativos'
    : ''
  return (
    <>
      <div className="page-heading"><div><div className="eyebrow">CONFERÊNCIA HUMANA</div><h1>Revisar leitura</h1><p>Confira cada documento. Após confirmar, o próximo da fila abre automaticamente.</p></div><span className="tag tag-review"><ClipboardCheck size={14} />{items.length} aguardando</span></div>
      {excludeTarget && <div className="review-exclude-backdrop" role="presentation" onMouseDown={(event) => {
        if (event.target === event.currentTarget && !saving) setExcludeTarget(null)
      }}><section className="review-exclude-dialog" role="alertdialog" aria-modal="true" aria-labelledby="review-exclude-title" aria-describedby="review-exclude-description">
        <div className="review-exclude-icon"><Trash2 size={19} /></div>
        <h2 id="review-exclude-title">Não contabilizar este item?</h2>
        <p id="review-exclude-description"><strong>{excludeTarget.fileName}</strong>{excludeTarget.sourcePages?.length ? ` · ${excludeTarget.sourcePages.map((page) => `p. ${page.pageNumber}`).join(', ')}` : ''} sairá da fila e não criará obrigação. O arquivo original continuará guardado para consulta e auditoria.</p>
        <div className="review-exclude-actions"><button className="button button-secondary" type="button" disabled={saving} onClick={() => setExcludeTarget(null)}>Voltar</button><button className="button button-danger" type="button" disabled={saving || !canWrite} onClick={async () => {
          setSaving(true)
          try {
            const excluded = await onExclude(excludeTarget)
            if (excluded) {
              if (selected === excludeTarget.id) {
                const next = items.find((item) => item.id !== excludeTarget.id)
                setSelected(next?.id ?? '')
              }
              setExcludeTarget(null)
            }
          } finally {
            setSaving(false)
          }
        }}><Trash2 size={15} />{saving ? 'Retirando…' : 'Retirar da fila'}</button></div>
      </section></div>}
      {confirmationFeedback && <div className={`review-result-banner ${confirmationFeedback}`} role={confirmationFeedback === 'error' ? 'alert' : 'status'}>
        <div>
          <strong>{confirmationFeedback === 'success' ? 'Obrigação confirmada' : 'Confirmação não verificada'}</strong>
          <span>{confirmationFeedback === 'success'
            ? items.length > 0
              ? `Obrigação salva. O próximo documento já está aberto; restam ${items.length} para conferir. As confirmadas podem ser baixadas juntas em um único Excel.`
              : `Fila concluída. ${confirmedCount} obrigações confirmadas estão disponíveis para exportação em uma única planilha.`
            : 'Atualize a fila antes de tentar novamente. Se o servidor já concluiu, o item sairá da revisão sem criar uma segunda obrigação.'}</span>
        </div>
        <div className="review-result-actions">
          {confirmationFeedback === 'success' ? <>
            {items.length > 0 && <button className="button button-secondary button-small" type="button" onClick={() => setConfirmationFeedback(null)}>Continuar revisão</button>}
            <button className="button button-primary button-small" type="button" onClick={onOpenReports}>{items.length > 0 ? 'Excel das confirmadas' : 'Baixar Excel do lote'}</button>
          </> : <button className="button button-secondary button-small" type="button" onClick={async () => {
            await onRefresh()
            setConfirmationFeedback(null)
          }}>Atualizar fila</button>}
        </div>
      </div>}
      {items.length === 0 || !activeItem
        ? <div className="panel empty-review"><CheckCircle2 size={28} /><h2>Fila sem pendências</h2><p>Não há documentos aguardando revisão. Itens retirados da contabilização continuam no arquivo para consulta e auditoria.</p></div>
        : <div className="review-workspace">
          <div className="panel review-queue">
            <div className="panel-header"><div><h2>Fila de revisão</h2><p>Confirme um por vez; o seguinte abre automaticamente</p></div><span className="small-count">{items.length}</span></div>
            {items.map((item) => <div key={item.id} className="queue-item-row"><button type="button" className={`queue-item ${selected === item.id ? 'selected' : ''}`} onClick={() => {
              setSelected(item.id)
              setConfirmationFeedback(null)
            }}><span className="file-icon"><FileText size={17} /></span><span className="queue-copy"><strong>{item.fileName}</strong><small>{item.kindLabel}{item.sourcePages?.length ? ` · p. ${item.sourcePages.map((page) => page.pageNumber).join(', ')}` : ''}</small></span><ChevronDown size={15} /></button><button type="button" className="icon-button queue-item-exclude" title={`Não contabilizar ${item.fileName}`} aria-label={`Retirar item da contabilização${item.sourcePages?.length ? ` · páginas ${item.sourcePages.map((page) => page.pageNumber).join(', ')}` : ''}`} disabled={!canWrite || saving} onClick={() => setExcludeTarget(item)}><Trash2 size={15} /></button></div>)}
          </div>
          <div className="panel review-detail">
            <div className="review-detail-header">
              <div><div className="panel-kicker">{activeItem.kindLabel.toUpperCase()} · {activeItem.documentNumber ?? 'NÚMERO NÃO IDENTIFICADO'}</div><h2>Confira os campos identificados</h2><p>O leitor preenche o valor quando encontra evidência; confira antes de confirmar.</p></div>
              <span className={`confidence confidence-${activeItem.source}`}><span className="confidence-badge">{sourceBadge}</span><small>{sourceDescription}</small></span>
            </div>
            <button className="button button-danger-outline review-exclude-inline" type="button" disabled={!canWrite || saving} onClick={() => setExcludeTarget(activeItem)}><Trash2 size={15} />Não contabilizar este item</button>
            {activeItem.sourcePages && activeItem.sourcePages.length > 0 && <div className="review-source-pages" aria-label="Páginas usadas na leitura">
              <strong>Páginas consideradas na leitura</strong>
              <div>{activeItem.sourcePages.map((page) => <span className={page.role === 'support' ? 'source-page support' : 'source-page'} key={page.pageNumber}>
                <b>p. {page.pageNumber}</b> {sourcePageRoleLabel(page.role)}
                {page.role === 'support' ? ' · não gera cobrança' : page.evidenceUnique
                  ? ` · indício por ${sourceEvidenceLabel(page.evidenceKind)}`
                  : page.role === 'payment_slip' ? ' · vínculo não confirmado; conferir' : ''}
              </span>)}</div>
            </div>}
            <ReviewDocumentPreview
              sourceUrl={activeItem.sourceUrl}
              fileName={activeItem.fileName}
              pageNumbers={activeItem.sourcePages?.map((page) => page.pageNumber) ?? []}
            />
            <div className="review-fields">
              {activeFields && <>
                <ReviewField label="Fornecedor" value={activeFields.supplier} type="text" onChange={(value) => updateField('supplier', value)} state={activeFields.supplier ? 'Conferir' : 'Necessário'} missing={!activeFields.supplier} />
                <ReviewField label="Número do pedido" value={activeFields.orderNumber} type="text" onChange={(value) => updateField('orderNumber', value)} state={activeFields.orderNumber ? 'Conferir' : 'Opcional · pode ficar em branco'} optional />
                <ReviewField label="Número do documento" value={activeFields.documentNumber} type="text" onChange={(value) => updateField('documentNumber', value)} state={activeFields.documentNumber ? 'Conferir' : 'Opcional · não identificado'} optional />
                <ReviewField label="Data de emissão" value={activeFields.issueDate} type="date" onChange={(value) => updateField('issueDate', value)} state={activeFields.issueDate ? 'Conferir' : 'Opcional · não identificada'} optional />
              </>}
            </div>
            {activeFields && <section className="review-installments" aria-labelledby="review-installments-title">
              <div className="review-installments-heading">
                <div><h3 id="review-installments-title">Vencimentos</h3><p>{activeInstallmentCount === 1 ? 'Confira o vencimento e o valor total do documento.' : 'Confira o valor e o vencimento de cada cobrança.'}</p></div>
                <button className="button button-secondary button-small" type="button" onClick={addInstallment}><Plus size={14} />Adicionar vencimento</button>
              </div>
              <div className="review-installment-list">
                {activeFields.installments.map((installment, index) => {
                  const isSingleCharge = activeInstallmentCount === 1
                  const rowLabel = isSingleCharge ? 'Cobrança única' : `Vencimento ${index + 1}`
                  const dueDateLabel = isSingleCharge ? 'Vencimento' : `Data do vencimento ${index + 1}`
                  const isFiscalInvoice = /^(NF-e|NFS-e|DANFE)/i.test(activeItem.kindLabel)
                  const amountLabel = isSingleCharge
                    ? isFiscalInvoice ? 'Valor total da NF' : 'Valor total do documento'
                    : `Valor do vencimento ${index + 1}`
                  const amountValid = parseEditableAmount(installment.amount) !== null
                  return <fieldset className="review-installment" key={`${activeItem.id}-installment-${index}`}>
                    <legend>{isSingleCharge ? rowLabel : `${rowLabel} de ${activeFields.installments.length}`}</legend>
                    <ReviewField label={dueDateLabel} value={installment.dueDate} type="date" onChange={(value) => updateInstallment(index, 'dueDate', value)} state={installment.dueDate ? 'Conferir' : 'Necessário'} missing={!installment.dueDate} />
                    <ReviewField label={amountLabel} value={installment.amount} type="text" inputMode="decimal" placeholder="0,00" onChange={(value) => updateInstallment(index, 'amount', value)} state={amountValid ? 'Conferir' : 'Necessário'} missing={!amountValid} />
                    <button className="icon-button installment-remove" type="button" onClick={() => removeInstallment(index)} disabled={activeFields.installments.length < 2} aria-label={`Remover ${rowLabel.toLocaleLowerCase('pt-BR')}`}><Trash2 size={15} /></button>
                  </fieldset>
                })}
              </div>
              <div className="review-installments-total"><span>{activeInstallmentCount === 1 ? 'Valor total do documento' : `Soma dos vencimentos · ${activeFields.installments.length}`}</span><strong>{formatMoney(parsedTotal)}</strong></div>
              {sourceInstallmentTotalDiffers && <div className="review-warning installment-total-warning"><AlertCircle size={16} /><span>A soma dos vencimentos difere do total identificado no XML. Confira o documento antes de confirmar.</span></div>}
            </section>}
            {canConfirm
              ? <div className="review-guidance"><CheckCircle2 size={16} /><span>Pedido, número do documento e data de emissão são opcionais. Para confirmar, confira o fornecedor, o vencimento e {activeInstallmentCount === 1 ? 'o valor total do documento' : 'o valor de cada vencimento'}.</span></div>
              : <div className="review-warning" role="alert"><AlertCircle size={17} /><span><strong>Para confirmar, complete:</strong> {confirmationBlockers.join(', ')}. Pedido, número do documento e data de emissão podem ficar em branco.</span></div>}
            <div className="review-actions review-actions-wrap"><button className="button button-primary" disabled={!canConfirm || saving || !canWrite} onClick={async () => {
              if (!activeFields) return
              setConfirmationFeedback(null)
              setSaving(true)
              try {
                const confirmed = await onConfirm(activeItem, activeFields)
                if (confirmed) {
                  const nextItem = items.find((item) => item.id !== activeItem.id)
                  setSelected(nextItem?.id ?? '')
                }
                setConfirmationFeedback(confirmed ? 'success' : 'error')
              } catch {
                setConfirmationFeedback('error')
              } finally {
                setSaving(false)
              }
            }}><Check size={16} />{saving ? 'Salvando…' : demoMode ? 'Confirmar e incluir na prévia' : 'Confirmar obrigação'}</button></div>
          </div>
        </div>}
    </>
  )
}

function ReviewField({ label, value, type, state, onChange, missing = false, optional = false, inputMode, placeholder }: {
  label: string
  value: string
  type: 'text' | 'date'
  state: string
  onChange: (value: string) => void
  missing?: boolean
  optional?: boolean
  inputMode?: 'text' | 'decimal'
  placeholder?: string
}) {
  const optionalEmpty = optional && !value.trim()
  return <label className={`review-field ${missing ? 'field-missing' : ''} ${optionalEmpty ? 'field-optional' : ''}`}><span>{label}</span><input aria-label={label} type={type} value={value} inputMode={inputMode} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} /><small>{missing ? <AlertCircle size={13} /> : optionalEmpty ? <span className="field-neutral-icon" aria-hidden="true">i</span> : <CheckCircle2 size={13} />}{state}</small></label>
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
        <div className="table-wrap"><table className="data-table obligations-table"><thead><tr><th>Fornecedor / documento</th><th>Pedido</th><th>Vencimento</th><th>Valor</th><th>Situação</th><th>Ação</th></tr></thead>
          <tbody>{rows.length === 0 ? <tr><td className="empty-cell" colSpan={6}>Nenhuma obrigação neste filtro.</td></tr> : rows.map(({ obligation, installment }) => {
            const status = statusFor(installment, dueSoonDays)
            return <tr key={`${obligation.id}-${installment.id}`}><td><div className="supplier-cell"><span className="supplier-avatar">{obligation.supplier.charAt(0)}</span><div><strong>{obligation.supplier}</strong><span>{obligation.documentNumber ?? 'Sem número documental'}</span></div></div></td><td>{obligation.orderNumber ?? '—'}</td><td>{formatDate(installment.dueDate)}</td><td className="money-cell">{formatMoney(installment.amountCents)}</td><td><span className={`status-pill ${status.tone}`}><i />{status.label}</span></td><td>{installment.status === 'open' ? <button className="text-button" onClick={() => onMarkPaid(obligation.id, installment.id)}>Marcar paga</button> : <span className="paid-check"><CheckCircle2 size={15} />Concluída</span>}</td></tr>
          })}</tbody></table></div>
        <div className="table-footer"><span>Exibindo {rows.length} parcelas demonstrativas</span><span>Atualizado agora · prévia</span></div>
      </div>
    </>
  )
}

function formatExcelPreviewDate(value: string): string {
  if (!value) return '—'
  return formatDate(value)
}

function ReportsPage({ obligations, dueSoonDays, onToast }: { obligations: ObligationRecord[]; dueSoonDays: number; onToast: (message: string) => void }) {
  const [from, setFrom] = useState('')
  const [through, setThrough] = useState('')
  const [dateField, setDateField] = useState<'dueDate' | 'issueDate'>('dueDate')
  const [billingType, setBillingType] = useState<'all' | 'fibra' | 'direct'>('all')
  const [working, setWorking] = useState(false)
  const rangeIsValid = !from || !through || from <= through
  const exportRows = buildExportRows(obligations, { from: from || null, through: through || null, dateField, billingType })
  const previewRows = exportRows.slice(0, 5)
  const handleExport = async () => {
    if (!rangeIsValid || exportRows.length === 0) return
    try {
      setWorking(true)
      await downloadExcel(exportRows, { today, dueSoonDays })
      onToast(`${exportRows.length} linhas exportadas em uma planilha Excel.`)
    } catch {
      onToast('Não foi possível gerar o Excel nesta prévia.')
    } finally {
      setWorking(false)
    }
  }
  return (
    <>
      <div className="page-heading"><div><div className="eyebrow">DADOS PARA ANÁLISE</div><h1>Relatórios e Excel</h1><p>Exporte várias obrigações confirmadas em um único arquivo. Sem datas, entram todas.</p></div></div>
      <div className="reports-layout"><section className="panel report-filters"><div className="panel-kicker">CONFIGURAR EXPORTAÇÃO</div><h2>Escolha o período e faturamento</h2><p>Filtre por vencimento ou emissão e escolha se quer exportar Fibra, Direto ou ambos no mesmo arquivo.</p>
        <div className="field-row"><label className="form-field"><span>Data inicial</span><input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label><label className="form-field"><span>Data final</span><input type="date" value={through} onChange={(event) => setThrough(event.target.value)} /></label></div>
        {!rangeIsValid && <div className="review-warning export-range-warning" role="alert"><AlertCircle size={16} /><span>A data inicial precisa ser anterior ou igual à data final.</span></div>}
        <label className="form-field"><span>Filtrar por</span><select value={dateField} onChange={(event) => setDateField(event.target.value as 'dueDate' | 'issueDate')}><option value="dueDate">Data de vencimento</option><option value="issueDate">Data de emissão</option></select></label>
        <label className="form-field"><span>Modalidade de faturamento</span><select value={billingType} onChange={(event) => setBillingType(event.target.value as 'all' | 'fibra' | 'direct')}><option value="all">Fibra e Direto</option><option value="fibra">Somente Faturamento Fibra</option><option value="direct">Somente Faturamento Direto</option></select></label>
        <button className="button button-primary full-button" onClick={handleExport} disabled={working || !rangeIsValid || exportRows.length === 0}><Download size={17} />{working ? 'Gerando Excel…' : `Baixar Excel · ${exportRows.length} linhas`}</button>
        {exportRows.length === 0 && <p className="export-empty-hint">Não há obrigações confirmadas neste período. Confirme documentos na fila para criar o relatório.</p>}
      </section>
      <section className="panel report-preview"><div className="panel-header"><div><div className="panel-kicker">PRÉVIA DO ARQUIVO</div><h2>Faturamento Fibra e Direto</h2><p>{exportRows.length} linha{exportRows.length === 1 ? '' : 's'} · uma linha por vencimento · ordenada por data</p></div><span className="excel-mark">XLSX</span></div>
        <div className="export-columns">{['Fornecedor', 'Documento', 'Pedido', 'Modalidade', 'Emissão', 'Vencimento', 'Valor', 'Situação', 'Pagamento'].map((column, index) => <div className="export-column" key={column}><span>{String(index + 1).padStart(2, '0')}</span>{column}</div>)}</div>
        {previewRows.length > 0 ? <div className="excel-preview-scroll"><table className="excel-preview-table" aria-label="Prévia das linhas da exportação"><thead><tr><th>Fornecedor</th><th>Documento</th><th>Modalidade</th><th>Vencimento</th><th>Valor</th><th>Situação</th></tr></thead><tbody>{previewRows.map((row, index) => {
          const previewStatus = row.status === 'Paga' || row.status === 'Cancelada'
            ? row.status
            : row.dueDate && row.dueDate < today
              ? 'Vencida'
              : row.dueDate && row.dueDate <= relativeDate(dueSoonDays)
                ? 'Vence em breve'
                : 'Em aberto'
          const statusClass = previewStatus.toLocaleLowerCase('pt-BR').replace(/ /g, '-')
          return <tr key={row.documentNumber + '-' + row.dueDate + '-' + index}><td>{row.supplier}</td><td>{row.documentNumber || '—'}</td><td>{row.billingType}</td><td>{formatExcelPreviewDate(row.dueDate)}</td><td>{formatMoney(row.amountCents)}</td><td><span className={'export-preview-status ' + statusClass}>{previewStatus}</span></td></tr>
        })}</tbody></table>{exportRows.length > previewRows.length && <small className="excel-preview-more">+ {exportRows.length - previewRows.length} linhas no arquivo completo</small>}</div> : <div className="excel-preview-empty">As linhas das obrigações confirmadas aparecerão aqui antes do download.</div>}
        <div className="export-color-legend"><span><i className="legend-red" />Vencida</span><span><i className="legend-amber" />Vence em breve</span><span><i className="legend-green" />Paga</span></div>
        <div className="export-footnote"><ShieldCheck size={16} /><span>As cores também terão o texto da situação. Em cobrança única, o valor é o total do documento; em vários vencimentos, cada linha mostra o valor daquele vencimento.</span></div>
      </section></div>
    </>
  )
}

function SettingsPage({ dueSoonDays, onChange, organizationName, roleLabel }: {
  dueSoonDays: number
  onChange: (days: number) => void | Promise<void>
  organizationName: string
  roleLabel: string
}) {
  const administrator = roleLabel === 'Administradora'
  return (
    <>
      <div className="page-heading"><div><div className="eyebrow">PREFERÊNCIAS</div><h1>Administração</h1><p>Configure avisos e revise o ambiente da empresa.</p></div></div>
      <div className="settings-grid">
        <section className="panel settings-card"><div className="settings-icon"><CalendarDays size={19} /></div><h2>Avisos de vencimento</h2><p>Escolha com quantos dias de antecedência o painel destaca um vencimento.</p><label className="form-field"><span>Alertar quando faltarem</span><select value={dueSoonDays} disabled={!administrator} onChange={(event) => { void onChange(Number(event.target.value)) }}>{[3, 5, 7, 10, 15, 30].map((days) => <option key={days} value={days}>{days} dias</option>)}</select></label><div className="settings-helper"><CheckCircle2 size={15} />{administrator ? 'A preferência é salva para todos os usuários da empresa.' : 'Somente a administradora pode alterar esta preferência.'}</div></section>
        <section className="panel settings-card"><div className="settings-icon mint"><ShieldCheck size={19} /></div><h2>Empresa e acesso</h2><div className="admin-row"><span>Empresa</span><strong>{organizationName}</strong></div><div className="admin-row"><span>Perfil atual</span><strong>{roleLabel}</strong></div><div className="admin-row"><span>Armazenamento</span><strong>Privado no Supabase</strong></div><div className="settings-helper"><AlertCircle size={15} />PDF e imagem são enviados ao LlamaParse somente quando a leitura é iniciada.</div></section>
      </div>
    </>
  )
}

export default App


