// 위젯 데이터 다리: 앱 화면 상태 → 스냅샷(widgetSnapshot.ts) → 기기 공용 저장소 (네이티브 플러그인 WidgetBridge)
// 웹에서는 아무 일도 하지 않는다. 설계: docs/멤버십_위젯_설계.md 3장
import { useEffect, useRef } from 'react'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { App as CapApp } from '@capacitor/app'
import { useConcerts, useMe, useMembership, useSession } from './queries'
import { buildWidgetSnapshot, type WidgetSnapshot } from './widgetSnapshot'
import { kstDayKey } from './date'
import { colorOf } from './calendar'

// 네이티브 쪽 이름은 'WidgetBridge' (Android WidgetBridgePlugin.java, iOS WidgetBridgePlugin.m)
export interface WidgetBridgePlugin {
  write(options: { json: string }): Promise<void>
}
const Bridge = registerPlugin<WidgetBridgePlugin>('WidgetBridge')

export async function pushWidget(snapshot: WidgetSnapshot): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  await Bridge.write({ json: JSON.stringify(snapshot) }).catch(() => {}) // 위젯이 없는 기기·오류는 앱 동작에 영향 주지 않는다
}

// 관심 공연·구독·로그인 상태가 바뀔 때와 앱이 앞으로 올 때 위젯을 맞춘다
export function useWidgetSync() {
  const session = useSession().data
  const me = useMe().data
  const { m, member, isLoading } = useMembership()
  const concerts = useConcerts().data
  const latest = useRef<WidgetSnapshot | null>(null)

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return
    // 로그인 확인 전이나 멤버십을 불러오는 중에는 쓰지 않는다 (잠깐 로그아웃 상태로 보이지 않게)
    if (session === undefined) return // 로그인 확인 중
    if (session && (!me || isLoading)) return
    latest.current = buildWidgetSnapshot({
      now: Date.now(),
      dayKey: kstDayKey,
      colorOf,
      me: session && me && !me.isGuest ? { favoriteIds: me.favoriteIds, artistIds: me.artistIds } : null,
      member,
      memberUntil: m.subUntil,
      concerts: concerts ?? [],
    })
    void pushWidget(latest.current)
  }, [session, me, member, m.subUntil, isLoading, concerts])

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return
    const sub = CapApp.addListener('resume', () => { if (latest.current) void pushWidget({ ...latest.current, updatedAt: new Date().toISOString() }) })
    return () => { sub.then((h) => h.remove()) }
  }, [])
}
