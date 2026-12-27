// 멤버십 위젯에 넘길 스냅샷 (JSON v1). 설계: docs/멤버십_위젯_설계.md 3장
// 앱이 이 함수로 만든 값을 기기 공용 저장소에 쓰고, 위젯은 그것만 읽는다 (위젯은 서버·토큰에 접근하지 않는다).
// 남은 날·날짜·시각 글자는 위젯이 자정마다 다시 계산하므로 여기서는 날짜 키(KST)와 시각(ISO)만 넘긴다.
// 날짜 키·공연 색은 호출하는 쪽에서 넘긴다 (date.ts·calendar.ts 와 같은 규칙). 이 파일은 다른 모듈을 불러오지 않아 단위 테스트가 바로 돈다
const DAY_MS = 86_400_000

export const WIDGET_VERSION = 1
const MAX_CONCERTS = 20
const WINDOW_DAYS = 60        // 날짜 목록에 넣는 기간
const TICKET_WINDOW_DAYS = 14 // 예매 오픈을 보여 주는 기간
const MAX_TICKETS = 5

export type WidgetConcertInput = { id: string; title: string; artistIds: string[]; schedules: string[]; ticketOpenAt: string | null }

export type WidgetSnapshot = {
  v: number
  updatedAt: string
  state: 'member' | 'locked' | 'signed_out'
  memberUntil: string | null // 이 시각이 지나면 위젯은 스스로 잠긴다 (앱을 안 열어도)
  ticketOpens: { id: string; title: string; at: string }[]
  concerts: { id: string; title: string; color: string; days: string[] }[] // days: KST 날짜 키, 오름차순
}

export type WidgetInput = {
  now: number
  dayKey: (v: number | string) => string // KST 날짜 키 (date.ts kstDayKey)
  colorOf: (id: string) => string // 공연 색 (calendar.ts colorOf)
  me: { favoriteIds: string[]; artistIds: string[] } | null // null = 로그아웃·비회원
  member: boolean
  memberUntil: string | null
  concerts: WidgetConcertInput[]
}

// 관심 공연 먼저, 그다음 내 아티스트 공연. 지난 공연은 뺀다. 같은 공연은 한 번만
export function buildWidgetSnapshot(input: WidgetInput): WidgetSnapshot {
  const { dayKey, colorOf } = input
  const updatedAt = new Date(input.now).toISOString()
  if (!input.me) return { v: WIDGET_VERSION, updatedAt, state: 'signed_out', memberUntil: null, ticketOpens: [], concerts: [] }
  if (!input.member) return { v: WIDGET_VERSION, updatedAt, state: 'locked', memberUntil: null, ticketOpens: [], concerts: [] }

  const today = dayKey(input.now)
  const last = dayKey(input.now + WINDOW_DAYS * DAY_MS)
  const fav = new Set(input.me.favoriteIds)
  const art = new Set(input.me.artistIds)
  const mine = input.concerts
    .filter((c) => fav.has(c.id) || c.artistIds.some((a) => art.has(a)))
    .sort((a, b) => Number(!fav.has(a.id)) - Number(!fav.has(b.id)))

  const concerts = mine
    .map((c) => ({ id: c.id, title: c.title, color: colorOf(c.id), days: [...new Set(c.schedules.map((s) => dayKey(s)))].filter((d) => d >= today && d <= last).sort() }))
    .filter((c) => c.days.length > 0)
    .slice(0, MAX_CONCERTS)

  const ticketEnd = input.now + TICKET_WINDOW_DAYS * DAY_MS
  const ticketOpens = mine
    .filter((c) => c.ticketOpenAt && Date.parse(c.ticketOpenAt) > input.now && Date.parse(c.ticketOpenAt) <= ticketEnd)
    .map((c) => ({ id: c.id, title: c.title, at: new Date(c.ticketOpenAt!).toISOString() }))
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(0, MAX_TICKETS)

  return { v: WIDGET_VERSION, updatedAt, state: 'member', memberUntil: input.memberUntil, ticketOpens, concerts }
}

// ── 글자 규칙 (위젯과 같은 규칙. 위젯은 Swift·Java 로 같은 내용을 다시 쓴다) ──
// 특수문자는 쓰지 않는다: 'D-3' 대신 '3일 남음', '12.14 (일)' 대신 '12월 14일 일요일', '20:00' 대신 '오후 8시'
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토']

// 오늘(0) 기준 남은 날. 지났으면 null
export function remainingLabel(daysLeft: number): string | null {
  if (daysLeft < 0) return null
  if (daysLeft === 0) return '오늘'
  if (daysLeft === 1) return '내일'
  return `${daysLeft}일 남음`
}

// 'YYYY-MM-DD' → '12월 14일 일요일'
export function koreanDay(dayKey: string): string {
  const [y, m, d] = dayKey.split('-').map(Number)
  const wd = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]
  return `${m}월 ${d}일 ${wd}요일`
}

// ISO → '오후 8시' / '오후 8시 30분' (KST)
export function koreanTime(iso: string): string {
  const kst = new Date(Date.parse(iso) + 9 * 3600_000)
  const h = kst.getUTCHours()
  const min = kst.getUTCMinutes()
  const ampm = h < 12 ? '오전' : '오후'
  const h12 = h % 12 === 0 ? 12 : h % 12
  return min === 0 ? `${ampm} ${h12}시` : `${ampm} ${h12}시 ${min}분`
}

// KST 기준 두 날짜 키 사이 일수 (to - from)
export function daysBetween(fromKey: string, toKey: string): number {
  return Math.round((Date.parse(`${toKey}T00:00:00Z`) - Date.parse(`${fromKey}T00:00:00Z`)) / DAY_MS)
}
