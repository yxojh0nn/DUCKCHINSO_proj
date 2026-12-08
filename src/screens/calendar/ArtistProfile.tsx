import { Link, useParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { api } from '@/api'
import { AppHeader } from '@/components/AppHeader'
import { ConcertRow } from '@/components/ConcertRow'
import { IconCheck, IconPlus } from '@/components/icons'
import { ArtistPhoto } from '@/components/ArtistPhoto'
import { Button } from '@/components/ui/Button'
import { Empty } from '@/components/ui/Empty'
import { isPastConcert, kstDayKey } from '@/lib/date'
import { useRun } from '@/lib/actions'
import { keys, useArtists, useConcerts, useMe, useMembership } from '@/lib/queries'
import { toast } from '@/store/ui'


// 아티스트 프로필: 사진·이름, 관심 아티스트 등록/해제, 다가오는 공연 (공연이 없어도 열린다)
export default function ArtistProfile() {
  const { id = '' } = useParams()
  const qc = useQueryClient()
  const artists = useArtists()
  const concerts = useConcerts().data ?? []
  const me = useMe().data
  const { m, member } = useMembership()
  const { busy, run } = useRun()
  const a = artists.data?.find((x) => x.id === id)

  if (artists.isLoading) return <AppHeader back />
  if (!a) return (<><AppHeader back /><Empty title="아티스트를 찾을 수 없어요" /></>)

  const mine = me?.artistIds ?? []
  const on = mine.includes(a.id)
  const full = !on && mine.length >= m.maxArtists
  const toggle = () => run(async () => {
    await api.setMyArtists(on ? mine.filter((x) => x !== a.id) : [...mine, a.id])
    await Promise.all([qc.invalidateQueries({ queryKey: keys.me }), qc.invalidateQueries({ queryKey: keys.recommend })])
    toast(on ? '관심 아티스트에서 뺐어요' : '관심 아티스트로 담았어요. 캘린더 \'내 아티스트\'에 공연이 모여요.')
  })

  const today = kstDayKey(Date.now())
  const theirs = concerts.filter((c) => c.artistIds.includes(a.id))
  const upcoming = theirs.filter((c) => !isPastConcert(c))
    .map((c) => ({ c, next: c.schedules.map(kstDayKey).find((d) => d >= today) ?? '' }))
    .sort((x, y) => x.next.localeCompare(y.next)).map((x) => x.c)
  const sub = [a.nameJa, a.nameEn].filter((s) => s && s !== a.name).join(' · ')

  return (
    <div className="pb-[max(24px,env(safe-area-inset-bottom))]">
      <AppHeader back />
      <section className="flex flex-col items-center px-5 pt-2 text-center">
        <ArtistPhoto artist={a} size={112} />
        <h1 className="mt-4 t-title">{a.name}</h1>
        {sub && <p className="mt-1 t-sub text-graphite">{sub}</p>}
        <Button className="mt-4" size="sm" variant={on ? 'secondary' : 'primary'} disabled={busy || full} onClick={toggle} aria-pressed={on}>
          {on ? <IconCheck size={16} /> : <IconPlus size={16} />}{on ? '관심 아티스트' : '관심 아티스트 등록'}
        </Button>
        {full && (
          <p className="mt-2 t-sub text-graphite">
            관심 아티스트는 {m.maxArtists}명까지 담을 수 있어요.{' '}
            {!member && !me?.isGuest
              ? <Link to="/membership" className="font-semibold text-ink underline underline-offset-4">멤버십이면 더 담을 수 있어요</Link>
              : <Link to="/my/info/prefs" className="font-semibold text-ink underline underline-offset-4">관심 아티스트 정리하기</Link>}
          </p>
        )}
      </section>

      <h2 className="mt-8 border-t border-hairline px-5 pb-1 pt-4 t-sub font-semibold text-graphite">다가오는 공연 {upcoming.length}개</h2>
      {upcoming.length ? <ul>{upcoming.map((c) => <ConcertRow key={c.id} concert={c} favorite={me?.favoriteIds.includes(c.id)} />)}</ul>
        : <p className="px-5 py-4 t-sub text-graphite">{on ? '예정된 공연이 없어요. 새 공연이 등록되면 알려 드려요.' : '예정된 공연이 없어요. 관심 아티스트로 담아 두면 새 공연이 등록될 때 알려 드려요.'}</p>}
      {theirs.length > upcoming.length && <p className="px-5 pt-2 t-cap text-graphite">지난 공연 {theirs.length - upcoming.length}개는 캘린더 '지난 공연'에서 볼 수 있어요.</p>}
    </div>
  )
}
