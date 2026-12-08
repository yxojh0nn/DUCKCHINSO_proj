// 멤버십 웹 결제 (포트원 V2 빌링키). 설계: docs/결제_멤버십_연동_설계.md 2장
// 앱이 하는 일은 결제창을 띄우고, 결제창이 준 빌링키를 서버에 넘기는 것뿐. 금액·결제·확인은 모두 서버가 한다
// 앱(iOS·Android)은 스토어 결제 규정 때문에 PG 결제를 보여 주지 않고 스토어 인앱 구독을 쓴다 (아래 store*)
import { Capacitor } from '@capacitor/core'
import { api, isDemo } from '@/api'
import { phoneDigits, type Buyer } from './buyer'
import { openExternal } from './external'

export type PayMethodId = 'card' | 'kakaopay' | 'naverpay' | 'tosspay'
// needsBuyer: 카드 채널(KG이니시스)은 구매자 이름·휴대폰·이메일이 있어야 빌링키 발급·청구가 된다
export type PayMethod = { id: PayMethodId; label: string; channelKey: string; needsBuyer: boolean }
const LABEL: Record<PayMethodId, string> = { card: '신용·체크카드', kakaopay: '카카오페이', naverpay: '네이버페이', tosspay: '토스페이' }
const EASY: Partial<Record<PayMethodId, 'KAKAOPAY' | 'NAVERPAY' | 'TOSSPAY'>> = { kakaopay: 'KAKAOPAY', naverpay: 'NAVERPAY', tosspay: 'TOSSPAY' }
const STORE_ID = import.meta.env.VITE_PORTONE_STORE_ID as string | undefined
const ISSUE = 'pg_issue' // 모바일 결제창이 페이지를 옮겼다 돌아올 때까지 1회용 번호를 들고 있는 곳

// 열려 있는 결제 수단: VITE_PORTONE_CHANNELS="card:channel-key-…,kakaopay:channel-key-…" (공개값, 포트원 콘솔의 채널 키)
export function payMethods(): PayMethod[] {
  if (isDemo) return (Object.keys(LABEL) as PayMethodId[]).map((id) => ({ id, label: LABEL[id], channelKey: 'demo', needsBuyer: id === 'card' }))
  return String(import.meta.env.VITE_PORTONE_CHANNELS ?? '').split(',').map((s) => s.trim().split(':'))
    .filter(([id, key]) => id in LABEL && key)
    .map(([id, key]) => ({ id: id as PayMethodId, label: LABEL[id as PayMethodId], channelKey: key, needsBuyer: id === 'card' }))
}
export const webPayOn = () => !Capacitor.isNativePlatform() && (isDemo || (!!STORE_ID && payMethods().length > 0))

// 결제 시작 → 'done' | 'pending'(서버가 결과를 기다리는 중) | 'redirect'(모바일: 결제창으로 페이지가 넘어감)
export async function startMembership(method: PayMethod, buyer?: Buyer): Promise<'done' | 'pending' | 'redirect'> {
  const co = await api.pgCheckout()
  if (isDemo) return finish(co.issueId, `demo-${method.id}`)
  try { sessionStorage.setItem(ISSUE, co.issueId) } catch { /* 저장이 막혀도 PC 결제창은 그대로 된다 */ }
  const PortOne = (await import('@portone/browser-sdk/v2')).default
  const easy = EASY[method.id]
  const res = await PortOne.requestIssueBillingKey({
    storeId: STORE_ID!, channelKey: method.channelKey,
    // 네이버페이는 카드만: 포인트(CHARGE)는 나이스에서 현금영수증 정보가 필수라 받지 않는다
    ...(easy ? { billingKeyMethod: 'EASY_PAY' as const, easyPay: { easyPayProvider: easy, ...(easy === 'NAVERPAY' ? { availablePayMethods: ['CARD' as const] } : {}) } }
      : { billingKeyMethod: 'CARD' as const }),
    // 나이스: issueId 는 영문·숫자 40자 이내 → UUID 의 하이픈만 뺀다 (서버로는 원래 값을 보낸다, 결제사 쪽 번호는 서버가 믿지 않음)
    issueName: co.orderName, issueId: co.issueId.replaceAll('-', ''),
    customer: { customerId: co.customerId, // 사용자 id 대신 서버가 만든 고객 번호
      ...(buyer ? { fullName: buyer.name.trim(), phoneNumber: phoneDigits(buyer.phone), email: buyer.email.trim() } : {}) },
    offerPeriod: { interval: '1m' }, // 서비스 제공 주기 (이니시스 모바일 필수)
    redirectUrl: `${location.origin}/membership?pg=return`,
  })
  if (!res) return 'redirect'
  if (res.code || !res.billingKey) throw new Error(res.code === 'FAILURE_TYPE_PG' ? 'payment_failed' : 'payment_canceled')
  return finish(co.issueId, res.billingKey)
}

// 모바일 결제창에서 돌아왔을 때 (?pg=return&billingKey=…). 주소의 값은 믿지 않는다: 서버가 빌링키 주인을 다시 확인한다
export async function finishRedirect(params: URLSearchParams): Promise<'done' | 'pending'> {
  let issueId: string | null = null
  try { issueId = sessionStorage.getItem(ISSUE) } catch { /* 없음 */ }
  const billingKey = params.get('billingKey')
  if (params.get('code') || !billingKey || !issueId) {
    try { sessionStorage.removeItem(ISSUE) } catch { /* 없음 */ }
    throw new Error('payment_canceled')
  }
  return finish(issueId, billingKey)
}

async function finish(issueId: string, billingKey: string) {
  try { sessionStorage.removeItem(ISSUE) } catch { /* 없음 */ }
  const r = await api.pgStart(issueId, billingKey)
  return r.pending ? 'pending' as const : 'done' as const
}

export const won = (n: number) => `${n.toLocaleString('ko-KR')}원`
// 다음 결제일: 같은 날짜, 없는 달이면 말일 (서버 계산과 같은 규칙)
export function addMonth(d: Date) {
  const x = new Date(d.getFullYear(), d.getMonth() + 1, 1)
  x.setDate(Math.min(d.getDate(), new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate()))
  return x
}

// ── 앱: 스토어 인앱 구독 (iOS App Store, Android Google Play). 설계: docs/결제_멤버십_연동_설계.md 3장 ──
// 구매할 때 서버가 준 고객 번호를 계정 연결값으로 넣고, 산 뒤에는 거래 번호만 서버에 넘긴다. 반영 여부는 서버가 스토어에 물어 정한다
export const STORE_PRODUCT = 'membership_monthly' // 두 스토어 콘솔의 구독 상품 ID (서버 _shared/stores.ts 와 같은 값)
const BASE_PLAN = 'monthly' // Play Console 의 기본 요금제(base plan) ID
export const storePlatform = (): 'apple' | 'google' | null =>
  Capacitor.getPlatform() === 'ios' ? 'apple' : Capacitor.getPlatform() === 'android' ? 'google' : null
const plugin = () => import('@capgo/native-purchases')

// 스토어가 정한 현지 가격 ("₩4,900"). 상품이 아직 없거나 결제를 못 쓰는 기기면 null
export async function storePrice(): Promise<string | null> {
  if (!storePlatform()) return null
  const { NativePurchases, PURCHASE_TYPE } = await plugin()
  const r = await NativePurchases.getProducts({ productIdentifiers: [STORE_PRODUCT], productType: PURCHASE_TYPE.SUBS }).catch(() => null)
  return r?.products[0]?.priceString ?? null
}

type Tx = { transactionId: string; purchaseToken?: string; productIdentifier: string }
async function confirmStore(p: 'apple' | 'google', t: Tx) {
  await api.storeVerify(p, p === 'google' ? t.purchaseToken ?? t.transactionId : t.transactionId)
  // iOS 는 서버 확인 뒤에 거래를 끝낸다. Android 확인(acknowledge)은 서버가 한다
  if (p === 'apple') await (await plugin()).NativePurchases.finishTransaction({ transactionId: t.transactionId }).catch(() => {})
}

export async function buyStore(): Promise<void> {
  const p = storePlatform()
  if (!p) throw new Error('not_ready')
  const { NativePurchases, PURCHASE_TYPE } = await plugin()
  const appAccountToken = await api.myStoreToken()
  let t: Tx
  try {
    t = await NativePurchases.purchaseProduct({ productIdentifier: STORE_PRODUCT, planIdentifier: BASE_PLAN, productType: PURCHASE_TYPE.SUBS,
      appAccountToken, autoAcknowledgePurchases: false })
  } catch (e) {
    const err = e as { code?: string; message?: string }
    throw new Error(err.code === 'USER_CANCELED' || /cancel/i.test(err.message ?? '') ? 'payment_canceled'
      : err.code === 'PURCHASE_PENDING' || /pending/i.test(err.message ?? '') ? 'payment_pending' : 'payment_failed')
  }
  await confirmStore(p, t)
}

// 구매 복원 (Apple 필수): 이 스토어 계정의 지금 유효한 구독을 서버에 다시 확인시킨다. 다른 덕친소 계정으로 산 것은 서버가 거절(not_owner)
export async function restoreStore(): Promise<number> {
  const p = storePlatform()
  if (!p) return 0
  const { NativePurchases, PURCHASE_TYPE } = await plugin()
  if (p === 'apple') await NativePurchases.restorePurchases()
  const { purchases } = await NativePurchases.getPurchases({ productType: PURCHASE_TYPE.SUBS, onlyCurrentEntitlements: true })
  const mine = purchases.filter((t) => t.productIdentifier === STORE_PRODUCT)
  for (const t of mine) await confirmStore(p, t)
  return mine.length
}

// 스토어 구독 관리 화면 (해지·결제 수단은 스토어에서). 웹에서는 스토어 구독 관리 페이지로
export async function manageStore(platform: 'apple' | 'google') {
  if (storePlatform() === platform) return (await plugin()).NativePurchases.manageSubscriptions()
  openExternal(platform === 'apple' ? 'https://apps.apple.com/account/subscriptions' : 'https://play.google.com/store/account/subscriptions')
}
