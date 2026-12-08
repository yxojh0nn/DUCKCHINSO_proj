// 로그인 저장 (아이디 로그인 화면): 아이디 저장 + 로그인 상태 유지(자동 로그인)
// 비밀번호는 앱이 저장하지 않는다. 자동 로그인은 이미 기기 보안 저장소(Keychain·Keystore)에 있는 세션 갱신 토큰으로 되고,
// 비밀번호 저장·채우기는 OS 암호 관리자(입력칸 autoComplete)에 맡긴다 → 기기·백업에서 비밀번호 원문이 나올 일이 없다
import { api } from '@/api'
import { supabase } from './supabase'
import { answerTabs, askTabs } from './tabAlive'

const ID = 'saved_login_id' // 저장한 아이디 (이 기기)
const KEEP = 'keep_login'   // '0' = 로그인 상태 유지 안 함 (앱·브라우저를 다시 열면 로그아웃)
const ALIVE = 'login_alive' // 이번 실행 중에 로그인했다는 표시 (sessionStorage: 탭마다 따로, 닫으면 사라진다)

const get = (s: Storage | undefined, k: string) => { try { return s?.getItem(k) ?? null } catch { return null } }
const set = (s: Storage | undefined, k: string, v: string | null) => {
  try { if (v === null) s?.removeItem(k); else s?.setItem(k, v) } catch { /* 저장이 막힌 브라우저: 기능만 꺼진다 */ }
}
const local = () => (typeof localStorage === 'undefined' ? undefined : localStorage)
const session = () => (typeof sessionStorage === 'undefined' ? undefined : sessionStorage)

export const savedLoginId = () => get(local(), ID) ?? ''
export const keepLogin = () => get(local(), KEEP) !== '0'

// 로그인 성공 직후
export function rememberLogin(loginId: string, saveId: boolean, keep: boolean) {
  set(local(), ID, saveId ? loginId : null)
  set(local(), KEEP, keep ? null : '0')
  set(session(), ALIVE, '1')
}

// 앱 시작 때 (화면을 그리기 전): 상태 유지를 끈 채 로그인했고 그 뒤 앱·브라우저를 새로 열었으면 이 기기에서만 로그아웃
// 새 탭은 새로 연 것이 아니다: 열려 있는 탭이 대답하면 로그인을 그대로 둔다
export async function dropSessionIfNotKept() {
  if (!keepLogin() && get(session(), ALIVE) !== '1') {
    if (await askTabs()) set(session(), ALIVE, '1') // 이 탭만 남아 새로고침해도 유지
    else {
      set(local(), KEEP, null)
      if (supabase) await supabase.auth.signOut({ scope: 'local' }).catch(() => {}) // 다른 기기의 로그인은 그대로
      else await api.signOut().catch(() => {})
    }
  }
  answerTabs()
}

// 로그아웃하면 '상태 유지 안 함'도 지운다 (다음에 소셜 로그인한 세션까지 끊지 않게). 저장한 아이디는 남긴다
export const watchSignOut = () => api.onAuthChange((uid) => { if (!uid) set(local(), KEEP, null) })
