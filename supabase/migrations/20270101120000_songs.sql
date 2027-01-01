-- 許可したメールアドレスの本人だけが、自分の曲を読み書きできる
create schema if not exists private;
create table private.members (email text primary key);
alter table private.members enable row level security;
create function private.is_member() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.members m where m.email = lower((select auth.jwt()) ->> 'email'));
$$;
revoke all on function private.is_member() from public;
grant usage on schema private to authenticated;
grant execute on function private.is_member() to authenticated;

create table public.songs (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  id text not null check (length(id) between 1 and 40),
  data jsonb not null default '{}' check (pg_column_size(data) < 20000),
  updated bigint not null,
  deleted boolean not null default false,
  primary key (user_id, id)
);
alter table public.songs enable row level security;
revoke all on public.songs from anon, authenticated;
grant select, insert, update, delete on public.songs to authenticated;
create policy "own songs" on public.songs for all to authenticated
  using (user_id = (select auth.uid()) and (select private.is_member()))
  with check (user_id = (select auth.uid()) and (select private.is_member()));

insert into storage.buckets (id, name, public, file_size_limit) values ('songs', 'songs', false, 52428800);
create policy "own files read" on storage.objects for select to authenticated
  using (bucket_id = 'songs' and (storage.foldername(name))[1] = (select auth.uid())::text and (select private.is_member()));
create policy "own files add" on storage.objects for insert to authenticated
  with check (bucket_id = 'songs' and (storage.foldername(name))[1] = (select auth.uid())::text and (select private.is_member()));
create policy "own files delete" on storage.objects for delete to authenticated
  using (bucket_id = 'songs' and (storage.foldername(name))[1] = (select auth.uid())::text and (select private.is_member()));
