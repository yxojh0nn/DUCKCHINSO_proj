// 동의 항목 (기획서 9.2, 보안·회원정보 처리 기획서 4장). 문안은 법률 검토 전 초안이다.
// 약관이 바뀌면 CONSENT_VERSION 을 올린다 → 다음 실행 때 필수 항목 재동의 (DB app_settings.consent_version 과 같은 값)
// 재동의 없이 새 문안에 동의한 사람만 기록으로 구분할 때는 그 항목에만 version 을 단다 (예전 동의도 계속 유효)
export type ConsentItem = { key: string; label: string; required: boolean; body: string; table?: string[][]; list?: string[]; version?: string }

// 커뮤니티 이용 규약 (가입 동의의 policy 항목에 함께 싣는다. 그 전에 가입한 계정은 커뮤니티 첫 진입 때 따로 동의). 법률 검토 전 초안
export const COMMUNITY_RULES = [
  { title: '타인에게 위해를 가하는 언행 일체 금지', body: '욕설, 성희롱, 괴롭힘, 무단 신상공개 등 타인에게 위해를 가하는 행동을 일체 금지합니다.' },
  { title: '올바른 티켓문화 준수', body: '암표, 매크로 티켓 등 부정한 방법의 티켓 매매는 엄격히 금지됩니다. 사기 의심 시 즉시 신고해주세요.' },
  { title: '규정을 위반하는 사진 업로드 금지', body: '불법 촬영물, 선정적인 사진, 타인의 신상이 담긴 사진 등을 업로드할 경우 삭제조치 될 수 있습니다.' },
  { title: '거래와 만남은 스스로의 판단입니다', body: '이용자 간의 거래나 만남에서 생긴 문제는 당사자들끼리 해결해야 합니다. 덕친소는 신고처리와 수사에 적극 협조합니다.' },
  { title: '위반 시 예고없이 제재될 수 있습니다', body: '커뮤니티 이용 규약을 어길 시 사전 예고없이 계정이 경고되거나 제재당할 수 있습니다.' },
]

export const CONSENT_VERSION = '2026-11-03'

export const CONSENT_ITEMS: ConsentItem[] = [
  { key: 'age14', label: '만 14세 이상입니다', required: true,
    body: '만 14세 미만은 이용할 수 없어요. 만 14세 미만으로 확인되면 계정이 정지될 수 있어요.' },
  { key: 'terms', label: '서비스 이용약관', required: true,
    body: '공연 일정 조회, 커뮤니티, 친구 요청, 1:1 채팅 기능의 이용 조건과 회사·이용자의 권리와 의무를 정합니다. (초안, 법률 검토 예정)' },
  { key: 'privacy', label: '개인정보 수집·이용', required: true,
    body: '덕친소는 서비스 제공에 필요한 최소한의 정보만 수집하고, 탈퇴하면 지체 없이 파기합니다.',
    table: [
      ['항목', '목적', '보관 기간'],
      ['계정 ID, 이메일(이메일·네이버·구글·Apple 회원), 로그인 방식', '로그인, 본인 계정 구분, 아이디·비밀번호 찾기', '탈퇴 시까지'],
      ['로그인 아이디(이메일 가입 회원, 암호화 저장)', '아이디 로그인', '탈퇴 시까지'],
      ['네이버·카카오 회원 식별값(암호화 저장), 네이버 연동 토큰(암호화 저장)', '간편 로그인, 탈퇴 시 연동 해제', '탈퇴 시까지'],
      ['닉네임, 소개글, 프로필·배너 사진', '커뮤니티 프로필 표시', '탈퇴 시까지'],
      ['관심 아티스트·장르, 관심 공연', '공연 추천, 덕친 추천', '탈퇴 시까지'],
      ['활동 지역(시·도, 선택)', '프로필 표시, 가까운 지역 덕친 추천', '탈퇴 또는 삭제 시까지'],
      ['게시글, 댓글, 채팅 내용·사진', '커뮤니티·채팅 제공', '탈퇴 시까지 (신고된 내용은 처리 후 1년)'],
      ['금칙어로 가려진 채팅의 원문', '신고 처리 (운영자만 열람)', '탈퇴 시까지'],
      ['문의 내용', '문의 답변', '답변 후 1년'],
      ['기기 알림 토큰', '알림 발송 (서비스 알림 동의 시)', '로그아웃·탈퇴 시까지'],
      ['비회원 임시 계정', '앱 이용', '로그아웃 즉시, 또는 마지막 접속 후 14일'],
    ] },
  { key: 'policy', label: '운영정책·커뮤니티 이용 규약', required: true, version: '2026-12-08', // 커뮤니티 규약을 합친 문안
    body: '관련 법률과 운영정책을 어기면 경고, 기능 제한, 계정 정지 또는 영구 이용 제한이 될 수 있어요. 티켓 사기·암표 거래·불법 촬영물·성희롱은 즉시 정지되며, 수사기관이 요청하면 법령에 따라 협조합니다. 커뮤니티에서는 아래 규약을 지켜 주세요.',
    list: COMMUNITY_RULES.map((r) => `${r.title}: ${r.body}`) },
  { key: 'push', label: '서비스 알림 수신 (선택)', required: false,
    body: '친구 요청·수락, 새 채팅, 내 글의 댓글, 관심 아티스트의 새 공연, 찜한 공연의 예매 오픈·공연 전날 알림을 받아요.' },
  { key: 'marketing', label: '광고성 정보 수신 (선택)', required: false,
    body: '이벤트·혜택 안내를 받아요. 설정에서 언제든 끌 수 있어요.' },
  { key: 'nightMarketing', label: '야간(21시~08시) 광고성 정보 수신 (선택)', required: false,
    body: '광고성 정보 수신에 동의한 경우에만 선택할 수 있어요.' },
]

// 동의를 기록할 때의 버전, 그 기록이 지금도 유효한지
export const versionOf = (key: string) => CONSENT_ITEMS.find((c) => c.key === key)?.version ?? CONSENT_VERSION
export const stillValid = (key: string, version: string | undefined) => version === CONSENT_VERSION || version === versionOf(key)

export const REQUIRED_KEYS = CONSENT_ITEMS.filter((c) => c.required).map((c) => c.key)
