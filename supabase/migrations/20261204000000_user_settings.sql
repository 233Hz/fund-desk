-- 用户级云端配置（目前只同步基金池），供本地版“上传到云端”和静态版读取。
create table if not exists public.user_settings (
    user_id    uuid primary key default auth.uid()
               references auth.users (id) on delete cascade,
    funds      jsonb not null default '[]'::jsonb,
    updated_at timestamptz not null default now()
);

alter table public.user_settings enable row level security;

drop policy if exists "settings own select" on public.user_settings;
create policy "settings own select"
    on public.user_settings
    for select
    to authenticated
    using (auth.uid() = user_id);

drop policy if exists "settings own insert" on public.user_settings;
create policy "settings own insert"
    on public.user_settings
    for insert
    to authenticated
    with check (auth.uid() = user_id);

drop policy if exists "settings own update" on public.user_settings;
create policy "settings own update"
    on public.user_settings
    for update
    to authenticated
    using (auth.uid() = user_id)
    with check (auth.uid() = user_id);

drop policy if exists "settings own delete" on public.user_settings;
create policy "settings own delete"
    on public.user_settings
    for delete
    to authenticated
    using (auth.uid() = user_id);

revoke all on public.user_settings from anon;
grant select, insert, update, delete on public.user_settings to authenticated;
