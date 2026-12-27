import { useEffect, useRef } from 'react'
import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { api } from '@/api'
import { keys, useMe, useSession } from '@/lib/queries'
import { useUI } from '@/store/ui'
import { Loading } from '@/components/ui/Loading'
import { ServerError } from '@/screens/ErrorScreen'

// 프로필(닉네임)이 남에게 보이는 화면만 프로필 설정을 먼저 요구한다. MY·멤버십·공연은 프로필 없이 열린다
const NEEDS_PROFILE = ['/community', '/chats', '/profile/']

// 로그인·동의가 끝나야 들어갈 수 있는 화면 묶음
export function Gate({ children }: { children?: React.ReactNode }) {
  const session = useSession()
  const me = useMe()
  const qc = useQueryClient()
  const { pathname, search } = useLocation()
  const pending = useUI((s) => s.pendingConsents)
  const setPending = useUI((s) => s.setPendingConsents)
  const saving = useRef(false)

  // 이메일 가입 때 받은 동의를 계정이 생긴 직후 한 번 저장
  useEffect(() => {
    if (!me.data || me.data.consentsOk || !pending || saving.current) return
    saving.current = true
    // 새 동의 값이 반영된 me 를 받은 뒤에 pending 을 비운다 (먼저 비우면 동의 화면으로 잘못 튕김)
    api.saveConsents(pending)
      .then(() => api.updateMe({ communityAgreed: true })) // 운영정책 항목에 커뮤니티 규약이 들어 있다
      .then(() => qc.invalidateQueries({ queryKey: keys.me }))
      .then(() => setPending(null))
      .finally(() => { saving.current = false })
  }, [me.data, pending, setPending, qc])

  if (session.isLoading) return <Loading />
  if (!session.data) return <Navigate to="/login" replace />
  if (me.isLoading || (me.data && !me.data.consentsOk && pending)) return <Loading />
  // 로그인이 풀렸으면 로그인 화면, 그 밖(서버·네트워크 오류)은 오류 화면에서 다시 시도
  if (me.isError) return me.error.message === 'not_authenticated' ? <Navigate to="/login" replace />
    : <ServerError onRetry={() => me.refetch()} onLeave={() => api.signOut().finally(() => location.assign('/login'))} />
  if (me.data && !me.data.consentsOk && pathname !== '/consent') return <Navigate to="/consent" replace />
  // 이메일로 가입한 사람은 아이디를 만들어야 다음으로 (docs/로그인_계정_암호화_설계.md 5장)
  if (me.data?.consentsOk && me.data.needsLoginId && pathname !== '/login-id') return <Navigate to="/login-id" replace />
  // 프로필(닉네임·아티스트)은 커뮤니티·채팅에 처음 들어갈 때 정한다. 마치면 가려던 화면(from, 검색어 포함)으로 돌아간다
  // 커뮤니티 규약에 아직 동의하지 않은 계정은 Community 가 규약 화면을 먼저 보여 준다 (규약 → 프로필 순서)
  if (me.data?.consentsOk && !me.data.needsLoginId && !me.data.profileSetupDone
      && !pathname.startsWith('/community/setup') && !pathname.startsWith('/community/rules')
      && !(pathname === '/community' && !me.data.communityAgreedAt)
      && (me.data.isGuest ? pathname.startsWith('/community') : NEEDS_PROFILE.some((p) => pathname.startsWith(p)))) {
    return <Navigate to="/community/setup" replace state={{ from: pathname + search }} />
  }
  return children ?? <Outlet />
}
