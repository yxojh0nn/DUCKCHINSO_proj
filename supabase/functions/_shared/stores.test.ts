// 실행: node --experimental-strip-types supabase/functions/_shared/stores.test.ts (pnpm test 에 포함)
import assert from 'node:assert/strict'
import { generateKeyPairSync, createVerify } from 'node:crypto'
import { PRODUCT_ID, appleView, decodeJws, googleView, signJwt } from './stores.ts'

const jws = (payload: object) => `h.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.s`
const T = Date.UTC(2026, 11, 2)

// Apple: 상태 번호 → 우리 상태, 환불 날짜가 있으면 상태와 무관하게 revoked, 자동 갱신은 갱신 정보에서
const tx = { originalTransactionId: 2000000111, productId: PRODUCT_ID, bundleId: 'com.duckchinso.app', appAccountToken: 'tok-1',
  environment: 'Production', originalPurchaseDate: T, expiresDate: T + 30 * 86400_000 }
const item = (status: number, t: object = tx, auto = 1) => ({ status, signedTransactionInfo: jws(t), signedRenewalInfo: jws({ autoRenewStatus: auto }) })
assert.deepEqual(appleView(item(1)), { key: '2000000111', token: 'tok-1', productId: PRODUCT_ID, bundleId: 'com.duckchinso.app', env: 'production',
  state: 'active', started: new Date(T).toISOString(), expires: new Date(T + 30 * 86400_000).toISOString(), autoRenew: true })
assert.deepEqual([2, 3, 4, 5].map((s) => appleView(item(s)).state), ['ended', 'past_due', 'past_due', 'revoked'])
assert.equal(appleView(item(1, { ...tx, revocationDate: T })).state, 'revoked')
assert.equal(appleView(item(1, tx, 0)).autoRenew, false) // 해지 예약
assert.equal(appleView(item(1, { ...tx, environment: 'Sandbox' })).env, 'sandbox')
assert.equal(appleView(item(1, { ...tx, appAccountToken: undefined })).token, null) // 계정 연결값 없이 산 구독
assert.throws(() => decodeJws('nodots'), /bad_jws/)

// Google: subscriptionsv2 상태 → 우리 상태
const sub = (state: string, expiry = T + 86400_000, extra: object = {}) => ({ subscriptionState: `SUBSCRIPTION_STATE_${state}`, startTime: new Date(T).toISOString(),
  lineItems: [{ productId: PRODUCT_ID, expiryTime: new Date(expiry).toISOString(), autoRenewingPlan: { autoRenewEnabled: state === 'ACTIVE' } }],
  externalAccountIdentifiers: { obfuscatedExternalAccountId: 'tok-2' }, ...extra })
const gv = (s: object, revoked = false) => googleView(s, 'ptoken-123456', revoked, T)
assert.deepEqual(gv(sub('ACTIVE')), { key: 'ptoken-123456', token: 'tok-2', productId: PRODUCT_ID, env: 'production', state: 'active',
  started: new Date(T).toISOString(), expires: new Date(T + 86400_000).toISOString(), autoRenew: true })
assert.deepEqual(['IN_GRACE_PERIOD', 'ON_HOLD', 'PAUSED', 'EXPIRED', 'PENDING'].map((s) => gv(sub(s)).state), ['past_due', 'ended', 'ended', 'ended', 'pending'])
assert.deepEqual([gv(sub('CANCELED')).state, gv(sub('CANCELED')).autoRenew], ['active', false]) // 해지했지만 만료 전
assert.equal(gv(sub('CANCELED', T - 1)).state, 'ended')
assert.equal(gv(sub('ACTIVE'), true).state, 'revoked') // 환불 알림
assert.equal(gv(sub('ACTIVE', T, { testPurchase: {} })).env, 'sandbox')
assert.equal(gv(sub('ACTIVE', T, { externalAccountIdentifiers: undefined })).token, null)

// JWT 서명: 만든 서명이 공개키로 검증되는지 (ES256 은 r||s 64바이트 = JWS 형식, RS256)
for (const [alg, type, opts] of [['ES256', 'ec', { namedCurve: 'P-256' }], ['RS256', 'rsa', { modulusLength: 2048 }]] as const) {
  const { privateKey, publicKey } = generateKeyPairSync(type as 'ec', opts as { namedCurve: string })
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const token = await signJwt({ kid: 'k1' }, { iss: 'i', bid: 'b' }, pem.replaceAll('\n', '\\n'), alg) // 환경 변수에 \n 으로 들어온 PEM 도
  const [h, p, s] = token.split('.')
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url').toString()), { kid: 'k1', alg })
  assert.deepEqual(decodeJws(token), { iss: 'i', bid: 'b' })
  const v = createVerify('SHA256').update(`${h}.${p}`)
  assert.ok(v.verify(alg === 'ES256' ? { key: publicKey, dsaEncoding: 'ieee-p1363' } : publicKey, Buffer.from(s, 'base64url')), alg)
}
console.log('stores OK')
