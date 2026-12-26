import { Capacitor, registerPlugin } from '@capacitor/core'
import type { FollowItem, HistoryItem, VodDetail } from '@shared/types'
import { activeSites, detail } from './service'
import { followTombStore, followsStore, getSettings, libStore, settingsStore } from './stores'
import { notifyLocalProgressChange } from './progressSync'

/** 原生侧：后台 JobScheduler 检查 + 通知权限/通知栏 */
interface FollowNativeApi {
  sync(options: { enabled: boolean; intervalMinutes: number }): Promise<{ ok: boolean; scheduled?: boolean }>
  status(): Promise<{ permitted: boolean; scheduled: boolean }>
  requestPermission(): Promise<{ permitted: boolean }>
  openSettings(): Promise<void>
}

const FollowNative = registerPlugin<FollowNativeApi>('Follow')

export interface FollowInput {
  siteId: string
  siteName: string
  vodId: string
  name: string
  pic: string
  remarks: string
  typeName: string
  api?: string
  latestCount: number
}

export interface FollowResult {
  ok: boolean
  error?: string
  existed?: boolean
  follows?: FollowItem[]
}

function normName(s: string): string {
  return (s || '').trim().toLowerCase().replace(/\s+/g, '')
}

/** 只追剧集 / 动漫 / 综艺等连续更新的内容；电影默认不参与追更 */
export function isFollowable(typeName: string, epCount: number): boolean {
  if (epCount > 1) return true
  const t = typeName || ''
  if (/电影|片$/.test(t)) return false
  return /剧|动漫|动画|番|综艺|纪录|记录/.test(t)
}

function remarkNumber(remarks: string): number {
  const m = /(?:更新至|全)\s*第?\s*(\d+)|第\s*(\d+)\s*集/.exec(remarks || '')
  if (!m) return 0
  return Number(m[1] || m[2] || 0) || 0
}

export function episodeCount(d: VodDetail | null | undefined, remarks = ''): number {
  let count = 0
  for (const line of d?.lines ?? []) {
    if (Array.isArray(line?.episodes) && line.episodes.length > count) count = line.episodes.length
  }
  const rn = remarkNumber(remarks || d?.remarks || '')
  return Math.max(count, rn)
}

function maxWatched(history: HistoryItem[], f: FollowItem, d?: VodDetail | null): number {
  let max = 0
  for (const h of history) {
    const sameVod = h.siteId === f.siteId && h.vodId === f.vodId
    const sameAlt = !!d && h.siteId === d.siteId && h.vodId === d.vodId
    if ((sameVod || sameAlt) && h.epIndex >= 0 && h.epIndex + 1 > max) max = h.epIndex + 1
  }
  return max
}

function sortFollows(list: FollowItem[]): FollowItem[] {
  return [...list].sort((a, b) => {
    const au = a.latestCount > (a.readCount ?? 0) ? 1 : 0
    const bu = b.latestCount > (b.readCount ?? 0) ? 1 : 0
    if (au !== bu) return bu - au
    return (b.updatedAt ?? b.addedAt) - (a.updatedAt ?? a.addedAt)
  })
}

export function listFollows(): FollowItem[] {
  return sortFollows(followsStore.get())
}

/** 从磁盘重读（后台原生检查可能已经在后台更新了 follows.json） */
export async function reloadFollows(): Promise<FollowItem[]> {
  const list = await followsStore.load([])
  return sortFollows(list)
}

export function addFollow(input: FollowInput): FollowResult {
  const name = (input?.name || '').trim()
  if (!input?.siteId || !input?.vodId || !name) {
    return { ok: false, error: '缺少影片信息，暂时加不了追剧', follows: listFollows() }
  }
  const latest = Math.max(0, Math.floor(Number(input.latestCount) || 0))
  const tname = input.typeName || ''
  if (!isFollowable(tname, latest)) {
    return { ok: false, error: '电影类内容不参与追剧更新提醒', follows: listFollows() }
  }
  const now = Date.now()
  // 重新追同一部剧：清掉之前的删除墓碑，否则别的设备会把它当已删除
  clearFollowTomb(input.siteId, input.vodId)
  const list = followsStore.get()
  const nk = normName(name)
  const existing = list.find(
    (f) =>
      (f.siteId === input.siteId && f.vodId === input.vodId) ||
      normName(f.name) === nk
  )
  const watched = maxWatched(libStore.get().history, {
    siteId: input.siteId,
    vodId: input.vodId
  } as FollowItem)
  let next: FollowItem[]
  if (existing) {
    // 同一部剧从别的片源重新点追剧：沿用原记录，只更新片源信息和最新集数
    next = list.map((f) =>
      f === existing
        ? {
            ...f,
            siteId: input.siteId,
            siteName: input.siteName,
            vodId: input.vodId,
            pic: input.pic || f.pic,
            api: input.api || f.api,
            remarks: input.remarks || f.remarks,
            typeName: tname || f.typeName,
            latestCount: Math.max(f.latestCount, latest),
            seenCount: Math.max(f.seenCount, watched),
            lastCheckAt: now,
            updatedAt: now,
            error: undefined
          }
        : f
    )
    followsStore.set(next)
    notifyLocalProgressChange()
    return { ok: true, existed: true, follows: sortFollows(next) }
  }
  const item: FollowItem = {
    siteId: input.siteId,
    siteName: input.siteName || '',
    vodId: input.vodId,
    name,
    pic: input.pic || '',
    api: input.api || activeSites().find((s) => s.id === input.siteId)?.api || '',
    remarks: input.remarks || '',
    typeName: tname,
    addedAt: now,
    // 加入时以当前最新集数作为基线，不立刻发“有更新”
    latestCount: latest,
    seenCount: Math.min(latest, watched),
    readCount: latest,
    notifiedCount: latest,
    lastRemarks: input.remarks || '',
    lastCheckAt: now,
    updatedAt: now
  }
  next = [item, ...list]
  followsStore.set(next)
  notifyLocalProgressChange()
  return { ok: true, existed: false, follows: sortFollows(next) }
}

export function removeFollow(siteId: string, vodId: string): FollowItem[] {
  const list = followsStore.get()
  const removed = list.some((f) => f.siteId === siteId && f.vodId === vodId)
  const next = list.filter((f) => !(f.siteId === siteId && f.vodId === vodId))
  if (removed) {
    followTombStore.update((cur) => ({ ...(cur || {}), [`${siteId}|${vodId}`]: Date.now() }))
    followsStore.set(next)
    notifyLocalProgressChange()
  }
  return sortFollows(next)
}

export function muteFollow(siteId: string, vodId: string, muted: boolean): FollowItem[] {
  const now = Date.now()
  let changed = false
  const next = followsStore.get().map((f) => {
    if (f.siteId !== siteId || f.vodId !== vodId) return f
    if (Boolean(f.muted) === muted) return f
    changed = true
    return { ...f, muted, paused: muted, updatedAt: now }
  })
  if (changed) {
    followsStore.set(next)
    notifyLocalProgressChange()
  }
  return sortFollows(next)
}

/** 用户点了“标记已看”：清红点，并把已看进度推进到最新集 */
export function markFollowRead(siteId: string, vodId: string): FollowItem[] {
  const now = Date.now()
  let changed = false
  const next = followsStore.get().map((f) => {
    if (f.siteId !== siteId || f.vodId !== vodId) return f
    const readCount = f.latestCount
    const seenCount = Math.max(f.seenCount, f.latestCount)
    if (f.readCount === readCount && f.seenCount === seenCount) return f
    changed = true
    return { ...f, readCount, seenCount, updatedAt: now }
  })
  if (changed) {
    followsStore.set(next)
    notifyLocalProgressChange()
  }
  return sortFollows(next)
}

function clearFollowTomb(siteId: string, vodId: string): void {
  const key = `${siteId}|${vodId}`
  const cur = followTombStore.get()
  if (cur && Object.prototype.hasOwnProperty.call(cur, key)) {
    const next = { ...cur }
    delete next[key]
    followTombStore.set(next)
  }
}

let checking: Promise<FollowItem[]> | null = null

/** 前台立即检查一轮：绕过详情 5 分钟缓存，只更新状态，不弹系统通知 */
export async function checkFollows(): Promise<FollowItem[]> {
  if (checking) return checking
  checking = (async (): Promise<FollowItem[]> => {
    const list = followsStore.get()
    if (!list.length) return []
    const history = libStore.get().history
    const now = Date.now()
    const beforeMap = new Map(list.map((f) => [`${f.siteId}|${f.vodId}`, f]))
    const results = await Promise.all(
      list.map(async (f): Promise<FollowItem> => {
        if (!f.siteId || !f.vodId) {
          return { ...f, lastCheckAt: now, error: '片源信息不完整' }
        }
        try {
          const d = await detail(f.siteId, f.vodId, f.name, true)
          if (!d) return { ...f, lastCheckAt: now, error: '站点没返回这部影片' }
          const count = episodeCount(d)
          const old = Math.max(0, f.latestCount || 0)
          if (count <= 0 && old <= 0) {
            return {
              ...f,
              lastCheckAt: now,
              error: '没拿到选集，稍后再试',
              pic: f.pic || d.pic || '',
              typeName: f.typeName || d.typeName || ''
            }
          }
          const latest = Math.max(old, count)
          const site = activeSites().find((s) => s.id === d.siteId) || activeSites().find((s) => s.id === f.siteId)
          const watched = maxWatched(history, f, d)
          const seen = Math.max(f.seenCount || 0, watched)
          const oldRead = typeof f.readCount === 'number' ? f.readCount : old
          // 已经看到最新集：视为已知晓，自动清掉红点
          const read = Math.min(seen >= latest ? Math.max(oldRead, latest) : oldRead, latest)
          const grew = latest > old
          const progressChanged = seen !== (f.seenCount || 0) || read !== oldRead
          return {
            ...f,
            api: site?.api || f.api || '',
            pic: f.pic || d.pic || '',
            remarks: f.remarks || d.remarks || '',
            typeName: f.typeName || d.typeName || '',
            latestCount: latest,
            seenCount: seen,
            readCount: read,
            notifiedCount: Math.min(Math.max(f.notifiedCount || old, 0), latest),
            lastRemarks: d.remarks || f.lastRemarks || '',
            lastCheckAt: now,
            updatedAt: grew || progressChanged ? now : f.updatedAt,
            error: undefined
          }
        } catch (err) {
          const msg = (err as Error)?.message || '网络错误'
          return { ...f, lastCheckAt: now, error: msg }
        }
      })
    )
    followsStore.set(results)
    await followsStore.flush()
    const material = results.some((r) => {
      const b = beforeMap.get(`${r.siteId}|${r.vodId}`)
      if (!b) return true
      return (
        r.latestCount !== b.latestCount ||
        r.seenCount !== b.seenCount ||
        r.readCount !== b.readCount ||
        (r.updatedAt || 0) !== (b.updatedAt || 0) ||
        Boolean(r.muted) !== Boolean(b.muted)
      )
    })
    if (material) notifyLocalProgressChange()
    return sortFollows(results)
  })()
  try {
    return await checking
  } finally {
    checking = null
  }
}

/** 把开关/间隔同步给原生日程任务（同时确保 JSON 已落盘给后台检查读取） */
export async function syncFollowScheduler(): Promise<void> {
  const s = getSettings()
  await Promise.all([settingsStore.flush(), followsStore.flush()])
  if (!Capacitor.isNativePlatform()) return
  try {
    const interval = Math.max(15, Math.min(180, Number(s.followInterval) || 30))
    await FollowNative.sync({ enabled: s.followNotify !== false, intervalMinutes: interval })
  } catch (err) {
    console.warn('[follow] sync scheduler failed', err)
  }
}

export async function followStatus(): Promise<{ permitted: boolean; scheduled: boolean }> {
  if (!Capacitor.isNativePlatform()) return { permitted: true, scheduled: false }
  try {
    return await FollowNative.status()
  } catch {
    return { permitted: true, scheduled: false }
  }
}

export async function requestFollowPermission(): Promise<{ permitted: boolean }> {
  if (!Capacitor.isNativePlatform()) return { permitted: true }
  try {
    return await FollowNative.requestPermission()
  } catch {
    return { permitted: false }
  }
}

export async function openNotificationSettings(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  try {
    await FollowNative.openSettings()
  } catch {
    /* ignore */
  }
}