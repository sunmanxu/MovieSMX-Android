import type { Vod } from '@shared/types'
import { ipKeywords, ipTagOf, type IpTag } from '@shared/ipdb'
import { searchSite } from './cms'
import { activeSites } from './service'
import { JsonFile } from './store'
import { staticIpPool } from './ipstatic'

/**
 * 漫威 / DC 分类片池（与桌面版 ipfeed.ts 对齐）。
 *
 * 现在包里已经焊死了完整的 255 部片单（漫威 140 / DC 115，全部有精确日期与宇宙），
 * 打开页面直接返回，不再先扫线上导致首屏只有一部分片子。
 * 内置池始终作为全集底座；用户手动「重扫」时把线上搜到的真片源按同一部片
 * 覆盖到对应条目上（点击可直达真站点），没搜到的继续用内置搜索兜底。
 * 因此无论线上扫到多少，片池数量始终稳定为 140 / 115。
 */

type Owner = 'marvel' | 'dc'

interface Pool {
  at: number
  items: Vod[]
}

const SCAN_SITES = 4
const BATCH = 6

let cache: JsonFile<Record<string, Pool>> | null = null

async function store(): Promise<JsonFile<Record<string, Pool>>> {
  if (cache) return cache
  const f = new JsonFile<Record<string, Pool>>('ip-cache.json', {})
  await f.load({})
  cache = f
  return f
}

/* ------------------------------------------------ 内置封面池 */

let coverMap: Record<string, string> | null | undefined

async function loadCoverMap(): Promise<Record<string, string> | null> {
  if (coverMap !== undefined) return coverMap
  try {
    const r = await fetch('/ipcovers/manifest.json', { cache: 'force-cache' })
    coverMap = r.ok ? ((await r.json()) as Record<string, string>) : null
  } catch {
    coverMap = null
  }
  return coverMap
}

function sha1Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text)
  if (!globalThis.crypto?.subtle) return Promise.resolve('')
  return crypto.subtle.digest('SHA-1', bytes).then((buf) =>
    [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
  )
}

/** 原图 URL → 内置封面路径；没收录返回空串 */
async function bundledCover(url: string): Promise<string> {
  if (!/^https?:\/\//i.test(url)) return ''
  const map = await loadCoverMap()
  if (!map) return ''
  const hash = await sha1Hex(url)
  const ext = hash ? map[hash] : ''
  return ext ? `/ipcovers/${hash}.${ext}` : ''
}

/* ------------------------------------------------ 合并 */

/** 与编年史相同的去重 key：同一部片 / 同一季只留一条 */
function keyOf(tag: IpTag): string {
  return `${tag.owner}|${tag.series}|${tag.kind}|${tag.no}|${tag.year ?? ''}`
}

/** 把旧缓存里的条目用最新规则重新打标，并尽量换成本地封面 */
async function normalizeLive(owner: Owner, list: Vod[]): Promise<Vod[]> {
  const out: Vod[] = []
  for (const v of list) {
    if (!v || !v.name || !v.siteId || !v.vodId || v.siteId === 'ipstatic') continue
    const tag = ipTagOf(v.name, v.year, v.typeName)
    if (!tag || tag.owner !== owner) continue
    const local = await bundledCover(v.pic || '')
    out.push({ ...v, ip: tag, pic: local || v.pic })
  }
  return out
}

/**
 * 以随包 255 部片单为底座，把线上扫到的真片源覆盖进去。
 * 只覆盖底座里已有的 key，保证片池数量与 PC 完全一致。
 */
async function buildPool(owner: Owner, live: Vod[]): Promise<Vod[]> {
  const base = await staticIpPool(owner)
  const map = new Map<string, Vod>()
  for (const v of base) if (v.ip) map.set(keyOf(v.ip), v)
  for (const v of live) {
    if (!v.ip) continue
    const k = keyOf(v.ip)
    const had = map.get(k)
    if (!had) continue
    // 优先保留底座里的本地封面，避免线上图床挂了出现灰块
    const localPic = had.pic?.startsWith('/ipcovers/') ? had.pic : ''
    map.set(k, localPic ? { ...v, pic: localPic } : v)
  }
  return [...map.values()]
}

/* ------------------------------------------------ 手动重扫 */

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T | null): Promise<T | null> {
  return Promise.race([
    p.catch(() => fallback),
    new Promise<T | null>((r) => setTimeout(() => r(null), ms))
  ])
}

const deadSites = new Set<string>()

function pickSites(): { id: string; name: string; api: string }[] {
  const all = activeSites().filter((s) => !s.kind || s.kind === 'cms')
  const alive = all.filter((s) => !deadSites.has(s.id))
  return (alive.length >= 2 ? alive : all).slice(0, SCAN_SITES)
}

interface ScanState {
  owner: Owner
  cursor: number
  keywords: string[]
  items: Vod[]
  seen: Set<string>
  busy: boolean
}

const scans = new Map<Owner, ScanState>()

function stateOf(owner: Owner): ScanState {
  const had = scans.get(owner)
  const keywords = ipKeywords(owner)
  if (had && had.cursor < had.keywords.length && had.keywords.length === keywords.length) return had
  const st: ScanState = { owner, cursor: 0, keywords, items: [], seen: new Set(), busy: false }
  scans.set(owner, st)
  return st
}

async function bite(st: ScanState): Promise<void> {
  if (st.busy) return
  st.busy = true
  const slice = st.keywords.slice(st.cursor, st.cursor + BATCH)
  st.cursor += slice.length
  const sites = pickSites()
  try {
    await Promise.all(
      slice.flatMap((kw) =>
        sites.map(async (site) => {
          const got = await withTimeout(searchSite(site, kw, 5000), 7000, [] as Vod[])
          if (got === null) deadSites.add(site.id)
          for (const v of got ?? []) {
            if (v.ip) continue
            const tag = ipTagOf(v.name, v.year, v.typeName)
            if (!tag || tag.owner !== st.owner) continue
            const key = `${v.siteId}-${v.vodId}`
            if (st.seen.has(key)) continue
            st.seen.add(key)
            const local = v.pic ? await bundledCover(v.pic) : ''
            st.items.push(local ? { ...v, pic: local, ip: tag } : { ...v, ip: tag })
          }
        })
      )
    )
  } catch {
    /* 单站单关键词失败不影响整批 */
  } finally {
    st.busy = false
  }

  if (st.cursor >= st.keywords.length) {
    const f = await store()
    f.update((all) => ({ ...all, [st.owner]: { at: Date.now(), items: st.items } }))
    scans.delete(st.owner)
  }
}

export interface IpFeedResult {
  items: Vod[]
  running: boolean
  done: number
  total: number
  /** 上次线上重扫的时间戳，0 表示从没扫过 */
  at: number
  /** 当前片池完全没有线上真片源，显示的是随包内置片单 */
  offline?: boolean
}

/**
 * 前端入口：
 * - 平时直接返回随包完整片池 + 已有线上缓存（秒开、数量稳定）
 * - force=true 时清空旧扫描，按批扫线上；扫描期间前端继续轮询推进进度
 */
export async function ipFeed(owner: Owner, force = false): Promise<IpFeedResult> {
  const f = await store()

  if (force) {
    scans.delete(owner)
    const st = stateOf(owner)
    await bite(st)
    const fresh = scans.has(owner)
      ? st.items
      : f.get()[owner]?.items ?? []
    const items = await buildPool(owner, fresh)
    return {
      items,
      running: scans.has(owner),
      done: Math.min(st.cursor, st.keywords.length),
      total: st.keywords.length,
      at: f.get()[owner]?.at ?? 0,
      offline: fresh.length === 0
    }
  }

  // 正在手动重扫：每次轮询推进一批，并把已扫到的真片源覆盖进底座
  const active = scans.get(owner)
  if (active) {
    await bite(active)
    const fresh = scans.has(owner) ? active.items : f.get()[owner]?.items ?? []
    const items = await buildPool(owner, fresh)
    return {
      items,
      running: scans.has(owner),
      done: Math.min(active.cursor, active.keywords.length),
      total: active.keywords.length,
      at: scans.has(owner) ? 0 : f.get()[owner]?.at ?? 0,
      offline: fresh.length === 0
    }
  }

  const saved = (await normalizeLive(owner, f.get()[owner]?.items ?? []))
  const items = await buildPool(owner, saved)
  return {
    items,
    running: false,
    done: 0,
    total: 0,
    at: f.get()[owner]?.at ?? 0,
    offline: saved.length === 0
  }
}
