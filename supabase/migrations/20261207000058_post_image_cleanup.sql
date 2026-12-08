-- 글을 지우면 사진 파일도 지운다 (2026-12-07)
--   글 사진은 공개 버킷 public-media/{작성자}/posts/ 에 있어, 글 행만 지우면 사진이 URL 로 계속 열렸다 (운영자가 지운 글도)
--   본인 삭제: 앱이 지운 글의 image_urls 로 파일을 지운다 (자기 폴더 삭제 정책은 이미 있음)
--   운영자 삭제: admin_delete_post 가 지울 사진 URL 을 돌려주고 앱이 지운다 (채팅 메시지 삭제가 image_path 를 돌려주는 것과 같은 방식)

drop function public.admin_delete_post(uuid, text);
create function public.admin_delete_post(post uuid, reason text) returns text[]
language plpgsql security definer set search_path = '' as $$
declare
  author uuid;
  ttl text;
  imgs text[];
  why text := btrim(reason);
begin
  perform public.require_admin();
  if coalesce(why, '') = '' then raise exception 'bad_request'; end if;
  update public.reports set status = 'resolved', resolved_at = now(), resolved_by = auth.uid()
   where status = 'open' and post_id = post;
  delete from public.posts p where p.id = post returning p.author_id, p.title, p.image_urls into author, ttl, imgs;
  if author is null then raise exception 'not_found'; end if;
  perform public.notify_support(author, '운영정책 위반으로 글이 삭제됐어요. 글: ' || ttl || ' / 사유: ' || why);
  -- 작성자 자신의 글 사진만 (image_urls 에 남의 사진 URL 을 넣은 글로 운영자가 남의 파일을 지우게 하지 않게)
  return coalesce((select array_agg(u) from unnest(imgs) u where u like '%/object/public/public-media/' || author || '/posts/%'), '{}');
end $$;
revoke execute on function public.admin_delete_post(uuid, text) from public, anon;
grant execute on function public.admin_delete_post(uuid, text) to authenticated;

-- 운영자는 글 사진(public-media/*/posts/*)만 지울 수 있다. 삭제는 대상을 먼저 조회하므로 읽기 정책도 함께
create policy "public media admin read posts" on storage.objects for select to authenticated
  using (bucket_id = 'public-media' and (storage.foldername(name))[2] = 'posts' and public.is_admin());
create policy "public media admin delete posts" on storage.objects for delete to authenticated
  using (bucket_id = 'public-media' and (storage.foldername(name))[2] = 'posts' and public.is_admin());
