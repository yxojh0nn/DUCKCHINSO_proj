// App Store Server Notifications V2. Apple 이 직접 부르므로 --no-verify-jwt 로 배포한다
// 본문은 "이 구독을 다시 조회하라"는 신호로만 쓴다: 거래 번호만 꺼내 App Store Server API 로 상태를 다시 묻는다 (_shared/stores.ts 머리말)
// 같은 알림(notificationUUID)은 한 번만. 처리 중 오류면 500 → Apple 이 다시 보낸다
import { admin, json } from '../_shared/supabase.ts'
import { StoreError, decodeJws, syncApple } from '../_shared/stores.ts'
import { sha256 } from '../_shared/pg.ts'

// 우리 계정과 이어지지 않는 구독(앱 밖에서 산 것 등)은 다시 보내도 같으므로 200 으로 끝낸다
const FINAL = new Set(['unknown_account', 'not_owner', 'wrong_product', 'not_found', 'already_subscribed', 'bad_request'])

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)
  const body = await req.text()
  if (body.length > 64_000) return json({ error: 'too_large' }, 413)
  let n, tx
  try {
    n = decodeJws(JSON.parse(body).signedPayload)
    tx = n.data?.signedTransactionInfo ? decodeJws(n.data.signedTransactionInfo) : null
  } catch { return json({ error: 'bad_request' }, 400) }
  const db = admin()
  let result = 'ignored' // TEST 알림 등 거래가 없는 것
  if (tx?.originalTransactionId) {
    try { result = await syncApple(db, String(tx.originalTransactionId)) } catch (e) {
      const type = e instanceof StoreError ? e.type : 'error'
      if (!FINAL.has(type)) { console.error('apple_notice_failed', type, (e as Error).message); return json({ error: 'retry' }, 500) }
      result = `rejected:${type}`
    }
  }
  await db.rpc('pg_log', { src: 'apple_notice', ekey: n.notificationUUID ? `apple:${n.notificationUUID}` : null, sid: null,
    k: String(n.notificationType ?? '').slice(0, 60), res: result, phash: await sha256(body) })
  return json({ ok: true })
})
