import assert from 'node:assert/strict'
import { answerTabs, askTabs } from './tabAlive.ts'

assert.equal(await askTabs(100), false) // 다른 탭이 없다 = 브라우저를 새로 연 것
const stop = answerTabs()
assert.equal(await askTabs(1000), true) // 열려 있는 탭이 대답한다
stop()
assert.equal(await askTabs(100), false) // 닫힌 탭은 대답하지 않는다
console.log('tabAlive ok')
