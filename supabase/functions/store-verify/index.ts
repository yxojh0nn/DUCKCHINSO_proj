// 앱에서 스토어 구독을 산 직후·"구매 복원" 때: 앱은 거래 번호만 보낸다 (iOS transactionId, Android purchaseToken)
// 서버가 스토어 API 로 다시 물어, 그 구독의 계정 연결값이 호출자의 고객 번호일 때만 원장에 넣는다
import { callerOf, admin, cors, json } from '../_shared/supabase.ts'
import { StoreError, syncApple, syncGoogle } from '../_shared/stores.ts'

const CLIENT = new Set(['not_owner', 'unknown_account', 'already_subscribed', 'wrong_product', 'not_found', 'bad_request'])

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)
  const user = await callerOf(req)
  if (!user || user.is_anonymous) return json({ error: 'not_authenticated' }, 401)
  const body = await req.json().catch(() => null)
  const platform = body?.platform, id = body?.id
  if ((platform !== 'apple' && platform !== 'google') || typeof id !== 'string') return json({ error: 'bad_request' }, 400)
  const db = admin()
  try {
    const state = platform === 'apple' ? await syncApple(db, id, user.id) : await syncGoogle(db, id, { caller: user.id })
    await db.rpc('pg_log', { src: 'verify', ekey: null, sid: null, k: `${platform}:${state}`, res: 'applied', phash: null })
    return json({ state })
  } catch (e) {
    const type = e instanceof StoreError ? e.type : 'server_error'
    await db.rpc('pg_log', { src: 'verify', ekey: null, sid: null, k: platform, res: `rejected:${type}`, phash: null })
    if (CLIENT.has(type)) return json({ error: type }, type === 'not_owner' ? 403 : 400)
    console.error('store_verify_failed', type, (e as Error).message)
    return json({ error: 'server_error' }, 500)
  }
})
