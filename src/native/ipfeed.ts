import type { Vod } from '@shared/types'
import { ipKeywords, ipTagOf } from '@shared/ipdb'
import { searchSite } from './cms'
import { activeSites } from './service'
import { JsonFile } from './store'
import { staticIpPool } from './ipstatic'

/**
 * 漫威 / DC 分类的片池（逻辑与桌面版 ipfeed.ts 一致）。
 *
 * 采集站没有「漫威」「DC」这种分类，只能拿系列名去各站搜索接口搜一遍，
 * 再用内置规则表（@shared/ipdb）核对片名，认准了才收。
 *
 * 扫描切成小份：每次前端来问，就顺手多扫几个关键词（最多 6 个），
 * 扫完一份立刻返回，界面边扫边出片，进度不回退。
 *
 * 和桌面版唯一的区别：封面优先用打进包里的内置封面池（public/ipcovers，
 * 文件名就是原图 URL 的 sha1），命中就把 pic 直接指到本地文件 —— 零网络、零灰块。
 * 没命中的照旧走图床原图。
 */

type Owner = 'marvel' | 'dc'

interface Pool {
  at: number
  items: Vod[]
}

const TTL = 12 * 3600_000
/** 扫几个站：5 个刚好覆盖到能用的站，又不会把请求量拉爆 */
const SCAN_SITES = 4
/** 一次调用扫几个关键词 */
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
  // WebView 的 crypto.subtle 在 http://localhost 下可用；万一没有就退回不下本地图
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

/* ------------------------------------------------ 扫描 */

function dedupe(list: Vod[]): Vod[] {
  const merged = new Map<string, Vod>()
  for (const v of list) {
    const k = `${v.ip?.owner}|${v.ip?.series}|${v.ip?.no}|${v.year ?? ''}`
    const had = merged.get(k)
    if (!had || (!had.pic && v.pic)) merged.set(k, v)
  }
  return [...merged.values()]
}

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T | null): Promise<T | null> {
  return Promise.race([
    p.catch(() => fallback),
    new Promise<T | null>((r) => setTimeout(() => r(null), ms))
  ])
}

const deadSites = new Set<string>()

function pickSites(): { id: string; name: string; api: string }[] {
  const all = activeSites()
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
    f.update((all) => ({ ...all, [st.owner]: { at: Date.now(), items: dedupe(st.items) } }))
    scans.delete(st.owner)
  }
}

export interface IpFeedResult {
  items: Vod[]
  running: boolean
  done: number
  total: number
  /** 缓存时间戳，0 表示还没扫过 */
  at: number
  /** 这批是包里焊着的片单（线上没搜到 / 断网时的兜底） */
  offline?: boolean
}

/**
 * 线上一条都没扫到（断网、片源全挂、或者刚从冷启动打开）就先铺内置片单，
 * 至少海报墙是满的；等扫到了真卡片再自然换掉。
 */
async function fallback(owner: Owner, items: Vod[]): Promise<{ items: Vod[]; offline: boolean }> {
  if (items.length) return { items, offline: false }
  const pack = await staticIpPool(owner)
  return { items: pack, offline: pack.length > 0 }
}

/**
 * 内置片单在台上时，隔一会儿再试一遍线上 —— 断网打开、之后连上网，
 * 页面自己就能换回真卡片，不用手动点「重扫」。
 * 两次重试至少隔 25 秒：轮询是 250ms 一次，不挡一下会空转。
 */
const RETRY_GAP = 25_000
const retryNext = new Map<Owner, number>()

/** 前端轮询入口：有新鲜缓存就直接给，没有就顺手扫一小批再给 */
export async function ipFeed(owner: Owner, force = false): Promise<IpFeedResult> {
  const f = await store()
  const pool = f.get()[owner]
  if (!force && pool && Date.now() - pool.at < TTL) {
    const r = await fallback(owner, pool.items)
    if (r.offline) {
      // 缓存里一条真片都没有：当成还没扫过，到点再试一轮，别让内置片单焊死在这儿
      if (Date.now() >= (retryNext.get(owner) ?? 0)) {
        retryNext.set(owner, Date.now() + RETRY_GAP)
        scans.delete(owner)
        f.update((all) => {
          const next = { ...all }
          delete next[owner]
          return next
        })
        return { items: r.items, running: true, done: 0, total: 0, at: pool.at, offline: true }
      }
      return { items: r.items, running: true, done: 0, total: 0, at: pool.at, offline: true }
    }
    retryNext.delete(owner)
    return { items: r.items, running: false, done: 0, total: 0, at: pool.at }
  }

  if (force) {
    scans.delete(owner)
    retryNext.delete(owner)
    f.update((all) => {
      const next = { ...all }
      delete next[owner]
      return next
    })
  }

  const st = stateOf(owner)
  await bite(st)

  const fresh = f.get()[owner]
  if (!scans.has(owner) && fresh) {
    const r = await fallback(owner, fresh.items)
    if (r.offline) {
      // 这一轮扫下来一条真片都没有：同样当成没扫过，到点再试
      if (Date.now() >= (retryNext.get(owner) ?? 0)) {
        retryNext.set(owner, Date.now() + RETRY_GAP)
        scans.delete(owner)
        f.update((all) => {
          const next = { ...all }
          delete next[owner]
          return next
        })
      }
      return {
        items: r.items,
        running: true,
        done: 0,
        total: st.keywords.length,
        at: fresh.at,
        offline: true
      }
    }
    retryNext.delete(owner)
    return {
      items: r.items,
      running: false,
      done: st.keywords.length,
      total: st.keywords.length,
      at: fresh.at
    }
  }
  const r = await fallback(owner, dedupe(st.items))
  if (!r.offline) retryNext.delete(owner)
  return {
    items: r.items,
    running: true,
    done: Math.min(st.cursor, st.keywords.length),
    total: st.keywords.length,
    at: 0,
    offline: r.offline
  }
}
