// 실행: node --experimental-strip-types src/lib/widgetLink.test.ts (pnpm test 에 포함)
import assert from 'node:assert/strict'
import { widgetPath } from './widgetLink.ts'

const id = '3f2b1c9e-8a7d-4e21-9c55-0a1b2c3d4e5f'
assert.equal(widgetPath(`com.duckchinso.app://widget/concert/${id}`), `/concert/${id}`)
assert.equal(widgetPath('com.duckchinso.app://widget/calendar'), '/calendar')
assert.equal(widgetPath('com.duckchinso.app://widget/membership'), '/membership')
assert.equal(widgetPath('com.duckchinso.app://widget/login'), '/login')
// 막는 것: 허용 목록 밖 경로, 다른 스킴·호스트, 로그인 콜백, 경로 우회, 쿼리·해시, 빈 값
for (const bad of [
  'com.duckchinso.app://widget/admin',
  'com.duckchinso.app://widget/concert/../admin',
  `com.duckchinso.app://widget/concert/${id}/info`,
  'com.duckchinso.app://widget/concert/',
  'com.duckchinso.app://widget/concert/a b',
  'com.duckchinso.app://auth/callback?code=x',
  'com.duckchinso.app://widget/calendar?next=/admin',
  'com.duckchinso.app://widget/calendar#x',
  'https://duckchinso.com/widget/calendar',
  'evil://widget/calendar',
  'not a url', '', null, undefined,
]) assert.equal(widgetPath(bad), null, String(bad))
console.log('widgetLink OK')
