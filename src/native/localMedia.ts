import { Capacitor } from '@capacitor/core'
import type { LocalVideoItem } from '@shared/types'
import { JsonFile } from './store'
import { newId } from './stores'
import { saf } from './saf'

export const localStore = new JsonFile<LocalVideoItem[]>('local-videos.json', [])
let flushTimer: ReturnType<typeof setTimeout> | null = null

export async function bootLocal(): Promise<void> {
  await localStore.load([])
}

export function listLocalVideos(): LocalVideoItem[] {
  return [...localStore.get()].sort((a, b) => b.addedAt - a.addedAt)
}

export async function pickLocalVideos(): Promise<{ ok: boolean; items?: LocalVideoItem[]; error?: string }> {
  const r = await saf.pickVideo()
  if (!r.ok || !r.items?.length) return { ok: false, error: r.error || '没有选择视频' }
  const cur = localStore.get()
  const out = cur.slice()
  let added = 0
  for (const it of r.items) {
    if (!it.uri) continue
    if (out.some((x) => x.uri === it.uri)) continue
    out.unshift({
      id: newId('lv'),
      uri: it.uri,
      name: it.name || '本地视频',
      size: Number(it.size) || 0,
      mime: it.mime || 'video/*',
      addedAt: Date.now(),
      position: 0,
      duration: 0
    })
    added++
  }
  localStore.set(out)
  await localStore.flush()
  return { ok: true, items: listLocalVideos() }
}

export async function removeLocalVideo(id: string): Promise<LocalVideoItem[]> {
  localStore.update((list) => list.filter((x) => x.id !== id))
  await localStore.flush()
  return listLocalVideos()
}

export async function renameLocalVideo(id: string, name: string): Promise<LocalVideoItem[]> {
  const clean = name.trim() || '本地视频'
  localStore.update((list) => list.map((x) => (x.id === id ? { ...x, name: clean } : x)))
  await localStore.flush()
  return listLocalVideos()
}

/** 写入刮削到的片名/年份/海报/简介等信息，下次打开本地视频仍能显示 */
export async function updateLocalMeta(
  id: string,
  patch: Partial<Pick<LocalVideoItem, 'scrapedTitle' | 'year' | 'poster' | 'overview' | 'rating' | 'season' | 'episode'>>
): Promise<LocalVideoItem[]> {
  localStore.update((list) => list.map((x) => (x.id === id ? { ...x, ...patch } : x)))
  await localStore.flush()
  return listLocalVideos()
}

/** 播放页定期回报进度：节流写盘 */
export function saveLocalProgress(id: string, position: number, duration: number): void {
  localStore.update((list) =>
    list.map((x) =>
      x.id === id
        ? {
            ...x,
            position: Math.max(0, Math.floor(position || 0)),
            duration: Math.max(0, Math.floor(duration || x.duration || 0))
          }
        : x
    )
  )
  if (flushTimer) return
  flushTimer = setTimeout(() => {
    flushTimer = null
    void localStore.flush()
  }, 2500)
}

export function exportLocalVideos(): LocalVideoItem[] {
  return localStore.get()
}

export async function importLocalVideos(list: unknown): Promise<number> {
  if (!Array.isArray(list)) return 0
  const cur = localStore.get()
  const map = new Map(cur.map((x) => [x.uri, x]))
  for (const raw of list) {
    const it = raw as Partial<LocalVideoItem>
    if (!it || !it.uri) continue
    if (!map.has(it.uri)) {
      map.set(it.uri, {
        id: String(it.id || newId('lv')),
        uri: String(it.uri),
        name: String(it.name || '本地视频'),
        size: Number(it.size) || 0,
        mime: String(it.mime || 'video/*'),
        addedAt: Number(it.addedAt) || Date.now(),
        position: Number(it.position) || 0,
        duration: Number(it.duration) || 0
      })
    }
  }
  localStore.set(Array.from(map.values()))
  await localStore.flush()
  return localStore.get().length
}

/** content:// 转成 WebView 能访问的本地代理 URL */
export function localPlayableUrl(uri: string): string {
  if (!uri) return ''
  try {
    // SAF 选出来的是 content://，Capacitor 要按 content 通道转，否则 WebView 当文件路径找不到
    const src = Capacitor.convertFileSrc(uri)
    return /^content:\/\//i.test(uri) ? src.replace('/_capacitor_file_/', '/_capacitor_content_/') : src
  } catch {
    return uri
  }
}