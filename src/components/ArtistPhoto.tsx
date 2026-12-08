import type { Artist } from '@/api'
import { Avatar } from './ui/Avatar'

// 아티스트 사진 (검색 결과·프로필이 같이 쓴다)
// shortcut: Apple Music API 연동 전이라 이름 첫 글자 더미. 연동 때 Artist 에 imageUrl 을 받아 여기서 Avatar url 로 넘긴다
export function ArtistPhoto({ artist, size }: { artist: Pick<Artist, 'name'>; size: number }) {
  return <Avatar url={null} name={artist.name} size={size} />
}
