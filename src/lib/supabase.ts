import { createClient } from '@supabase/supabase-js'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

// 存檔表名稱。Take Fire 與 NewWorld 可以共用同一個 Supabase 專案，
// 各自寫自己的表，存檔才不會混在一起（建表語法見 supabase/takefire_saves.sql）。
export const SAVES_TABLE: string = import.meta.env.VITE_SAVES_TABLE || 'takefire_saves'

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey)

export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey)
  : null

// 存檔槽「清單」項目：不含 save_data。
// 列清單只需要顯示名稱與時間，整包存檔另由 loadFromCloud 單獨取得。
export type SaveSlot = {
  id: string
  slot_name: string
  schema_version: number
  updated_at: string
}
