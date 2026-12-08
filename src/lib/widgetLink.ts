// 위젯을 눌러 앱이 열린 주소 → 앱 화면 경로. 설계: docs/멤버십_위젯_설계.md 3.4
// 주소: com.duckchinso.app://widget/<경로> (iOS widgetURL, Android 는 MainActivity 로 ACTION_VIEW + 이 주소를 data 로)
// 허용한 화면만 연다. 다른 앱·웹페이지가 같은 주소를 열어도 정해진 화면 이동 말고는 할 수 있는 게 없게
const SCHEME = 'com.duckchinso.app:' // = supabase.ts APP_SCHEME (이 파일은 단위 테스트를 위해 의존성 없이)
const ROUTES = [/^\/concert\/[A-Za-z0-9-]{1,64}$/, /^\/calendar$/, /^\/membership$/, /^\/login$/]

export function widgetPath(url: string | undefined | null): string | null {
  if (!url) return null
  let u: URL
  try { u = new URL(url) } catch { return null }
  if (u.protocol !== SCHEME || u.host !== 'widget' || u.search || u.hash) return null
  return ROUTES.some((r) => r.test(u.pathname)) ? u.pathname : null
}
