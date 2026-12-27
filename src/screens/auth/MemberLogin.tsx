import { useEffect, useRef, useState } from 'react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { api, errorText } from '@/api'
import { AppHeader } from '@/components/AppHeader'
import { Button } from '@/components/ui/Button'
import { TextField } from '@/components/ui/Field'
import { Captcha, captchaOn } from '@/components/Captcha'
import { toast } from '@/store/ui'
import { useSession } from '@/lib/queries'
import { Checkbox } from '@/components/ui/Checkbox'
import { keepLogin, rememberLogin, savedLoginId } from '@/lib/loginPrefs'

// 아이디 로그인 (소셜 로그인은 로그인 첫 화면 /login 에 있다)
export default function MemberLogin() {
  const nav = useNavigate()
  const [busy, setBusy] = useState<'id' | null>(null)
  const [loginId, setLoginId] = useState(savedLoginId)
  const [saveId, setSaveId] = useState(() => savedLoginId() !== '')
  const [keep, setKeep] = useState(keepLogin)
  const [pw, setPw] = useState('')
  const [failed, setFailed] = useState(false) // 아래 문구: 다시 입력할 때까지
  const [captcha, setCaptcha] = useState<string | null>(null) // 이메일 로그인(Supabase 기본 경로)만 필요
  const [tries, setTries] = useState(0)
  const [flash, setFlash] = useState(0) // 붉은 밑줄·흔들림: 잠깐 (실패할 때마다 다시)
  const fields = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!flash) return
    // 입력칸을 다시 만들지 않고(key 로 바꾸면 초점·키보드·자동 완성이 흔들린다) 흔들림만 처음부터 다시
    const el = fields.current
    if (el) { el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake') } // 다시 그려야 애니메이션이 처음부터 돈다
    const t = setTimeout(() => setFlash(0), 1400)
    return () => clearTimeout(t)
  }, [flash])
  const canLogin = loginId.length > 0 && pw.length > 0
  const session = useSession()
  const login = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canLogin) return toast('아이디와 비밀번호를 입력해 주세요.')
    if (loginId.includes('@') && captchaOn && !captcha) return toast('로봇이 아닌지 확인을 마쳐 주세요.')
    setBusy('id')
    try {
      // shortcut: 아이디가 생기기 전에 가입한 계정을 위해 이메일 로그인도 받는다. 기존 계정이 모두 아이디를 만들면 지운다
      if (loginId.includes('@')) await api.signInEmail(loginId, pw, captcha ?? undefined)
      else await api.signInLoginId(loginId, pw)
      rememberLogin(loginId, saveId, keep)
      nav('/calendar', { replace: true })
    } catch (err) {
      setCaptcha(null); setTries((n) => n + 1)
      if (/invalid/i.test((err as Error)?.message ?? '')) { setFailed(true); setFlash(Date.now()) }
      else toast(errorText(err))
    } finally { setBusy(null) }
  }
  // 이미 로그인돼 있으면 이 화면에 머물지 않는다
  if (session.data && !busy) return <Navigate to="/calendar" replace />
  return (
    <div className="flex h-full flex-col">
      <AppHeader back />
      <div className="flex flex-1 flex-col px-6 pb-[max(24px,env(safe-area-inset-bottom))]">
        <h1 className="mt-4 t-large">아이디로 로그인</h1>
        {/* 아이디 로그인: 화면 가운데 */}
        <form onSubmit={login} className="my-auto py-8">
          <div ref={fields} className={flash ? 'shake' : ''}>
            <TextField label="아이디" autoComplete="username" autoCapitalize="none" spellCheck={false} value={loginId} invalid={!!flash}
              onChange={(e) => { setLoginId(e.target.value.trim()); setFailed(false) }} />
            <TextField className="mt-5" label="비밀번호" type="password" autoComplete="current-password" value={pw} invalid={!!flash}
              onChange={(e) => { setPw(e.target.value); setFailed(false) }} />
          </div>
          <div className="mt-3 flex">
            <Checkbox checked={saveId} onChange={setSaveId}>아이디 저장</Checkbox>
            <Checkbox checked={keep} onChange={setKeep}>로그인 상태 유지</Checkbox>
          </div>
          {loginId.includes('@') && <Captcha key={tries} onToken={setCaptcha} />}
          {failed && <p role="alert" className="mt-2 t-sub text-danger">아이디 또는 비밀번호가 올바르지 않습니다</p>}
          {/* 기본 동작은 항상 큰 버튼 하나. 비어 있으면 누를 때 무엇이 빠졌는지 알려 준다 */}
          <Button type="submit" block className="mt-5" disabled={!!busy}>{busy === 'id' ? '로그인 중…' : '로그인'}</Button>
          <div className="mt-4 flex items-center justify-center t-sub">
            <Link to="/login/email" className="flex h-11 items-center px-3 text-graphite">이메일로 가입</Link>
            <span aria-hidden className="h-3 w-px bg-hairline" />
            <Link to="/login/find" className="flex h-11 items-center px-3 text-graphite">아이디/비밀번호 찾기</Link>
          </div>
        </form>
      </div>
    </div>
  )
}
