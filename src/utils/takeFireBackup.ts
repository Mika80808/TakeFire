/**
 * 匯入 Take Fire 官網的備份檔，把 Story Mode 的章節摘要變成遊戲的長期記憶（日記）。
 *
 * 官網（另一個專案，不在這裡改）把資料存在瀏覽器裡，「匯出全部」會給一個備份檔：
 *   - 新版：zip，裡面的 manifest.json 放所有文字資料；圖片與 MP3 另存成檔案（我們用不到）
 *   - 舊版：單一 .json，內容就是 manifest 本身
 *
 * manifest 的形狀（只列我們讀的部分）：
 *   {
 *     app: 'take_fire', version: 3, exportedAt,
 *     localStorage: {
 *       tak_fire_v2: '<JSON 字串>' → { folders: [{ id, name, parentId, createdAt, notes: [...] }], ... }
 *     }
 *   }
 * 資料夾＝章節，資料夾筆記＝章節摘要：{ id, title, body, date, endDate, cat }
 * cat：life 生活／date 約會／work 工作／plot 劇情。
 *
 * 轉成日記的規則：
 *   - 每篇筆記一篇日記，觸發詞是筆記標題與章節名稱（對話提到才注入，不會一次塞爆）
 *   - 另外一篇「故事年表」，沒有觸發詞＝勾選後永遠注入，讓 GM 隨時知道整條故事線
 *   - 每篇帶 importKey；重複匯入同一份（或更新過的）備份只會更新內容，不會重複新增，
 *     也不會動到玩家自己調過的啟用狀態與觸發詞
 */
import type { DiaryEntry } from '../types'

export interface TakeFireNote {
  id: string
  title: string
  body: string
  date: string
  endDate: string
  cat: string
}

export interface TakeFireChapter {
  id: string
  name: string
  /** 子章節顯示成「母章節／子章節」 */
  label: string
  parentId: string | null
  notes: TakeFireNote[]
}

export interface ParsedTakeFireBackup {
  chapters: TakeFireChapter[]
  exportedAt?: string
  errors: string[]
}

/** 尚未配 id 的日記（合併時才配） */
export type IncomingDiary = Omit<DiaryEntry, 'id'> & { importKey: string }

export const TIMELINE_IMPORT_KEY = 'takefire:timeline'
/** 年表永遠注入，太長會吃掉其他設定的空間；超過就只留最近的章節 */
export const TIMELINE_MAX_CHARS = 3000

const CAT_LABEL: Record<string, string> = {
  life: '生活',
  date: '約會',
  work: '工作',
  plot: '劇情',
}

/* ══════════════════════════════════════════════════════════
   讀檔：zip 或 json → manifest 物件
══════════════════════════════════════════════════════════ */

const SIG_LOCAL = 0x04034b50
const SIG_CENTRAL = 0x02014b50
const SIG_END = 0x06054b50
const MANIFEST = 'manifest.json'

async function sliceBuf(file: Blob, start: number, end: number): Promise<ArrayBuffer> {
  return file.slice(start, end).arrayBuffer()
}

async function isZip(file: Blob): Promise<boolean> {
  if (file.size < 4) return false
  const v = new DataView(await sliceBuf(file, 0, 4))
  const sig = v.getUint32(0, true)
  return sig === SIG_LOCAL || sig === SIG_END
}

async function inflateRaw(data: ArrayBuffer): Promise<ArrayBuffer> {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('這個 zip 被重新壓縮過，瀏覽器無法解開；請直接用官網匯出的原始備份檔')
  }
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return new Response(stream).arrayBuffer()
}

/**
 * 只讀 zip 裡的 manifest.json。依檔案結構分段讀取，不把整個備份（可能含很多 MP3）載入記憶體，
 * 手機上也撐得住。
 */
async function readZipManifest(file: Blob): Promise<string> {
  const tailLen = Math.min(file.size, 22 + 0xffff)
  const tailBuf = await sliceBuf(file, file.size - tailLen, file.size)
  const tail = new DataView(tailBuf)
  let end = -1
  for (let i = tailLen - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === SIG_END) { end = i; break }
  }
  if (end < 0) throw new Error('zip 檔損毀：找不到結尾紀錄')

  const count = tail.getUint16(end + 10, true)
  const cdSize = tail.getUint32(end + 12, true)
  const cdOffset = tail.getUint32(end + 16, true)
  const cdBuf = await sliceBuf(file, cdOffset, cdOffset + cdSize)
  const cd = new DataView(cdBuf)
  const dec = new TextDecoder()

  let p = 0
  for (let i = 0; i < count; i++) {
    if (p + 46 > cdSize || cd.getUint32(p, true) !== SIG_CENTRAL) throw new Error('zip 檔損毀：目錄讀不懂')
    const method = cd.getUint16(p + 10, true)
    const compSize = cd.getUint32(p + 20, true)
    const nameLen = cd.getUint16(p + 28, true)
    const extraLen = cd.getUint16(p + 30, true)
    const commentLen = cd.getUint16(p + 32, true)
    const localOffset = cd.getUint32(p + 42, true)
    const name = dec.decode(new Uint8Array(cdBuf, p + 46, nameLen))
    p += 46 + nameLen + extraLen + commentLen
    if (name !== MANIFEST) continue

    const h = new DataView(await sliceBuf(file, localOffset, localOffset + 30))
    if (h.getUint32(0, true) !== SIG_LOCAL) throw new Error('zip 檔損毀：manifest.json 讀不到')
    const start = localOffset + 30 + h.getUint16(26, true) + h.getUint16(28, true)
    let data = await sliceBuf(file, start, start + compSize)
    if (method === 8) data = await inflateRaw(data)
    else if (method !== 0) throw new Error('zip 用了不支援的壓縮方式')
    return dec.decode(data)
  }
  throw new Error('這個 zip 裡沒有 manifest.json，看起來不是官網的備份檔')
}

/** 讀官網備份檔（zip 或舊版 json），回傳 manifest 物件；讀不懂就丟出帶中文說明的錯誤 */
export async function readTakeFireBackupFile(file: Blob): Promise<unknown> {
  if (file.size === 0) throw new Error('檔案是空的')
  let text = (await isZip(file)) ? await readZipManifest(file) : await file.text()
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('檔案內容讀不懂，請確認是官網「匯出全部」產生的備份檔')
  }
}

/* ══════════════════════════════════════════════════════════
   解析：manifest → 章節與摘要
══════════════════════════════════════════════════════════ */

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')

function parseNote(raw: unknown, index: number): TakeFireNote | null {
  if (!isObj(raw)) return null
  const title = str(raw.title).trim()
  // 官網目前用 body；保險起見也接受 content / text
  const body = str(raw.body ?? raw.content ?? raw.text).trim()
  if (!title && !body) return null
  return {
    id: str(raw.id) || `#${index}`,
    title,
    body,
    date: str(raw.date).trim(),
    endDate: str(raw.endDate).trim(),
    cat: str(raw.cat) || 'life',
  }
}

export function parseTakeFireBackup(payload: unknown): ParsedTakeFireBackup {
  const errors: string[] = []
  const fail = (msg: string): ParsedTakeFireBackup => ({ chapters: [], errors: [msg] })

  if (!isObj(payload)) return fail('檔案內容不是官網的備份格式')
  const ls = payload.localStorage
  if (!isObj(ls) || ls.tak_fire_v2 == null) {
    return fail(payload.app === 'take_fire'
      ? '備份裡沒有故事資料（官網那邊可能還沒有任何章節）'
      : '這不是 Take Fire 官網的備份檔')
  }

  let story: unknown = ls.tak_fire_v2
  if (typeof story === 'string') {
    try { story = JSON.parse(story) } catch { return fail('備份裡的故事資料損毀，讀不出來') }
  }
  const rawFolders: unknown = isObj(story) ? story.folders : null
  if (!Array.isArray(rawFolders)) return fail('備份裡找不到章節資料夾')

  type RawFolder = { id: string; name: string; parentId: string | null; createdAt: number; order: number; notes: TakeFireNote[] }
  const folders: RawFolder[] = []
  rawFolders.forEach((f: unknown, i: number) => {
    if (!isObj(f)) return
    const id = str(f.id)
    if (!id) { errors.push(`第 ${i + 1} 個資料夾沒有 id，略過`); return }
    const rawNotes: unknown = f.notes
    const createdAt: unknown = f.createdAt
    const notes = (Array.isArray(rawNotes) ? rawNotes : [])
      .map((n: unknown, j: number) => parseNote(n, j))
      .filter((n: TakeFireNote | null): n is TakeFireNote => n !== null)
    folders.push({
      id,
      name: str(f.name).trim() || '未命名章節',
      parentId: str(f.parentId) || null,
      createdAt: typeof createdAt === 'number' ? createdAt : i,
      order: i,
      notes,
    })
  })

  // 排序同官網匯出：母資料夾依建立順序，子資料夾緊接在母資料夾後面
  const byId = new Map(folders.map(f => [f.id, f]))
  const sortKey = (a: RawFolder, b: RawFolder) => a.createdAt - b.createdAt || a.order - b.order
  const tops = folders.filter(f => !f.parentId || !byId.has(f.parentId)).sort(sortKey)
  const chapters: TakeFireChapter[] = []
  for (const top of tops) {
    chapters.push({ id: top.id, name: top.name, label: top.name, parentId: null, notes: top.notes })
    folders
      .filter(c => c.parentId === top.id && c.id !== top.id)
      .sort(sortKey)
      .forEach(c => chapters.push({
        id: c.id, name: c.name, label: `${top.name}／${c.name}`, parentId: top.id, notes: c.notes,
      }))
  }

  return { chapters, exportedAt: str(payload.exportedAt) || undefined, errors }
}

/* ══════════════════════════════════════════════════════════
   轉換：章節 → 日記
══════════════════════════════════════════════════════════ */

function dateRange(date: string, endDate: string): string {
  if (date && endDate && endDate !== date) return `${date}～${endDate}`
  return date || endDate
}

function chapterRange(ch: TakeFireChapter): string {
  const starts = ch.notes.map(n => n.date).filter(Boolean).sort()
  const ends = ch.notes.map(n => n.endDate || n.date).filter(Boolean).sort()
  return dateRange(starts[0] ?? '', ends[ends.length - 1] ?? '')
}

const keywordOk = (k: string) => k.length >= 2

function noteToDiary(ch: TakeFireChapter, note: TakeFireNote): IncomingDiary {
  const title = note.title || ch.name
  const tags = [dateRange(note.date, note.endDate), CAT_LABEL[note.cat] ?? '', ch.label].filter(Boolean)
  const head = `【${tags.join('｜')}】${title}`
  const keywords = [...new Set([note.title, ch.name].filter(keywordOk))]
  return {
    importKey: `takefire:${ch.id}:${note.id}`,
    title,
    text: note.body ? `${head}\n${note.body}` : head,
    isActive: true,
    keywords,
    source: 'imported',
  }
}

function buildTimeline(chapters: TakeFireChapter[]): IncomingDiary | null {
  const lines = chapters
    .filter(ch => ch.notes.length > 0)
    .map(ch => {
      const range = chapterRange(ch)
      const titles = ch.notes.map(n => n.title).filter(Boolean)
      return `${range ? `${range} ` : ''}${ch.label}${titles.length ? `：${titles.join('、')}` : ''}`
    })
  if (lines.length === 0) return null

  const head = '至今的故事章節（依時間先後）：'
  let kept = lines
  let dropped = false
  while (kept.length > 1 && [head, ...kept].join('\n').length > TIMELINE_MAX_CHARS) {
    kept = kept.slice(1)
    dropped = true
  }
  const body = [head, ...(dropped ? ['（更早的章節略，詳見各篇日記）'] : []), ...kept].join('\n')
  return {
    importKey: TIMELINE_IMPORT_KEY,
    title: '故事年表（官網匯入）',
    text: body,
    isActive: true,
    keywords: [],
    source: 'imported',
  }
}

/** 年表一篇在最前，接著依章節順序每篇摘要一篇 */
export function buildTakeFireDiaryEntries(chapters: TakeFireChapter[]): IncomingDiary[] {
  const timeline = buildTimeline(chapters)
  const notes = chapters.flatMap(ch => ch.notes.map(n => noteToDiary(ch, n)))
  return timeline ? [timeline, ...notes] : notes
}

/* ══════════════════════════════════════════════════════════
   合併：寫進現有日記
══════════════════════════════════════════════════════════ */

export interface MergeTakeFireResult {
  entries: DiaryEntry[]
  added: number
  updated: number
  unchanged: number
}

/**
 * 同一個 importKey 已存在 → 只更新標題與內文（官網那邊改過摘要時跟上），
 * 啟用狀態與觸發詞保留玩家自己的設定。沒有的才新增，接在現有日記後面。
 * 官網刪掉的章節這裡不會跟著刪，避免一次匯入把遊戲裡的記憶清掉。
 */
export function mergeTakeFireDiary(
  existing: DiaryEntry[],
  incoming: IncomingDiary[],
  now: number = Date.now(),
): MergeTakeFireResult {
  const indexByKey = new Map<string, number>()
  existing.forEach((e, i) => { if (e.importKey) indexByKey.set(e.importKey, i) })

  let nextId = Math.max(now, ...existing.map(e => e.id + 1))
  const entries = existing.slice()
  const additions: DiaryEntry[] = []
  let added = 0
  let updated = 0
  let unchanged = 0

  for (const inc of incoming) {
    const idx = indexByKey.get(inc.importKey)
    if (idx === undefined) {
      additions.push({ ...inc, id: nextId++ })
      indexByKey.set(inc.importKey, -1) // 同一份檔案裡重複的 key 只收第一篇
      added++
      continue
    }
    if (idx < 0) continue
    const cur = entries[idx]
    if (cur.title === inc.title && cur.text === inc.text) { unchanged++; continue }
    entries[idx] = { ...cur, title: inc.title, text: inc.text }
    updated++
  }

  return { entries: [...entries, ...additions], added, updated, unchanged }
}
