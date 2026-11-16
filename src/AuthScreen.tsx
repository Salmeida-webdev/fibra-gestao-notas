import { useState, type FormEvent } from 'react'
import { ArrowRight, Eye, EyeOff, KeyRound, LockKeyhole } from 'lucide-react'
import { supabase } from './lib/supabase'
import './App.css'
import './AuthScreen.css'

export default function AuthScreen() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [resetMode, setResetMode] = useState(false)

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!supabase) return
    setBusy(true)
    setMessage('')
    try {
      if (resetMode) {
        const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
          redirectTo: window.location.origin,
        })
        if (error) throw error
        setMessage('Se houver uma conta com esse e-mail, enviaremos as instruções de recuperação.')
      } else {
        const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
        if (error) throw error
      }
    } catch {
      setMessage(resetMode
        ? 'Não foi possível solicitar a recuperação agora. Confira o e-mail e tente novamente.'
        : 'E-mail ou senha não conferem. Se sua conta ainda não foi liberada, fale com a administradora.')
    } finally {
      setBusy(false)
    }
  }

  if (!supabase) {
    return <main className="auth-shell"><section className="auth-card"><div className="auth-brand"><div className="brand-mark"><span>F</span><i /></div><div><strong>FIBRA</strong><small>GESTÃO DE NOTAS</small></div></div><h1>Configuração pendente</h1><p>Este ambiente ainda não recebeu as variáveis públicas do Supabase. O painel permanece protegido até a integração ser concluída.</p></section></main>
  }

  return (
    <main className="auth-shell">
      <section className="auth-card">
        <div className="auth-brand"><div className="brand-mark"><span>F</span><i /></div><div><strong>FIBRA</strong><small>GESTÃO DE NOTAS</small></div></div>
        <div className="auth-icon">{resetMode ? <KeyRound size={21} /> : <LockKeyhole size={21} />}</div>
        <div className="auth-heading"><div className="eyebrow">ÁREA FINANCEIRA SEGURA</div><h1>{resetMode ? 'Recuperar acesso' : 'Acesse seu painel'}</h1><p>{resetMode ? 'Enviaremos as instruções para o e-mail cadastrado.' : 'Entre com o acesso disponibilizado pela administradora.'}</p></div>
        <form className="auth-form" onSubmit={submit}>
          <label><span>E-mail</span><input type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
          {!resetMode && <label><span>Senha</span><span className="auth-password"><input type={showPassword ? 'text' : 'password'} autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} /><button type="button" className="auth-eye" aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'} onClick={() => setShowPassword((value) => !value)}>{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</button></span></label>}
          {message && <div className="auth-message" role="status">{message}</div>}
          <button className="button button-primary auth-submit" type="submit" disabled={busy}>{busy ? 'Aguarde…' : resetMode ? 'Enviar instruções' : 'Entrar'} {!busy && <ArrowRight size={16} />}</button>
        </form>
        <button className="auth-text-button" type="button" onClick={() => { setResetMode((value) => !value); setMessage('') }}>{resetMode ? 'Voltar para o login' : 'Esqueci minha senha'}</button>
        <div className="auth-footer">Acesso restrito à equipe autorizada. Não há cadastro público.</div>
      </section>
    </main>
  )
}

export function PasswordSetupScreen({ onComplete }: { onComplete: () => void }) {
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!supabase) return
    if (password.length < 10) {
      setMessage('Use uma senha com pelo menos 10 caracteres.')
      return
    }
    if (password !== confirmPassword) {
      setMessage('As senhas não conferem.')
      return
    }
    setBusy(true)
    setMessage('')
    try {
      const { error } = await supabase.auth.updateUser({ password })
      if (error) throw error
      window.history.replaceState({}, document.title, window.location.pathname)
      onComplete()
    } catch {
      setMessage('Não foi possível atualizar a senha. Abra novamente o link recebido por e-mail.')
    } finally {
      setBusy(false)
    }
  }
  return <main className="auth-shell"><section className="auth-card"><div className="auth-brand"><div className="brand-mark"><span>F</span><i /></div><div><strong>FIBRA</strong><small>GESTÃO DE NOTAS</small></div></div><div className="auth-icon"><KeyRound size={21} /></div><div className="auth-heading"><div className="eyebrow">PRIMEIRO ACESSO</div><h1>Crie sua senha</h1><p>Defina uma senha para acessar o painel da empresa.</p></div><form className="auth-form" onSubmit={submit}><label><span>Nova senha</span><input type="password" autoComplete="new-password" minLength={10} required value={password} onChange={(event) => setPassword(event.target.value)} /></label><label><span>Confirme a senha</span><input type="password" autoComplete="new-password" minLength={10} required value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} /></label>{message && <div className="auth-message" role="status">{message}</div>}<button className="button button-primary auth-submit" type="submit" disabled={busy}>{busy ? 'Salvando…' : 'Salvar senha'} <ArrowRight size={16} /></button></form><div className="auth-footer">Use uma senha exclusiva para esta conta.</div></section></main>
}
