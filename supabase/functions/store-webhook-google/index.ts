// Google Play 실시간 개발자 알림 (Pub/Sub push). --no-verify-jwt 로 배포하고, push 주소에 ?token=<GOOGLE_RTDN_TOKEN> 을 붙인다
// 본문은 "이 구독을 다시 조회하라"는 신호로만 쓴다: purchaseToken 만 꺼내 Play Developer API 로 상태를 다시 묻는다
// 같은 메시지(messageId)는 한 번만. 처리 중 오류면 500 → Pub/Sub 이 다시 보낸다
import { admin, json } from '../_shared/supabase.ts'
import { StoreError, syncGoogle } from '../_shared/stores.ts'
import { sha256 } from '../_shared/pg.ts'

const FINAL = new Set(['unknown_account', 'not_owner', 'wrong_product', 'not_found', 'already_subscribed', 'bad_request'])
const REVOKED = 12 // SUBSCRIPTION_REVOKED: 환불로 바로 끝남

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)
  const secret = Deno.env.get('GOOGLE_RTDN_TOKEN')
  if (!secret || new URL(req.url).searchParams.get('token') !== secret) return json({ error: 'forbidden' }, 403)
  const body = await req.text()
  if (body.length > 64_000) return json({ error: 'too_large' }, 413)
  let msg, n
  try {
    msg = JSON.parse(body).message
    n = JSON.parse(atob(msg.data))
  } catch { return json({ error: 'bad_request' }, 400) }
  const s = n.subscriptionNotification
  const db = admin()
  let result = 'ignored' // 테스트 알림·일회성 상품 알림
  if (s?.purchaseToken && n.packageName === Deno.env.get('GOOGLE_PACKAGE')) {
    try { result = await syncGoogle(db, s.purchaseToken, { revoked: s.notificationType === REVOKED }) } catch (e) {
      const type = e instanceof StoreError ? e.type : 'error'
      if (!FINAL.has(type)) { console.error('google_notice_failed', type, (e as Error).message); return json({ error: 'retry' }, 500) }
      result = `rejected:${type}`
    }
  }
  await db.rpc('pg_log', { src: 'google_notice', ekey: msg.messageId ? `google:${msg.messageId}` : null, sid: null,
    k: String(s?.notificationType ?? 'other'), res: result, phash: await sha256(body) })
  return json({ ok: true })
})
