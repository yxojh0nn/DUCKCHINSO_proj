// '로그인 상태 유지'를 껐을 때: 새 탭이 "열려 있는 다른 탭이 있나" 묻는다. 있으면 브라우저를 다시 연 것이 아니다
// 쿠키·저장소를 쓰지 않는다 (모든 탭을 닫으면 남는 것이 없다)
const NAME = 'tab_alive'

// 이 탭의 시작 확인이 끝난 뒤에 부른다 (확인 중인 탭끼리 서로 대답하지 않게). 돌려주는 함수는 그만 대답하기
export function answerTabs() {
  if (typeof BroadcastChannel === 'undefined') return () => {}
  const ch = new BroadcastChannel(NAME)
  ch.onmessage = (e) => { if (e.data === 'who') ch.postMessage('here') }
  return () => ch.close()
}

// shortcut: 브라우저가 재워 둔 탭은 제때 대답하지 못해 로그아웃될 수 있다. 그런 신고가 오면 대기 시간을 늘린다
export function askTabs(ms = 300): Promise<boolean> {
  if (typeof BroadcastChannel === 'undefined') return Promise.resolve(false)
  return new Promise((resolve) => {
    const ch = new BroadcastChannel(NAME)
    const done = (found: boolean) => { clearTimeout(timer); ch.close(); resolve(found) }
    const timer = setTimeout(() => done(false), ms)
    ch.onmessage = (e) => { if (e.data === 'here') done(true) }
    ch.postMessage('who')
  })
}
