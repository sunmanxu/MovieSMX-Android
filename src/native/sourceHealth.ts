import type { SiteHealth } from '@shared/types'
import { JsonFile } from './store'

/**
 * 片源健康档案：
 * - 批量/单次测源：记录接口测活耗时/错误、采样播放结果、最近测活时间
 * - 真实播放预检：累加命中率（playHits / playAttempts）
 * - 连续 2 次完整测活失败 => autoHidden，排序时降权并在可用列表里隐藏（可一键恢复）
 */
export interface SourceHealthStore {
  items: Record<string, SiteHealth>
}

const store = new JsonFile<SourceHealthStore>('source-health.json', { items: {} })
let booted = false

export async function bootSourceHealth(): Promise<void> {
  if (booted) return
  await store.load({ items: {} })
  const cur = store.get()
  if (!cur || typeof cur !== 'object' || !cur.items || typeof cur.items !== 'object') {
    store.set({ items: {} })
  }
  booted = true
}

function mapNow(): Record<string, SiteHealth> {
  const cur = store.get()
  return cur && cur.items ? { ...cur.items } : {}
}

export function listSourceHealth(): SiteHealth[] {
  return Object.values(mapNow())
}

export function getSourceHealth(id: string): SiteHealth | undefined {
  return mapNow()[id]
}

export interface HealthCheckInput {
  id: string
  name: string
  siteName: string
  api: string
  subId?: string
  kind?: string
  skipped?: boolean
  runtime?: 'java' | 'python' | 'node' | 'html' | 'native' | 'none'
  runtimeOk?: boolean
  runtimeError?: string
  apiOk?: boolean
  apiStatus?: number
  apiMs?: number
  apiError?: string
  apiCheckedAt?: number
  playOk?: boolean | null
  playMs?: number
  playError?: string
  playSampleName?: string
  probeAttempts?: number
  probeHits?: number
  ms: number
  error?: string
  ok: boolean
}

/** 一次测源结束后落盘；保留历史播放命中统计，并维护连续失败 / 自动隐藏状态 */
export function recordHealthCheck(input: HealthCheckInput): SiteHealth {
  const map = mapNow()
  const prev = map[input.id]
  const attempts = (prev?.playAttempts ?? 0) + Math.max(0, input.probeAttempts ?? 0)
  const hits = (prev?.playHits ?? 0) + Math.max(0, input.probeHits ?? 0)
  const hitRate = attempts > 0 ? hits / attempts : null
  const skipped = Boolean(input.skipped)
  const failed = !skipped && (!input.apiOk || input.playOk === false)
  const consecutiveFails = skipped ? (prev?.consecutiveFails ?? 0) : failed ? (prev?.consecutiveFails ?? 0) + 1 : 0
  const autoHidden = skipped ? Boolean(prev?.autoHidden) : consecutiveFails >= 2
  const now = Date.now()
  const rec: SiteHealth = {
    ...(prev ?? {}),
    id: input.id,
    name: input.name,
    siteName: input.siteName,
    api: input.api,
    subId: input.subId,
    kind: input.kind,
    ok: skipped ? true : Boolean(input.ok),
    ms: Math.max(0, Math.round(input.ms || 0)),
    error: skipped ? prev?.error : input.error,
    skipped,
    runtime: input.runtime ?? (skipped ? prev?.runtime : undefined),
    runtimeOk: input.runtimeOk ?? (skipped ? prev?.runtimeOk : undefined),
    runtimeError: input.runtimeError ?? (skipped ? prev?.runtimeError : undefined),
    apiOk: skipped ? prev?.apiOk : input.apiOk,
    apiStatus: skipped ? prev?.apiStatus : input.apiStatus,
    apiMs: skipped ? prev?.apiMs : input.apiMs,
    apiError: skipped ? prev?.apiError : input.apiError,
    apiCheckedAt: skipped ? prev?.apiCheckedAt : input.apiCheckedAt ?? now,
    playOk: skipped ? prev?.playOk ?? null : input.playOk ?? null,
    playMs: skipped ? prev?.playMs : input.playMs,
    playError: skipped ? prev?.playError : input.playError,
    playSampleName: skipped ? prev?.playSampleName : input.playSampleName,
    playAttempts: attempts,
    playHits: hits,
    hitRate,
    checkedAt: now,
    consecutiveFails,
    autoHidden
  }
  map[input.id] = rec
  store.set({ items: map })
  return rec
}

/** 真实起播预检结果：只累加命中率，不因单次失败直接隐藏 */
export function recordPlayResult(id: string, ok: boolean, error?: string, ms?: number): SiteHealth {
  const map = mapNow()
  const prev = map[id]
  const now = Date.now()
  const attempts = (prev?.playAttempts ?? 0) + 1
  const hits = (prev?.playHits ?? 0) + (ok ? 1 : 0)
  const rec: SiteHealth = {
    ...(prev ?? { id, name: id, siteName: '', api: '', ok: true, ms: 0 }),
    playOk: ok,
    playMs: typeof ms === 'number' ? Math.round(ms) : prev?.playMs,
    playError: ok ? undefined : error,
    playAttempts: attempts,
    playHits: hits,
    hitRate: hits / attempts,
    // 实际播放成功说明源当前可用，解除自动隐藏并清零连续失败
    ...(ok ? { autoHidden: false, consecutiveFails: 0 } : {}),
    checkedAt: prev?.checkedAt ?? now
  }
  map[id] = rec
  store.set({ items: map })
  return rec
}

/** 手动恢复自动隐藏的源 */
export function clearAutoHidden(id: string): SiteHealth | undefined {
  const map = mapNow()
  const prev = map[id]
  if (!prev) return undefined
  const rec: SiteHealth = { ...prev, autoHidden: false, consecutiveFails: 0 }
  map[id] = rec
  store.set({ items: map })
  return rec
}

export function isAutoHidden(id: string): boolean {
  return Boolean(mapNow()[id]?.autoHidden)
}

/**
 * 健康排序权重（越小越优先）：
 * 0 健康可播 / 1 未知 / 2 接口通但暂无播放样本 / 3 不可用 / 4 已自动隐藏
 */
export function healthRank(id: string): number {
  const h = mapNow()[id]
  if (!h) return 1
  if (h.autoHidden) return 4
  if (h.skipped) return 1
  if (h.apiOk === false || h.playOk === false) return 3
  const attempts = h.playAttempts ?? 0
  const hits = h.playHits ?? 0
  if (attempts >= 2 && hits === 0) return 3
  if (h.playOk === true) return 0
  if (h.apiOk === true) return attempts > 0 && hits / attempts >= 0.5 ? 0 : 2
  return 1
}

export function healthSummary(list: SiteHealth[]): { total: number; ok: number; bad: number; hidden: number; testedAt: number } {
  let ok = 0
  let bad = 0
  let hidden = 0
  let testedAt = 0
  for (const h of list) {
    if (h.checkedAt && h.checkedAt > testedAt) testedAt = h.checkedAt
    if (h.autoHidden) hidden++
    if (h.skipped) continue
    if (h.ok) ok++
    else bad++
  }
  return { total: list.length, ok, bad, hidden, testedAt }
}

export async function flushSourceHealth(): Promise<void> {
  await store.flush()
}