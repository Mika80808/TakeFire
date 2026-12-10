import { describe, it, expect } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import {
  readTakeFireBackupFile, parseTakeFireBackup, buildTakeFireDiaryEntries, mergeTakeFireDiary,
  TIMELINE_IMPORT_KEY, TIMELINE_MAX_CHARS, TakeFireChapter,
} from '../takeFireBackup';
import { DiaryEntry } from '../../types';

/* ── 測試資料：全部是假資料，形狀照官網 core.js 的 exportAllData ── */

const folder = (over: Record<string, unknown> = {}) => ({
  id: 'f1', name: '第一章', parentId: null as string | null, createdAt: 100,
  msgIds: [] as string[], notes: [] as unknown[], ...over,
});

const note = (over: Record<string, unknown> = {}) => ({
  id: 'n1', title: '初次排練', body: '四個人第一次在倉庫排練。', date: '2026-01-05', endDate: '', cat: 'work', ...over,
});

const manifest = (folders: unknown[], extra: Record<string, unknown> = {}) => ({
  app: 'take_fire',
  version: 3,
  exportedAt: '2026-12-01T00:00:00.000Z',
  localStorage: { tak_fire_v2: JSON.stringify({ folders, songs: [] }), tak_fire_v2_sys: null as string | null },
  idb: { messages: [] as unknown[] },
  ...extra,
});

/** 照官網的寫法組一個 zip（STORE 或 DEFLATE），前面放一個假的媒體檔 */
function buildZip(files: { name: string; data: Uint8Array }[], deflate = false): Uint8Array {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const body = deflate ? new Uint8Array(deflateRawSync(f.data)) : f.data;
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(8, deflate ? 8 : 0, true);
    lh.setUint32(18, body.length, true);
    lh.setUint32(22, f.data.length, true);
    lh.setUint16(26, name.length, true);
    const local = new Uint8Array([...new Uint8Array(lh.buffer), ...name, ...body]);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(10, deflate ? 8 : 0, true);
    ch.setUint32(20, body.length, true);
    ch.setUint32(24, f.data.length, true);
    ch.setUint16(28, name.length, true);
    ch.setUint32(42, offset, true);
    centrals.push(new Uint8Array([...new Uint8Array(ch.buffer), ...name]));
    locals.push(local);
    offset += local.length;
  }
  const cdSize = centrals.reduce((n, c) => n + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  const parts = [...locals, ...centrals, new Uint8Array(end.buffer)];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let p = 0;
  for (const part of parts) { out.set(part, p); p += part.length; }
  return out;
}

const zipBlob = (payload: unknown, deflate = false) => new Blob([buildZip([
  { name: 'media/song_mp3s/0.mp3', data: new Uint8Array([1, 2, 3, 4, 5]) },
  { name: 'manifest.json', data: new TextEncoder().encode(JSON.stringify(payload)) },
], deflate)]);

const diary = (over: Partial<DiaryEntry> = {}): DiaryEntry => ({
  id: 1, title: '自己寫的', text: '內容', isActive: true, keywords: [], ...over,
});

/* ── 讀檔 ── */

describe('readTakeFireBackupFile', () => {
  it('從官網的 zip 備份裡讀出 manifest', async () => {
    const payload = manifest([folder({ notes: [note()] })]);
    expect(await readTakeFireBackupFile(zipBlob(payload))).toEqual(payload);
  });

  it('被重新壓縮過（DEFLATE）的 zip 也讀得出來', async () => {
    const payload = manifest([folder({ notes: [note()] })]);
    expect(await readTakeFireBackupFile(zipBlob(payload, true))).toEqual(payload);
  });

  it('舊版 .json 備份（含 BOM）直接讀', async () => {
    const payload = manifest([folder()]);
    const file = new Blob(['﻿' + JSON.stringify(payload)]);
    expect(await readTakeFireBackupFile(file)).toEqual(payload);
  });

  it('空檔案、亂碼、沒有 manifest 的 zip 都給出中文說明', async () => {
    await expect(readTakeFireBackupFile(new Blob([]))).rejects.toThrow('空的');
    await expect(readTakeFireBackupFile(new Blob(['not json']))).rejects.toThrow('讀不懂');
    const noManifest = new Blob([buildZip([{ name: 'a.txt', data: new Uint8Array([65]) }])]);
    await expect(readTakeFireBackupFile(noManifest)).rejects.toThrow('manifest.json');
  });
});

/* ── 解析 ── */

describe('parseTakeFireBackup', () => {
  it('不是官網備份就回報原因', () => {
    expect(parseTakeFireBackup(null).errors[0]).toMatch('不是');
    expect(parseTakeFireBackup({ foo: 1 }).errors[0]).toMatch('不是 Take Fire');
    expect(parseTakeFireBackup({ app: 'take_fire', localStorage: {} }).errors[0]).toMatch('沒有故事資料');
    expect(parseTakeFireBackup({ localStorage: { tak_fire_v2: '{壞掉' } }).errors[0]).toMatch('損毀');
  });

  it('依建立順序排章節，子章節緊接在母章節後面並標成「母／子」', () => {
    const { chapters } = parseTakeFireBackup(manifest([
      folder({ id: 'b', name: '第二章', createdAt: 200 }),
      folder({ id: 'a-2', name: '後台', parentId: 'a', createdAt: 160 }),
      folder({ id: 'a', name: '第一章', createdAt: 100 }),
      folder({ id: 'a-1', name: '巡演', parentId: 'a', createdAt: 150 }),
    ]));
    expect(chapters.map(c => c.label)).toEqual(['第一章', '第一章／巡演', '第一章／後台', '第二章']);
  });

  it('母資料夾不見的子資料夾升為最上層，不會消失', () => {
    const { chapters } = parseTakeFireBackup(manifest([folder({ id: 'x', name: '孤兒', parentId: 'gone' })]));
    expect(chapters.map(c => c.label)).toEqual(['孤兒']);
  });

  it('筆記標題與內文都空的略過；接受物件形式的 tak_fire_v2', () => {
    const { chapters } = parseTakeFireBackup({
      localStorage: { tak_fire_v2: { folders: [folder({ notes: [note(), note({ id: 'n2', title: '', body: '  ' })] })] } },
    });
    expect(chapters[0].notes).toHaveLength(1);
  });
});

/* ── 轉換 ── */

const chapter = (over: Partial<TakeFireChapter> = {}): TakeFireChapter => ({
  id: 'f1', name: '第一章', label: '第一章', parentId: null,
  notes: [{ id: 'n1', title: '初次排練', body: '四個人第一次排練。', date: '2026-01-05', endDate: '2026-01-07', cat: 'work' }],
  ...over,
});

describe('buildTakeFireDiaryEntries', () => {
  it('年表一篇在最前、沒有觸發詞；每篇摘要一篇，觸發詞是標題與章節名', () => {
    const entries = buildTakeFireDiaryEntries([chapter()]);
    expect(entries).toHaveLength(2);
    expect(entries[0].importKey).toBe(TIMELINE_IMPORT_KEY);
    expect(entries[0].keywords).toEqual([]);
    expect(entries[0].text).toContain('2026-01-05～2026-01-07 第一章：初次排練');
    expect(entries[1]).toMatchObject({
      importKey: 'takefire:f1:n1',
      title: '初次排練',
      keywords: ['初次排練', '第一章'],
      isActive: true,
      source: 'imported',
    });
    expect(entries[1].text).toBe('【2026-01-05～2026-01-07｜工作｜第一章】初次排練\n四個人第一次排練。');
  });

  it('沒有標題的筆記用章節名當標題；一個字的詞不當觸發詞', () => {
    const [, e] = buildTakeFireDiaryEntries([chapter({
      name: '夏', label: '夏',
      notes: [{ id: 'n1', title: '', body: '海邊。', date: '', endDate: '', cat: 'date' }],
    })]);
    expect(e.title).toBe('夏');
    expect(e.keywords).toEqual([]);
    expect(e.text).toBe('【約會｜夏】夏\n海邊。');
  });

  it('年表太長時只留最近的章節', () => {
    const many = Array.from({ length: 200 }, (_, i) => chapter({
      id: `f${i}`, name: `第${i}章`, label: `第${i}章`,
      notes: [{ id: 'n', title: '一段很長很長的章節標題'.repeat(2), body: '', date: '2026-01-01', endDate: '', cat: 'life' }],
    }));
    const [timeline] = buildTakeFireDiaryEntries(many);
    expect(timeline.text.length).toBeLessThanOrEqual(TIMELINE_MAX_CHARS + 40);
    expect(timeline.text).toContain('更早的章節略');
    expect(timeline.text).toContain('第199章');
    expect(timeline.text).not.toContain('第0章：');
  });

  it('沒有任何摘要就什麼都不產生', () => {
    expect(buildTakeFireDiaryEntries([chapter({ notes: [] })])).toEqual([]);
  });
});

/* ── 合併 ── */

describe('mergeTakeFireDiary', () => {
  const incoming = buildTakeFireDiaryEntries([chapter()]);

  it('新的接在現有日記後面，id 不跟現有的撞', () => {
    const r = mergeTakeFireDiary([diary({ id: 5000 })], incoming, 1000);
    expect(r.added).toBe(2);
    expect(r.entries.map(e => e.id)).toEqual([5000, 5001, 5002]);
    expect(r.entries[0].title).toBe('自己寫的');
  });

  it('重複匯入同一份：不新增、不改動', () => {
    const first = mergeTakeFireDiary([], incoming, 1000).entries;
    const again = mergeTakeFireDiary(first, incoming, 2000);
    expect(again).toMatchObject({ added: 0, updated: 0, unchanged: 2 });
    expect(again.entries).toEqual(first);
  });

  it('官網改過摘要：更新內文，保留玩家自己調的啟用狀態與觸發詞', () => {
    const first = mergeTakeFireDiary([], incoming, 1000).entries
      .map(e => e.importKey === 'takefire:f1:n1' ? { ...e, isActive: false, keywords: ['倉庫'] } : e);
    const edited = buildTakeFireDiaryEntries([chapter({
      notes: [{ ...chapter().notes[0], body: '改寫後的摘要。' }],
    })]);
    const r = mergeTakeFireDiary(first, edited, 2000);
    expect(r).toMatchObject({ added: 0, updated: 1, unchanged: 1 });
    const e = r.entries.find(x => x.importKey === 'takefire:f1:n1')!;
    expect(e.text).toContain('改寫後的摘要。');
    expect(e.isActive).toBe(false);
    expect(e.keywords).toEqual(['倉庫']);
  });

  it('同一份檔案裡重複的 key 只收一篇', () => {
    const r = mergeTakeFireDiary([], [incoming[1], incoming[1]], 1000);
    expect(r.added).toBe(1);
    expect(r.entries).toHaveLength(1);
  });
});
