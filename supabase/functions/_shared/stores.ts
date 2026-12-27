// 스토어 인앱 구독: Apple App Store Server API, Google Play Developer API. 설계: docs/결제_멤버십_연동_설계.md 3장
// 비밀값은 서버 함수 환경에만 (앱 번들 X, 로그 X):
//   APPLE_ISSUER_ID · APPLE_KEY_ID · APPLE_PRIVATE_KEY(.p8 내용) · APPLE_BUNDLE_ID
//   GOOGLE_SERVICE_ACCOUNT(서비스 계정 JSON) · GOOGLE_PACKAGE · GOOGLE_RTDN_TOKEN(Pub/Sub push 주소에 붙이는 값)
// 원칙: 앱이 보낸 거래 번호·스토어 알림 본문은 "다시 조회하라는 신호"로만 쓴다. 상태는 늘 스토어 API(TLS + 우리 인증)로 다시 물은 값.
//   그래서 알림 서명(x5c·OIDC)을 직접 검증하지 않는다: 위조 알림이 와도 할 수 있는 일은 우리가 진짜 상태를 한 번 더 묻게 하는 것뿐이다

// deno-lint-ignore no-explicit-any
const g = globalThis as any
const env = (name: string): string | undefined => g.Deno?.env.get(name) ?? g.process?.env[name]
// deno-lint-ignore no-explicit-any
type Json = any

export const PRODUCT_ID = 'membership_monthly' // App Store Connect·Play Console 의 구독 상품 ID (둘 다 같은 이름으로 만든다)
export type StoreState = 'pending' | 'active' | 'past_due' | 'ended' | 'revoked'
export type StoreView = { key: string; token: string | null; productId: string; env: 'production' | 'sandbox'; state: StoreState; started: string; expires: string; autoRenew: boolean }

export class StoreError extends Error {
  type: string
  constructor(type: string, message?: string) { super(message ?? type); this.type = type }
}
const need = (name: string) => {
  const v = env(name)
  if (!v) throw new StoreError('missing_secret', name)
  return v
}

const b64url = (b: Uint8Array | string) =>
  btoa(String.fromCharCode(...(typeof b === 'string' ? new TextEncoder().encode(b) : b))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
export function decodeJws(jws: string): Json {
  const part = String(jws).split('.')[1]
  if (!part) throw new StoreError('bad_jws')
  const bin = atob(part.replaceAll('-', '+').replaceAll('_', '/'))
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))))
}
const pemBytes = (pem: string) => Uint8Array.from(atob(pem.replace(/-----[^-]+-----|\\n|\s/g, '')), (c) => c.charCodeAt(0))

// JWT 서명: Apple 은 ES256(.p8), Google 은 RS256(서비스 계정). WebCrypto ECDSA 결과(r||s)가 곧 JWS 형식이다
export async function signJwt(header: Json, payload: Json, pem: string, alg: 'ES256' | 'RS256'): Promise<string> {
  const algo = alg === 'ES256' ? { name: 'ECDSA', namedCurve: 'P-256' } : { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }
  const key = await crypto.subtle.importKey('pkcs8', pemBytes(pem), algo, false, ['sign'])
  const input = `${b64url(JSON.stringify({ ...header, alg }))}.${b64url(JSON.stringify(payload))}`
  const sig = await crypto.subtle.sign(alg === 'ES256' ? { name: 'ECDSA', hash: 'SHA-256' } : algo, key, new TextEncoder().encode(input))
  return `${input}.${b64url(new Uint8Array(sig))}`
}

async function call(url: string, init: RequestInit): Promise<{ status: number; body: Json }> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) })
  return { status: res.status, body: await res.json().catch(() => ({})) }
}
const iso = (ms: unknown) => new Date(Number(ms)).toISOString()

// ── Apple ──

const APPLE = { production: 'https://api.storekit.itunes.apple.com', sandbox: 'https://api.storekit-sandbox.itunes.apple.com' }

// 구독 상태(Get All Subscription Statuses) 한 줄 → 우리 상태. status: 1 활성, 2 만료, 3 결제 재시도, 4 유예, 5 환불·취소
export function appleView(item: { status: number; signedTransactionInfo: string; signedRenewalInfo?: string }): StoreView & { bundleId: string } {
  const tx = decodeJws(item.signedTransactionInfo)
  const renewal = item.signedRenewalInfo ? decodeJws(item.signedRenewalInfo) : {}
  const state: StoreState = tx.revocationDate || item.status === 5 ? 'revoked'
    : item.status === 1 ? 'active' : item.status === 3 || item.status === 4 ? 'past_due' : 'ended'
  return {
    key: String(tx.originalTransactionId), token: tx.appAccountToken ?? null, productId: tx.productId, bundleId: tx.bundleId,
    env: tx.environment === 'Production' ? 'production' : 'sandbox', state,
    started: iso(tx.originalPurchaseDate ?? tx.purchaseDate), expires: iso(tx.expiresDate), autoRenew: renewal.autoRenewStatus === 1,
  }
}

// 거래 번호 하나로 그 사람의 구독 상태를 묻는다. 운영 서버에 없으면 샌드박스 (심사·TestFlight 결제는 샌드박스라 운영 앱도 받아야 한다)
export async function appleSubscription(transactionId: string): Promise<StoreView & { bundleId: string }> {
  if (!/^\d{1,30}$/.test(transactionId)) throw new StoreError('bad_request')
  const now = Math.floor(Date.now() / 1000)
  const jwt = await signJwt({ kid: need('APPLE_KEY_ID'), typ: 'JWT' },
    { iss: need('APPLE_ISSUER_ID'), iat: now, exp: now + 1200, aud: 'appstoreconnect-v1', bid: need('APPLE_BUNDLE_ID') }, need('APPLE_PRIVATE_KEY'), 'ES256')
  for (const base of [APPLE.production, APPLE.sandbox]) {
    const r = await call(`${base}/inApps/v1/subscriptions/${transactionId}`, { headers: { Authorization: `Bearer ${jwt}` } })
    if (r.status === 404) continue
    if (r.status !== 200) throw new StoreError(`apple_http_${r.status}`, String(r.body?.errorMessage ?? '').slice(0, 200))
    const items = (r.body.data ?? []).flatMap((d: Json) => d.lastTransactions ?? []).map(appleView)
      .filter((v: StoreView) => v.productId === PRODUCT_ID)
      .sort((a: StoreView, b: StoreView) => b.expires.localeCompare(a.expires))
    if (items[0]) return items[0]
    throw new StoreError('not_found')
  }
  throw new StoreError('not_found')
}

// ── Google ──

const PLAY = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications'
let gToken: { value: string; until: number } | null = null
async function googleAuth(): Promise<string> {
  if (gToken && gToken.until > Date.now()) return gToken.value
  const sa = JSON.parse(need('GOOGLE_SERVICE_ACCOUNT'))
  const now = Math.floor(Date.now() / 1000)
  const assertion = await signJwt({ typ: 'JWT' },
    { iss: sa.client_email, scope: 'https://www.googleapis.com/auth/androidpublisher', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }, sa.private_key, 'RS256')
  const r = await call('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  })
  if (r.status !== 200 || !r.body.access_token) throw new StoreError('google_auth_failed')
  gToken = { value: r.body.access_token, until: Date.now() + (Number(r.body.expires_in ?? 3600) - 300) * 1000 }
  return gToken.value
}
const pkg = () => encodeURIComponent(need('GOOGLE_PACKAGE'))

// subscriptionsv2 응답 → 우리 상태. 보류(ON_HOLD)·일시정지는 혜택이 없으므로 끝으로 본다 (돌아오면 다시 active, 14일 안이면 개월 수 유지)
export function googleView(sub: Json, purchaseToken: string, revoked = false, now = Date.now()): StoreView {
  const line = (sub.lineItems ?? []).find((l: Json) => l.productId === PRODUCT_ID) ?? sub.lineItems?.[0] ?? {}
  const expires = line.expiryTime ?? sub.startTime
  const s = String(sub.subscriptionState ?? '')
  const state: StoreState = revoked ? 'revoked'
    : s === 'SUBSCRIPTION_STATE_ACTIVE' ? 'active'
    : s === 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD' ? 'past_due'
    : s === 'SUBSCRIPTION_STATE_CANCELED' ? (Date.parse(expires) > now ? 'active' : 'ended')
    : s === 'SUBSCRIPTION_STATE_PENDING' ? 'pending' : 'ended'
  return {
    key: purchaseToken, token: sub.externalAccountIdentifiers?.obfuscatedExternalAccountId ?? null, productId: line.productId,
    env: sub.testPurchase ? 'sandbox' : 'production', state,
    started: sub.startTime ?? expires, expires, autoRenew: line.autoRenewingPlan?.autoRenewEnabled === true,
  }
}

export async function googleSubscription(purchaseToken: string): Promise<Json> {
  if (!/^[A-Za-z0-9._:-]{10,500}$/.test(purchaseToken)) throw new StoreError('bad_request')
  const r = await call(`${PLAY}/${pkg()}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`,
    { headers: { Authorization: `Bearer ${await googleAuth()}` } })
  if (r.status === 404 || r.status === 410) throw new StoreError('not_found')
  if (r.status !== 200) throw new StoreError(`google_http_${r.status}`)
  return r.body
}
// 3일 안에 확인(acknowledge)하지 않으면 Google 이 자동 환불한다. 원장에 넣은 뒤에만 부른다
export async function googleAck(purchaseToken: string) {
  const r = await call(`${PLAY}/${pkg()}/purchases/subscriptions/${PRODUCT_ID}/tokens/${encodeURIComponent(purchaseToken)}:acknowledge`,
    { method: 'POST', headers: { Authorization: `Bearer ${await googleAuth()}`, 'Content-Type': 'application/json' }, body: '{}' })
  if (r.status !== 200 && r.status !== 204) throw new StoreError(`google_ack_${r.status}`)
}

// ── 원장 반영 (store-verify·알림·pg-renew 대사가 같이 쓴다) ──

type Db = { rpc: (fn: string, args: Json) => PromiseLike<{ data: Json; error: { message: string } | null }> }
async function apply(db: Db, platform: 'apple' | 'google', v: StoreView, caller?: string, replaces?: string) {
  if (v.productId !== PRODUCT_ID) throw new StoreError('wrong_product')
  if (!v.token) throw new StoreError('unknown_account') // 앱 밖(스토어 프로모션 코드 등)에서 산 구독: 계정을 알 수 없다
  const r = await db.rpc('store_apply', {
    p_platform: platform, p_key: v.key, p_token: v.token, p_env: v.env, p_state: v.state, p_started: v.started, p_expires: v.expires,
    p_auto_renew: v.autoRenew, p_caller: caller ?? null, p_replaces: replaces ?? null,
  })
  if (r.error) throw new StoreError(r.error.message)
  if (r.data === 'double_billing') throw new StoreError('already_subscribed') // 기록은 DB 가 남겼다. 자동 환불은 없다 (이미 확인한 구독의 갱신): 운영자가 직접 환불해야 한다
  return v.state
}

export async function syncApple(db: Db, transactionId: string, caller?: string): Promise<StoreState> {
  const v = await appleSubscription(transactionId)
  if (v.bundleId !== need('APPLE_BUNDLE_ID')) throw new StoreError('wrong_product')
  return apply(db, 'apple', v, caller)
}

export async function syncGoogle(db: Db, purchaseToken: string, o: { caller?: string; revoked?: boolean } = {}): Promise<StoreState> {
  const sub = await googleSubscription(purchaseToken)
  const v = googleView(sub, purchaseToken, o.revoked)
  const state = await apply(db, 'google', v, o.caller, sub.linkedPurchaseToken)
  if (sub.acknowledgementState === 'ACKNOWLEDGEMENT_STATE_PENDING' && (state === 'active' || state === 'past_due')) await googleAck(purchaseToken)
  return state
}
