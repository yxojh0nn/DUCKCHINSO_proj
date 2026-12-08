// 실행: node --experimental-strip-types src/lib/widgetSnapshot.test.ts (pnpm test 에 포함)
import assert from 'node:assert/strict'
import { kstDayKey } from './date.ts'
import { colorOf } from './calendar.ts'
import { buildWidgetSnapshot, daysBetween, koreanDay, koreanTime, remainingLabel, type WidgetConcertInput } from './widgetSnapshot.ts'

// 2026-12-02 10:00 KST
const NOW = Date.parse('2026-12-02T01:00:00Z')
const day = (d: number, h = 19) => new Date(Date.parse(`2026-12-${String(d).padStart(2, '0')}T${String(h - 9).padStart(2, '0')}:00:00Z`)).toISOString()

const concerts: WidgetConcertInput[] = [
  { id: 'fav-1', title: '요루시카 내한 공연', artistIds: ['a-yorushika'], schedules: [day(14)], ticketOpenAt: day(3, 20) },
  { id: 'art-1', title: 'YOASOBI ASIA TOUR', artistIds: ['a-yoasobi'], schedules: [day(5), day(6)], ticketOpenAt: null },
  { id: 'old', title: '지난 공연', artistIds: ['a-yoasobi'], schedules: [day(1)], ticketOpenAt: null },
  { id: 'other', title: '관심 없는 공연', artistIds: ['a-x'], schedules: [day(7)], ticketOpenAt: null },
  { id: 'far', title: '두 달 뒤 공연', artistIds: ['a-yoasobi'], schedules: ['2027-02-20T19:00:00+09:00'], ticketOpenAt: null },
]
const me = { favoriteIds: ['fav-1'], artistIds: ['a-yoasobi'] }
const base = { now: NOW, dayKey: kstDayKey, colorOf, me, member: true, memberUntil: '2027-01-02T10:00:00+09:00', concerts }

// 로그아웃·비회원: 데이터 없음
assert.equal(buildWidgetSnapshot({ ...base, me: null }).state, 'signed_out')
assert.deepEqual(buildWidgetSnapshot({ ...base, me: null }).concerts, [])
// 구독 없음: 잠김, 공연 목록 비움 (잠긴 위젯에 공연을 남기지 않는다)
const locked = buildWidgetSnapshot({ ...base, member: false })
assert.equal(locked.state, 'locked')
assert.deepEqual([locked.concerts, locked.ticketOpens], [[], []])

// 멤버: 관심 공연 먼저, 지난 공연·관심 없는 공연·기간 밖 공연 제외, 같은 날 여러 회차는 한 날로
const s = buildWidgetSnapshot(base)
assert.equal(s.state, 'member')
assert.equal(s.memberUntil, base.memberUntil)
assert.deepEqual(s.concerts.map((c) => c.id), ['fav-1', 'art-1'])
assert.deepEqual(s.concerts[0].days, ['2026-12-14'])
assert.deepEqual(s.concerts[1].days, ['2026-12-05', '2026-12-06'])
assert.match(s.concerts[0].color, /^#[0-9A-F]{6}$/i)

// 예매 오픈: 지금부터 14일 안, 지나지 않은 것만. 오늘 저녁 8시 오픈도 포함
const soon = buildWidgetSnapshot({ ...base, concerts: [{ ...concerts[0], ticketOpenAt: day(2, 20) }, { ...concerts[1], ticketOpenAt: day(2, 9) }] })
assert.deepEqual(soon.ticketOpens.map((t) => t.id), ['fav-1']) // 오늘 오후 8시 오픈은 들어가고, 오전 9시는 이미 지나서 뺀다
// 14일 넘는 예매 오픈은 뺀다
const far = buildWidgetSnapshot({ ...base, concerts: [{ ...concerts[0], ticketOpenAt: '2026-12-30T20:00:00+09:00' }] })
assert.deepEqual(far.ticketOpens, [])

// 20개까지만
const many = Array.from({ length: 30 }, (_, i) => ({ id: `m${i}`, title: `공연 ${i}`, artistIds: ['a-yoasobi'], schedules: [day(10)], ticketOpenAt: null }))
assert.equal(buildWidgetSnapshot({ ...base, concerts: many, me: { favoriteIds: [], artistIds: ['a-yoasobi'] } }).concerts.length, 20)

// 글자 규칙: 특수문자 없이
assert.equal(remainingLabel(0), '오늘')
assert.equal(remainingLabel(1), '내일')
assert.equal(remainingLabel(3), '3일 남음')
assert.equal(remainingLabel(-1), null)
assert.equal(koreanDay('2026-12-14'), '12월 14일 월요일')
assert.equal(koreanTime('2026-12-02T20:00:00+09:00'), '오후 8시')
assert.equal(koreanTime('2026-12-02T09:30:00+09:00'), '오전 9시 30분')
assert.equal(koreanTime('2026-12-02T12:00:00+09:00'), '오후 12시')
assert.equal(koreanTime('2026-12-02T00:05:00+09:00'), '오전 12시 5분')
assert.equal(daysBetween('2026-12-02', '2026-12-05'), 3)
for (const t of [remainingLabel(3), koreanDay('2026-12-14'), koreanTime('2026-12-02T20:00:00+09:00')]) assert.doesNotMatch(t!, /[.:()·~|-]/)
console.log('widgetSnapshot OK')
