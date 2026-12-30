import type { FavoriteItem, HistoryItem, Subscription } from '@shared/types'
import { JsonFile } from './store'
import { subsStore, libStore } from './stores'
import { saf } from './saf'
import { exportDanmakuPicks, mergeDanmakuPicks } from './danmaku'
import { normalizeBlockedCatPawSubs } from './catPawPolicy'

export interface SyncConfig {
  folderUri: string
  folderName: string
  auto: boolean
  /** 自动同步间隔（分钟） */
  interval: number
  lastAt: number
  lastResult: string
}

const DEFAULT_CFG: SyncConfig = {
  folderUri: '',
  folderName: '',
  auto: false,
  interval: 10,
  lastAt: 0,
  lastResult: ''
}

export const syncStore = new JsonFile<SyncConfig>('sync.json', DEFAULT_CFG)

export async function bootSync(): Promise<void> {
  await syncStore.load(DEFAULT_CFG)
  syncStore.set({ ...DEFAULT_CFG, ...syncStore.get() })
}

export function syncConfig(): SyncConfig {
  return syncStore.get()
}

export async function pickSyncFolder(): Promise<{ ok: boolean; error?: string; cfg?: SyncConfig }> {
  const r = await saf.pickFolder()
  if (!r.ok || !r.uri) return { ok: false, error: r.error || '没有选择文件夹' }
  const cfg: SyncConfig = {
    ...syncStore.get(),
    folderUri: r.uri,
    folderName: r.name || '同步文件夹',
    lastResult: '已连接，等待首次同步'
  }
  syncStore.set(cfg)
  await syncStore.flush()
  return { ok: true, cfg }
}

export async function setSyncConfig(patch: Partial<Pick<SyncConfig, 'auto' | 'interval' | 'folderUri' | 'folderName'>>): Promise<SyncConfig> {
  const cfg = { ...syncStore.get(), ...patch }
  syncStore.set(cfg)
  await syncStore.flush()
  return cfg
}

function mergeById<T>(
  local: T[],
  remote: T[],
  key: (x: T) => string,
  time: (x: T) => number
): T[] {
  const map = new Map<string, T>()
  for (const x of remote) map.set(key(x), x)
  for (const x of local) {
    const k = key(x)
    const old = map.get(k)
    if (!old || (time(x) || 0) >= (time(old) || 0)) map.set(k, x)
  }
  return Array.from(map.values()).sort((a, b) => time(b) - time(a))
}

export function mergeLibrary(
  local: { history: HistoryItem[]; favorites: FavoriteItem[] },
  remote: { history?: HistoryItem[]; favorites?: FavoriteItem[] }
): { history: HistoryItem[]; favorites: FavoriteItem[] } {
  return {
    history: mergeById(local.history || [], remote.history || [], (x) => `${x.siteId}:${x.vodId}`, (x) => x.updatedAt),
    favorites: mergeById(
      local.favorites || [],
      remote.favorites || [],
      (x) => `${x.siteId}:${x.vodId}`,
      (x) => x.addedAt
    )
  }
}

function mergeSubs(local: Subscription[], remote: Subscription[]): Subscription[] {
  const out = local.slice()
  for (const r of remote) {
    if (!r || !Array.isArray(r.sites)) continue
    const idx = out.findIndex((x) => (r.url && x.url === r.url) || x.id === r.id)
    if (idx < 0) {
      out.push({
        ...r,
        id: r.id || `sync-${Date.now().toString(36)}`,
        enabled: r.enabled !== false
      })
      continue
    }
    const l = out[idx]!
    const rNewer = (r.syncedAt || 0) > (l.syncedAt || 0)
    const siteMap = new Map(l.sites.map((s) => [s.id, s]))
    for (const s of rNewer ? r.sites : []) siteMap.set(s.id, s)
    const liveMap = new Map<string, { name: string; url: string }>()
    for (const g of l.live || []) liveMap.set(g.url, g)
    for (const g of r.live || []) liveMap.set(g.url, g)
    out[idx] = {
      ...l,
      ...(rNewer ? { name: r.name || l.name, sites: Array.from(siteMap.values()), syncedAt: r.syncedAt } : {}),
      live: Array.from(liveMap.values()),
      enabled: l.enabled
    }
  }
  return normalizeBlockedCatPawSubs(out)
}

let syncing = false

export async function syncNow(): Promise<{ ok: boolean; message: string; at?: number }> {
  const cfg = syncStore.get()
  if (!cfg.folderUri) return { ok: false, message: '还没有选择同步文件夹' }
  if (syncing) return { ok: false, message: '正在同步中…' }
  syncing = true
  try {
    const status = await saf.folderStatus({ uri: cfg.folderUri })
    if (!status.ok) {
      const msg = '同步文件夹授权已失效，请重新选择文件夹'
      syncStore.set({ ...cfg, lastResult: msg })
      await syncStore.flush()
      return { ok: false, message: msg }
    }

    // 1) library.json
    let lib = libStore.get()
    const rLib = await saf.readTreeText({ uri: cfg.folderUri, name: 'library.json' })
    if (rLib.ok && rLib.content) {
      try {
        const remote = JSON.parse(rLib.content) as { history?: HistoryItem[]; favorites?: FavoriteItem[] }
        lib = mergeLibrary({ history: lib.history || [], favorites: lib.favorites || [] }, remote)
      } catch {
        /* 远端文件损坏就保留本地并覆盖回去 */
      }
    }
    const libText = JSON.stringify(lib, null, 2)
    const wLib = await saf.writeTreeText({ uri: cfg.folderUri, name: 'library.json', content: libText })
    if (!wLib.ok) throw new Error(wLib.error || '写入 library.json 失败')

    // 2) subs.json
    let subs = normalizeBlockedCatPawSubs(subsStore.get())
    const rSubs = await saf.readTreeText({ uri: cfg.folderUri, name: 'subs.json' })
    if (rSubs.ok && rSubs.content) {
      try {
        const remote = JSON.parse(rSubs.content) as Subscription[]
        if (Array.isArray(remote)) subs = mergeSubs(subs, remote)
      } catch {
        /* 忽略损坏的远端订阅 */
      }
    }
    subs = normalizeBlockedCatPawSubs(subs)
    const wSubs = await saf.writeTreeText({ uri: cfg.folderUri, name: 'subs.json', content: JSON.stringify(subs, null, 2) })
    if (!wSubs.ok) throw new Error(wSubs.error || '写入 subs.json 失败')

    // 3) danmaku-pick.json
    let picks = exportDanmakuPicks()
    const rPicks = await saf.readTreeText({ uri: cfg.folderUri, name: 'danmaku-pick.json' })
    if (rPicks.ok && rPicks.content) {
      try {
        const remote = JSON.parse(rPicks.content) as Record<string, { animeId: number; animeTitle: string; at: number }>
        mergeDanmakuPicks(remote)
        picks = exportDanmakuPicks()
      } catch {
        /* 忽略损坏的弹幕映射 */
      }
    }
    const wPicks = await saf.writeTreeText({
      uri: cfg.folderUri,
      name: 'danmaku-pick.json',
      content: JSON.stringify(picks, null, 2)
    })
    if (!wPicks.ok) throw new Error(wPicks.error || '写入 danmaku-pick.json 失败')

    libStore.set(lib)
    subsStore.set(subs)
    await Promise.all([libStore.flush(), subsStore.flush()])

    const now = Date.now()
    const msg = `同步完成：${lib.favorites.length} 收藏 · ${lib.history.length} 历史 · ${subs.length} 订阅`
    syncStore.set({ ...syncStore.get(), lastAt: now, lastResult: msg })
    await syncStore.flush()
    return { ok: true, message: msg, at: now }
  } catch (e) {
    const msg = `同步失败：${(e as Error)?.message || '未知错误'}`
    syncStore.set({ ...syncStore.get(), lastResult: msg })
    await syncStore.flush()
    return { ok: false, message: msg }
  } finally {
    syncing = false
  }
}