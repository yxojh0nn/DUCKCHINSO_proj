import assert from 'node:assert/strict'
import { CONSENT_VERSION, REQUIRED_KEYS, stillValid, versionOf } from '../data/consent.ts'

// 규약을 합친 항목은 새 버전으로 기록되고, 예전 동의는 재동의 없이 유효
assert.notEqual(versionOf('policy'), CONSENT_VERSION)
assert.equal(versionOf('terms'), CONSENT_VERSION)
for (const k of REQUIRED_KEYS) {
  assert.ok(stillValid(k, CONSENT_VERSION))
  assert.ok(stillValid(k, versionOf(k)))
  assert.ok(!stillValid(k, '2020-01-01'))
  assert.ok(!stillValid(k, undefined))
}
console.log('consent ok')
