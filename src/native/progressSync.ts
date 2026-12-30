import type {
  AppSettings,
  FollowItem,
  FollowSyncResult,
  FollowSyncStatus,
  HistoryItem,
  ProgressSyncEvent,
  Site,
  Subscription
} from '@shared/types'
import { httpRequestText } from './http'
import { hiddenSubIds } from './privacy'
import { normalizeBlockedCatPawSubs } from './catPawPolicy'
import {
  followTombStore,
  followsStore,
  getSettings,
  libStore,
  newId,
  progressDeviceStore,
  setSettings,
  settingsStore,
  subsStore,
  subTombStore,
  type Library
} from './stores'

/**
 * 播放历史（继续观看）与追剧列表跨设备同步，口径与 PC 端 src/main/followSync.ts 一致：
 * 手机 / 平板 / PC 填同一个「同步服务地址 + 同步码」，每次上传本地数据 + 删除墓碑，
 * 服务端返回合并后的全量结果。删除靠墓碑，不能只删本地，否则别的设备旧列表下一次同步又会被加回来。
 *
 * 请求走原生 NativeHttp（见 httpRequestText），不受 WebView CORS 限制。
 */

const TOMB_TTL = 90 * 24 * 60 * 60 * 1000
const AUTO_THROTTLE = 4 * 60_000
const DEBOUNCE_MS = 1200
const START_DELAY_MS = 9000
const PERIODIC_MS = 5 * 60_000

let running: Promise<FollowSyncResult> | null = null
let applyingRemote = false
let dirty = false
let changeTimer: ReturnType<typeof setTimeout> | null = null
let lastAttempt = 0
let started = false
let startedAt = 0
let deviceIdCache = ''

const listeners = new Set<(event: ProgressSyncEvent) => void>()

function emitProgressSync(synced: boolean): void {
  const event: ProgressSyncEvent = { status: progressSyncStatus(), synced }
  for (const fn of listeners) {
    try {
      fn(event)
    } catch {
      /* 监听方异常不影响同步 */
    }
  }
}

export function onProgressSyncEvent(fn: (event: ProgressSyncEvent) => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

function randomUuid(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const b = new Uint8Array(16)
      crypto.getRandomValues(b)
      b[6] = ((b[6] ?? 0) & 0x0f) | 0x40
      b[8] = ((b[8] ?? 0) & 0x3f) | 0x80
      const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    }
  } catch {
    /* fallthrough */
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0
    const v = c === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}

async function deviceId(): Promise<string> {
  if (deviceIdCache) return deviceIdCache
  try {
    let id = String(progressDeviceStore.get()?.id || '').trim()
    if (!id) {
      id = randomUuid()
      progressDeviceStore.set({ id })
      await progressDeviceStore.flush()
    }
    deviceIdCache = id
    return id
  } catch {
    deviceIdCache = randomUuid()
    return deviceIdCache
  }
}

function deviceName(): string {
  try {
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
    const m = /Android[^;]*;\s*([^;)]+)/i.exec(ua)
    let name = (m?.[1] || '').replace(/\s+Build\/.*$/i, '').trim()
    if (!name || /^(wv|K|Linux)$/i.test(name)) name = 'Android'
    return name.slice(0, 40)
  } catch {
    return 'Android'
  }
}

export function endpointOf(rawUrl: string): string {
  const base = String(rawUrl ?? '').trim().replace(/\/+$/, '')
  if (!base) return ''
  if (base.endsWith('/api/follow/sync')) return base
  return `${base}/api/follow/sync`
}

export function followKeyOf(siteId: string, vodId: string): string {
  return `${siteId}|${vodId}`
}

export function histKeyOf(h: Pick<HistoryItem, 'siteId' | 'vodId' | 'lineIndex' | 'epIndex'>): string {
  return `h|${h.siteId}|${h.vodId}|${h.lineIndex}|${h.epIndex}`
}

const histKey = (h: HistoryItem): string => histKeyOf(h)

function intOf(v: unknown): number {
  const n = Number(v)
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.floor(n)
}

/**
 * 把另一端（主要是 PC）的追剧条目补齐成安卓能直接用的结构。
 * 未知字段原样保留，避免安卓再上传时把 PC 的字段丢掉。
 */
export function normalizeFollow(raw: unknown): FollowItem | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const siteId = String(r.siteId ?? '').trim()
  const vodId = String(r.vodId ?? '').trim()
  if (!siteId || !vodId) return null
  const addedAt = intOf(r.addedAt) || intOf(r.lastCheckAt) || intOf(r.checkedAt)
  const updatedAt = intOf(r.updatedAt) || addedAt
  const latestCount = Math.max(intOf(r.latestCount), intOf(r.latestEpisodes), intOf(r.lineEpisodes))
  const seenCount = Math.max(intOf(r.seenCount), intOf(r.seenEpisodes))
  const readRaw = r.readCount !== undefined ? r.readCount : r.baselineEpisodes
  const readCount = readRaw !== undefined ? Math.max(intOf(readRaw), 0) : latestCount
  const notifiedRaw = r.notifiedCount !== undefined ? r.notifiedCount : r.lastNotifiedEpisodes
  const notifiedCount = notifiedRaw !== undefined ? Math.max(intOf(notifiedRaw), 0) : latestCount
  const lastCheckAt = intOf(r.lastCheckAt) || intOf(r.checkedAt) || updatedAt
  const rawError = r.error ?? r.lastError
  // Android 用 muted，PC 用 paused；两边字段都写，避免一方取消暂停后另一方又被旧 paused 覆盖
  const mutedVal = r.muted !== undefined ? r.muted === true : r.paused === true
  const out: Record<string, unknown> = {
    ...r,
    siteId,
    siteName: String(r.siteName ?? ''),
    vodId,
    name: String(r.name ?? ''),
    pic: String(r.pic ?? ''),
    remarks: String(r.remarks ?? ''),
    typeName: String(r.typeName ?? ''),
    addedAt,
    latestCount,
    seenCount,
    readCount,
    notifiedCount,
    lastRemarks: String(r.lastRemarks ?? r.remarks ?? ''),
    lastCheckAt,
    updatedAt,
    muted: mutedVal,
    paused: mutedVal
  }
  if (rawError) out.error = String(rawError)
  else delete out.error
  return out as unknown as FollowItem
}

/** 安卓追剧条目上传前补齐 PC 端读取的字段 */
export function toRemoteFollow(f: FollowItem): FollowItem {
  const latest = intOf(f.latestCount)
  const seen = intOf(f.seenCount)
  const lineEpisodes = Math.max(intOf(f.lineEpisodes), intOf(f.latestEpisodes), latest)
  return {
    ...f,
    siteName: f.siteName || '',
    pic: f.pic || '',
    remarks: f.remarks || '',
    typeName: f.typeName || '',
    area: f.area ?? '',
    year: f.year ?? '',
    lineIndex: intOf(f.lineIndex),
    lineEpisodes,
    latestEpisodes: lineEpisodes,
    baselineEpisodes: f.baselineEpisodes !== undefined ? intOf(f.baselineEpisodes) : intOf(f.readCount ?? latest),
    seenEpisodes: Math.max(intOf(f.seenEpisodes), seen),
    lastNotifiedEpisodes:
      f.lastNotifiedEpisodes !== undefined ? intOf(f.lastNotifiedEpisodes) : intOf(f.notifiedCount ?? latest),
    paused: f.muted !== undefined ? Boolean(f.muted) : Boolean(f.paused ?? false),
    checkedAt: f.checkedAt ?? f.lastCheckAt,
    updatedAt: f.updatedAt || f.addedAt || 0
  }
}

function normalizeHistory(raw: unknown): HistoryItem | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const siteId = String(r.siteId ?? '').trim()
  const vodId = String(r.vodId ?? '').trim()
  if (!siteId || !vodId) return null
  return {
    ...r,
    siteId,
    siteName: String(r.siteName ?? ''),
    vodId,
    name: String(r.name ?? ''),
    pic: String(r.pic ?? ''),
    lineIndex: intOf(r.lineIndex),
    epIndex: intOf(r.epIndex),
    epName: String(r.epName ?? ''),
    position: Number.isFinite(Number(r.position)) ? Number(r.position) : 0,
    duration: Number.isFinite(Number(r.duration)) ? Number(r.duration) : 0,
    updatedAt: intOf(r.updatedAt)
  } as unknown as HistoryItem
}

/** 与 PC 端 mergeFollows 相同的合并规则 */
export function mergeFollows(
  localItems: FollowItem[],
  localTombs: Record<string, number>,
  remoteItems: FollowItem[],
  remoteTombs: Record<string, number>,
  now: number
): { items: FollowItem[]; tombs: Record<string, number> } {
  const tombs: Record<string, number> = {}
  const addTombs = (src: Record<string, number> | undefined): void => {
    for (const [k, v] of Object.entries(src || {})) {
      if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) continue
      if (v <= now - TOMB_TTL) continue
      tombs[k] = Math.max(tombs[k] || 0, v)
    }
  }
  addTombs(localTombs)
  addTombs(remoteTombs)

  const map = new Map<string, FollowItem>()
  for (const raw of [...(localItems || []), ...(remoteItems || [])]) {
    const item = normalizeFollow(raw)
    if (!item) continue
    const k = followKeyOf(item.siteId, item.vodId)
    if ((tombs[k] || 0) >= (item.updatedAt || 0)) continue
    const old = map.get(k)
    if (!old || (item.updatedAt || 0) >= (old.updatedAt || 0)) map.set(k, item)
  }

  for (const [k, item] of map) {
    const tombAt = tombs[k] || 0
    if (tombAt >= (item.updatedAt || 0)) map.delete(k)
    else if (tombAt) delete tombs[k]
  }

  return {
    items: [...map.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)),
    tombs
  }
}

/** 与 PC 端 mergeHistory 相同的合并规则（key 为 h|siteId|vodId|lineIndex|epIndex） */
export function mergeHistory(
  local: Library,
  remoteHistory: HistoryItem[],
  remoteTombs: Record<string, number>,
  now: number
): { history: HistoryItem[]; tombstones: Record<string, number> } {
  const tombs: Record<string, number> = {}
  const addTombs = (src: Record<string, number> | undefined): void => {
    for (const [k, v] of Object.entries(src || {})) {
      if (!k.startsWith('h|')) continue
      if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) continue
      if (v <= now - TOMB_TTL) continue
      tombs[k] = Math.max(tombs[k] || 0, v)
    }
  }
  addTombs(local.tombstones)
  addTombs(remoteTombs)

  const map = new Map<string, HistoryItem>()
  for (const raw of [...(local.history ?? []), ...(remoteHistory ?? [])]) {
    const item = normalizeHistory(raw)
    if (!item) continue
    const k = histKey(item)
    if ((tombs[k] || 0) >= (item.updatedAt || 0)) continue
    const old = map.get(k)
    if (!old || (item.updatedAt || 0) > (old.updatedAt || 0)) map.set(k, item)
  }
  for (const [k, item] of map) {
    const tombAt = tombs[k] || 0
    if (tombAt >= (item.updatedAt || 0)) map.delete(k)
    else if (tombAt) delete tombs[k]
  }
  return {
    history: [...map.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 300),
    tombstones: tombs
  }
}

// ===== 订阅源（视频源）同步：与 PC 端 followSync 口径一致 =====

/** 只有 http(s) 订阅源参与跨设备同步：内置空 URL 源、本地文件/SAF 订阅各端自己维护 */
export function isSyncedSubUrl(url?: string): boolean {
  return /^https?:\/\//i.test(String(url ?? '').trim())
}

/** 订阅源去重 key：s|<小写 URL>（与 PC 端 subUrlKey 一致） */
export function subUrlKey(url: string): string {
  return `s|${String(url ?? '').trim().toLowerCase()}`
}

function hiddenSubSet(): Set<string> {
  try {
    return new Set(hiddenSubIds())
  } catch {
    return new Set()
  }
}

function normalizeSite(raw: unknown): Site | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const api = String(r.api ?? '').trim()
  if (!api) return null
  const out: Record<string, unknown> = {
    ...r,
    id: String(r.id ?? '').trim() || api,
    name: String(r.name ?? '').trim() || api,
    api,
    enabled: r.enabled !== false
  }
  if (r.kind) out.kind = String(r.kind)
  if (r.ext !== undefined && r.ext !== null && r.ext !== '') out.ext = String(r.ext)
  const synced = intOf(r.syncedAt)
  if (synced) out.syncedAt = synced
  return out as unknown as Site
}

function normalizeSub(raw: unknown): Subscription | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const url = String(r.url ?? '').trim()
  if (!isSyncedSubUrl(url)) return null
  const sites = (Array.isArray(r.sites) ? r.sites : []).map(normalizeSite).filter(Boolean) as Site[]
  const live = (Array.isArray(r.live) ? r.live : [])
    .map((x) => {
      const o = (x || {}) as Record<string, unknown>
      const u = String(o.url ?? '').trim()
      return u ? { name: String(o.name ?? ''), url: u } : null
    })
    .filter(Boolean) as { name: string; url: string }[]
  const syncedAt = intOf(r.syncedAt)
  const out: Record<string, unknown> = {
    ...r,
    id: String(r.id ?? '').trim() || newId('sub'),
    name: String(r.name ?? '').trim() || url,
    url,
    enabled: r.enabled !== false,
    sites,
    live,
    syncedAt: syncedAt || 0
  }
  if (r.sourceType !== undefined && r.sourceType !== null && r.sourceType !== '') out.sourceType = String(r.sourceType)
  delete out.hidden
  delete out.error
  return out as unknown as Subscription
}

function toRemoteSub(s: Subscription): Record<string, unknown> {
  return {
    id: s.id,
    name: s.name,
    url: String(s.url ?? '').trim(),
    enabled: s.enabled !== false,
    sourceType: s.sourceType ?? '',
    sites: (s.sites ?? []).map((x) => ({
      id: x.id,
      name: x.name,
      api: x.api,
      kind: x.kind ?? '',
      ext: x.ext ?? '',
      enabled: x.enabled !== false,
      syncedAt: x.syncedAt ?? 0
    })),
    live: (s.live ?? []).map((x) => ({ name: x.name, url: x.url })),
    syncedAt: s.syncedAt ?? 0
  }
}

/**
 * 与 PC 端 mergeSubs 相同的合并规则：
 * - 按 URL（s|<小写 url>）去重；同 URL 内容取 syncedAt 较新一方；本机原有 id / enabled / hidden 以本机为准
 * - 删除靠墓碑 subsTombs；墓碑时间晚于等于该源 syncedAt 的订阅源不复活；墓碑保留 90 天
 * - 本机内置空 URL 源、本地 file/SAF 订阅、隐私空间隐藏订阅不参与合并（原样保留）
 */
export function mergeSubs(
  localSubs: Subscription[],
  localTombs: Record<string, number>,
  remoteSubs: unknown[],
  remoteTombs: Record<string, number>,
  now: number,
  hidden: Set<string> = new Set()
): { subs: Subscription[]; tombs: Record<string, number> } {
  const tombs: Record<string, number> = {}
  const addTombs = (src: Record<string, number> | undefined): void => {
    for (const [k, v] of Object.entries(src || {})) {
      if (!k.startsWith('s|')) continue
      if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) continue
      if (v <= now - TOMB_TTL) continue
      tombs[k] = Math.max(tombs[k] || 0, v)
    }
  }
  addTombs(localTombs)
  addTombs(remoteTombs)

  const untouched: Subscription[] = []
  const map = new Map<string, Subscription>()
  for (const s of localSubs || []) {
    if (!s || !s.id) continue
    if (!isSyncedSubUrl(s.url) || s.hidden === true || hidden.has(s.id)) {
      untouched.push(s)
      continue
    }
    map.set(subUrlKey(s.url), { ...s, url: String(s.url).trim() })
  }
  for (const raw of remoteSubs || []) {
    const s = normalizeSub(raw)
    if (!s || s.hidden === true) continue
    const k = subUrlKey(s.url)
    if ((tombs[k] || 0) >= (s.syncedAt || 0)) continue
    const old = map.get(k)
    if (!old) {
      map.set(k, s)
      continue
    }
    if ((s.syncedAt || 0) > (old.syncedAt || 0)) {
      // 内容（name、sites 等）取较新一方，本地 id / 启停 / 隐藏以本机为准
      map.set(k, { ...s, id: old.id, enabled: old.enabled, hidden: old.hidden })
    }
  }
  for (const [k, s] of map) {
    const tombAt = tombs[k] || 0
    if (tombAt >= (s.syncedAt || 0)) map.delete(k)
    else if (tombAt) delete tombs[k]
  }
  return { subs: normalizeBlockedCatPawSubs([...untouched, ...map.values()]), tombs }
}

export function progressSyncStatus(): FollowSyncStatus {
  const st = getSettings()
  const url = String(st.followSyncUrl ?? '').trim()
  const user = String(st.followSyncUser ?? '').trim()
  const code = String(st.followSyncCode ?? '').trim()
  return {
    enabled: st.followSyncOn !== false,
    configured: Boolean(url && user && code),
    url,
    hasCode: Boolean(code),
    at: st.followSyncAt ?? 0,
    error: st.followSyncError || undefined
  }
}

export async function setProgressSyncConfig(patch: {
  url?: string
  user?: string
  code?: string
  on?: boolean
}): Promise<FollowSyncStatus> {
  const next: Partial<AppSettings> = { followSyncError: '' }
  if (patch.url !== undefined) next.followSyncUrl = String(patch.url).trim().replace(/\/+$/, '')
  if (patch.user !== undefined) next.followSyncUser = String(patch.user).trim()
  if (patch.code !== undefined) next.followSyncCode = String(patch.code).trim()
  if (patch.on !== undefined) next.followSyncOn = Boolean(patch.on)
  setSettings(next)
  await settingsStore.flush()
  emitProgressSync(false)
  return progressSyncStatus()
}

function apiErrorText(txt: string): string {
  const raw = String(txt ?? '').trim()
  if (!raw) return ''
  try {
    const j = JSON.parse(raw) as { error?: unknown; message?: unknown }
    const e = j?.error ?? j?.message
    if (e) return String(e)
  } catch {
    /* 不是 JSON */
  }
  return ''
}

function responseErrorText(txt: string): string {
  const raw = String(txt ?? '').trim()
  if (!raw) return ''
  return apiErrorText(raw) || raw.slice(0, 120)
}

function isTimeoutError(err: unknown): boolean {
  const name = String((err as { name?: string })?.name ?? '')
  const msg = String((err as Error)?.message ?? err ?? '')
  return name === 'AbortError' || /timeout|timed out|timedout|aborted/i.test(msg)
}

/** JS 侧兜底超时：WebView 被系统挂起 / 原生回调丢失时，Promise 可能永远不 settle，不能让同步锁死 */
function withHardTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error(msg)
      err.name = 'AbortError'
      reject(err)
    }, ms)
    p.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (e) => {
        clearTimeout(timer)
        reject(e)
      }
    )
  })
}

export function progressSyncNow(manual = true): Promise<FollowSyncResult> {
  if (running) return running
  const st = getSettings()
  if (!manual && st.followSyncOn === false) return Promise.resolve({ ok: true })
  const url = String(st.followSyncUrl ?? '').trim()
  const user = String(st.followSyncUser ?? '').trim()
  const code = String(st.followSyncCode ?? '').trim()
  if (!url || !user || !code) {
    if (!manual) return Promise.resolve({ ok: true })
    return Promise.resolve({ ok: false, error: '请补充完整的同步服务地址、用户名和同步码' })
  }
  if (!manual) {
    const now = Date.now()
    if (now - lastAttempt < AUTO_THROTTLE) return Promise.resolve({ ok: true })
    lastAttempt = now
  }
  const endpoint = endpointOf(url)

  running = (async (): Promise<FollowSyncResult> => {
    try {
      const localItems = followsStore.get()
      const localTombs = followTombStore.get()
      const localLib = libStore.get()
      const historyTombs: Record<string, number> = {}
      for (const [k, v] of Object.entries(localLib.tombstones ?? {})) {
        if (k.startsWith('h|')) historyTombs[k] = v
      }
      const startedAtMs = Date.now()
      const hidden = hiddenSubSet()
      const localSubs = normalizeBlockedCatPawSubs(subsStore.get())
      const localSubTombs = subTombStore.get()
      // 只上传 http(s) 订阅源；内置空 URL 源、本地 file/SAF 订阅、隐私空间隐藏订阅一律不上传
      const uploadSubs = (localSubs || [])
        .filter((s) => s && s.id && isSyncedSubUrl(s.url) && s.hidden !== true && !hidden.has(s.id))
        .map(toRemoteSub)
      const uploadSubTombs: Record<string, number> = {}
      for (const [k, v] of Object.entries(localSubTombs ?? {})) {
        if (!k.startsWith('s|')) continue
        if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) continue
        if (v <= startedAtMs - TOMB_TTL) continue
        uploadSubTombs[k] = v
      }
      const payload = {
        deviceId: await deviceId(),
        deviceName: deviceName(),
        items: (localItems || []).map(toRemoteFollow),
        tombs: localTombs && typeof localTombs === 'object' ? localTombs : {},
        history: (localLib.history ?? []).map(normalizeHistory).filter(Boolean),
        historyTombs,
        subs: uploadSubs,
        subsTombs: uploadSubTombs,
        at: startedAtMs
      }

      const res = await withHardTimeout(
        httpRequestText(endpoint, 'POST', {
          headers: {
            'Content-Type': 'application/json',
            'X-Sync-User': user.toLowerCase(),
            'X-Sync-Code': code,
            Accept: 'application/json'
          },
          body: JSON.stringify(payload),
          timeout: 15000
        }),
        20000,
        '请求超过 20 秒未返回'
      )
      if (res.status < 200 || res.status >= 300) {
        const apiMsg = apiErrorText(res.text)
        if (apiMsg) throw new Error(apiMsg)
        const txt = responseErrorText(res.text)
        throw new Error(`同步服务返回 ${res.status}${txt ? `：${txt}` : ''}`)
      }
      let data: {
        ok?: boolean
        items?: FollowItem[]
        tombs?: Record<string, number>
        history?: HistoryItem[]
        historyTombs?: Record<string, number>
        subs?: unknown[]
        subsTombs?: Record<string, number>
        at?: number
        error?: string
      }
      try {
        data = JSON.parse(res.text || '{}') as typeof data
      } catch {
        throw new Error('同步服务返回异常')
      }
      if (!data || data.ok === false) throw new Error(data?.error || '同步服务返回异常')

      const now = Date.now()
      // 请求期间本地可能又改了，拿当前本地状态再合并一次，避免覆盖刚产生的记录
      const curItems = followsStore.get()
      const curTombs = followTombStore.get()
      const merged = mergeFollows(
        curItems,
        curTombs,
        Array.isArray(data.items) ? data.items : [],
        data.tombs && typeof data.tombs === 'object' ? data.tombs : {},
        now
      )
      const beforeKeys = new Set((curItems || []).map((x) => followKeyOf(x.siteId, x.vodId)))
      const pulled = merged.items.filter((x) => {
        const k = followKeyOf(x.siteId, x.vodId)
        const old = (curItems || []).find((o) => followKeyOf(o.siteId, o.vodId) === k)
        return !old || (x.updatedAt || 0) > (old.updatedAt || 0) || !beforeKeys.has(k)
      }).length

      const curLib = libStore.get()
      const mergedHistory = mergeHistory(
        curLib,
        Array.isArray(data.history) ? data.history : [],
        data.historyTombs && typeof data.historyTombs === 'object' ? data.historyTombs : {},
        now
      )
      const beforeHistKeys = new Set((curLib.history ?? []).map(histKey))
      const pulledHistory = mergedHistory.history.filter((x) => !beforeHistKeys.has(histKey(x))).length

      const curSubs = normalizeBlockedCatPawSubs(subsStore.get())
      const curSubTombs = subTombStore.get()
      const mergedSubs = mergeSubs(
        curSubs,
        curSubTombs,
        Array.isArray(data.subs) ? data.subs : [],
        data.subsTombs && typeof data.subsTombs === 'object' ? data.subsTombs : {},
        now,
        hidden
      )
      const isSyncableSub = (s: Subscription): boolean =>
        isSyncedSubUrl(s.url) && s.hidden !== true && !hidden.has(s.id)
      const beforeSubs = new Map<string, Subscription>()
      for (const s of curSubs || []) {
        if (s && s.id && isSyncableSub(s)) beforeSubs.set(subUrlKey(s.url), s)
      }
      const pulledSubs = mergedSubs.subs.filter(isSyncableSub).filter((s) => {
        const old = beforeSubs.get(subUrlKey(s.url))
        return !old || (s.syncedAt || 0) > (old.syncedAt || 0) || old.id !== s.id
      }).length
      const syncableSubCount = mergedSubs.subs.filter(isSyncableSub).length

      applyingRemote = true
      try {
        followsStore.set(merged.items)
        followTombStore.set(merged.tombs)
        libStore.set({ ...curLib, history: mergedHistory.history, tombstones: mergedHistory.tombstones })
        subsStore.set(mergedSubs.subs)
        subTombStore.set(mergedSubs.tombs)
      } finally {
        applyingRemote = false
      }
      await Promise.all([followsStore.flush(), followTombStore.flush(), libStore.flush(), subsStore.flush(), subTombStore.flush()])
      setSettings({ followSyncAt: now, followSyncError: '' })
      await settingsStore.flush()
      emitProgressSync(true)
      const total = merged.items.length + mergedHistory.history.length + syncableSubCount
      return {
        ok: true,
        at: now,
        pulled: pulled + pulledHistory + pulledSubs,
        pushed: total,
        total
      }
    } catch (err) {
      const msg = isTimeoutError(err) ? '同步超时（15 秒），稍后再试' : String((err as Error)?.message || '同步失败')
      const friendly = /请求超过 20 秒未返回/.test(msg) ? '同步超时（15 秒），稍后再试' : msg
      setSettings({ followSyncError: friendly })
      try {
        await settingsStore.flush()
      } catch {
        /* ignore */
      }
      emitProgressSync(false)
      return { ok: false, error: friendly }
    } finally {
      running = null
      if (dirty) {
        dirty = false
        scheduleSync(DEBOUNCE_MS)
      }
    }
  })()
  return running
}

/** 本地历史 / 追剧列表发生变化时调用：防抖后自动同步，正在同步中则标记一次补同步 */
export function notifyLocalProgressChange(): void {
  if (applyingRemote) return
  if (running) {
    dirty = true
    return
  }
  const st = getSettings()
  if (st.followSyncOn === false) return
  if (
    !String(st.followSyncUrl ?? '').trim() ||
    !String(st.followSyncUser ?? '').trim() ||
    !String(st.followSyncCode ?? '').trim()
  ) return
  scheduleSync(DEBOUNCE_MS)
}

function scheduleSync(delay: number): void {
  if (changeTimer) clearTimeout(changeTimer)
  changeTimer = setTimeout(() => {
    changeTimer = null
    if (running) {
      dirty = true
      return
    }
    void progressSyncNow(false)
  }, delay)
}

/** App 启动后调用：约 9 秒后首同步，之后每 5 分钟尝试一次（非手动 4 分钟节流） */
export function startProgressSync(): void {
  if (started) return
  started = true
  startedAt = Date.now()
  setTimeout(() => {
    void progressSyncNow(false)
  }, START_DELAY_MS)
  setInterval(() => {
    void progressSyncNow(false)
  }, PERIODIC_MS)
}

/** App 回到前台时调用；启动后的前 8 秒交给启动首同步，避免刚开就重复请求 */
export function triggerProgressSync(): Promise<FollowSyncResult> {
  if (startedAt && Date.now() - startedAt < START_DELAY_MS - 1000) return Promise.resolve({ ok: true })
  return progressSyncNow(false)
}

export function stopProgressSyncTimers(): void {
  if (changeTimer) {
    clearTimeout(changeTimer)
    changeTimer = null
  }
}