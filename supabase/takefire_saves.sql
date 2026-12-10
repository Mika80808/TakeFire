-- Take Fire 的存檔表
-- 在 Supabase 後台 → SQL Editor 貼上整段執行一次即可。
--
-- 做法：照抄 NewWorld 的 saves 表結構（欄位、預設值、唯一鍵都一樣），
-- 再補上「每個人只能讀寫自己的存檔」的規則。
-- 前提：這個 Supabase 專案裡已經有 NewWorld 的 public.saves 表。

create table if not exists public.takefire_saves (like public.saves including all);

alter table public.takefire_saves enable row level security;

create policy "takefire_saves_select_own" on public.takefire_saves
  for select using (auth.uid() = user_id);

create policy "takefire_saves_insert_own" on public.takefire_saves
  for insert with check (auth.uid() = user_id);

create policy "takefire_saves_update_own" on public.takefire_saves
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

create policy "takefire_saves_delete_own" on public.takefire_saves
  for delete using (auth.uid() = user_id);
