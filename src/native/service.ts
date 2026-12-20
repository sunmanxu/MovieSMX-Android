import type {
  CatKey,
  FavoriteItem,
  HistoryGroup,
  HistoryItem,
  HomeSection,
  LiveGroup,
  PlayPayload,
  Site,
  Subscription,
  Vod,
  VodBundle,
  VodDetail
} from '@shared/types'
import { CURATED, curatedRank } from '@shared/curated'
import { detailSite, fetchText, listClasses, listSite, searchSite, searchSiteFast } from './cms'
import { loadLive } from './live'
import { PRESET_CCTV, PRESET_LIVE, PRESET_SITES } from './preset'
import { byRank, rankOf } from './siteRank'
import { followsStore, getSettings, libStore, newId, subsStore } from './stores'
import { addPrivateFavorite, filterHiddenSubs, isPrivateModeActive, recordPrivateHistory } from './privacy'

/* -------------------------------------------------------------- 订阅管理 */

interface TvBoxSite {
  key?: string
  name?: string
  api?: string
  type?: number
  enabled?: boolean
}

interface TvBoxConfig {
  sites?: TvBoxSite[]
  lives?: { name?: string; url?: string }[]
}

function toSites(raw: TvBoxSite[] | undefined, stamp: number): Site[] {
  return (raw ?? [])
    .filter((s) => typeof s.api === 'string' && /^https?:\/\//i.test(s.api.trim()))
    .map((s) => ({
      id: s.key?.trim() || newId('s'),
      name: (s.name ?? '未命名站点').trim(),
      api: (s.api ?? '').trim(),
      enabled: s.enabled !== false,
      syncedAt: stamp
    }))
}

function stableHash(text: string): string {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(36)
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '')
  } catch {
    return 'api'
  }
}

/** 苹果 CMS 单接口地址的稳定站点 ID：同一地址同步/刷新始终复用同一个 ID */
function singleApiSiteId(url: string): string {
  const host = hostOf(url).replace(/[^a-z0-9.-]/gi, '_') || 'api'
  return `api_${host}_${stableHash(url)}`
}

function singleApiSite(url: string, name: string | undefined, stamp: number): Site {
  return {
    id: singleApiSiteId(url),
    name: name?.trim() || hostOf(url) || '苹果CMS站点',
    api: url,
    enabled: true,
    syncedAt: stamp
  }
}

interface ParsedSubscription {
  sites: Site[]
  live: { name: string; url: string }[]
  singleApi: boolean
}

function parseSubscriptionText(text: string, url: string, name: string | undefined, stamp: number): ParsedSubscription {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('无法识别订阅内容：单接口需要返回苹果CMS JSON，或 TVBox 整包 JSON')
  }
  if (!raw || typeof raw !== 'object') {
    throw new Error('无法识别订阅内容：单接口需要返回苹果CMS JSON，或 TVBox 整包 JSON')
  }
  const obj = raw as Partial<TvBoxConfig> & { code?: unknown; list?: unknown; page?: unknown; total?: unknown; msg?: unknown }
  // TVBox 整包 JSON：仍走原有 sites 处理
  if (Array.isArray(obj.sites)) {
    const sites = toSites(obj.sites, stamp)
    if (!sites.length) throw new Error('这个配置里没有可用的站点（需要 sites 数组）')
    return {
      sites,
      live: (obj.lives ?? [])
        .filter((l) => typeof l.url === 'string')
        .map((l) => ({ name: l.name ?? '直播源', url: l.url as string })),
      singleApi: false
    }
  }
  const codeOk = Number(obj.code) === 1
  const hasList = Array.isArray(obj.list)
  const hasPaging = 'page' in obj && 'total' in obj && 'msg' in obj
  if (codeOk && (hasList || hasPaging)) {
    return { sites: [singleApiSite(url, name, stamp)], live: [], singleApi: true }
  }
  throw new Error('无法识别订阅内容：单接口需要返回苹果CMS JSON（code=1，包含 list 或 page/total/msg）')
}

export function listSubs(): Subscription[] {
  return filterHiddenSubs(subsStore.get())
}

export async function addSub(url: string, name?: string): Promise<Subscription> {
  const clean = url.trim()
  if (!clean) throw new Error('订阅地址不能为空')
  if (!/^https?:\/\//i.test(clean)) {
    throw new Error('平板端只支持订阅链接（http/https），本地文件请先把内容传到网上')
  }
  // 同一个地址只保留一份订阅，避免稳定站点 ID 重复出现
  const existing = subsStore.get().find((s) => s.url === clean)
  if (existing) return existing
  const text = await fetchText(clean)
  const stamp = Date.now()
  const customName = name?.trim()
  const parsed = parseSubscriptionText(text, clean, customName, stamp)
  const fallbackName = parsed.singleApi
    ? hostOf(clean)
    : clean.split('/').pop()?.replace(/\.json$/i, '') || '订阅'
  const sub: Subscription = {
    id: newId('sub'),
    name: customName || fallbackName || '订阅',
    url: clean,
    enabled: true,
    sites: parsed.sites,
    live: parsed.live,
    syncedAt: stamp
  }
  subsStore.update((list) => [...list, sub])
  return sub
}

export function removeSub(id: string): Subscription[] {
  return subsStore.update((list) => list.filter((s) => s.id !== id))
}

export function toggleSub(id: string, enabled: boolean): Subscription[] {
  return subsStore.update((list) => list.map((s) => (s.id === id ? { ...s, enabled } : s)))
}

export async function syncSub(id: string): Promise<Subscription> {
  const sub = subsStore.get().find((s) => s.id === id)
  if (!sub) throw new Error('订阅不存在')
  try {
    if (!/^https?:\/\//i.test(sub.url)) throw new Error('平板端不支持本地文件订阅')
    const text = await fetchText(sub.url)
    const stamp = Date.now()
    const parsed = parseSubscriptionText(text, sub.url, sub.name, stamp)
    // 站点 id 按 api 复用，历史记录才不会对不上；单接口仍使用稳定 api_<host>_<hash>
    const old = new Map(sub.sites.map((s) => [s.api, s]))
    const sites = parsed.sites.map((s) => ({ ...s, id: old.get(s.api)?.id ?? s.id }))
    const next: Subscription = {
      ...sub,
      sites,
      live: parsed.live,
      syncedAt: stamp,
      error: undefined
    }
    subsStore.update((list) => list.map((s) => (s.id === id ? next : s)))
    return next
  } catch (err) {
    const msg = (err as Error).message
    subsStore.update((list) => list.map((s) => (s.id === id ? { ...s, error: msg } : s)))
    throw err
  }
}

export async function syncAll(): Promise<Subscription[]> {
  const subs = subsStore.get()
  await Promise.allSettled(subs.map((s) => syncSub(s.id)))
  return subsStore.get()
}

export function activeSites(): Site[] {
  const list = filterHiddenSubs(subsStore.get())
    .filter((s) => s.enabled)
    .flatMap((s) => s.sites)
    .filter((s) => s.enabled)
  // 能直连的站排前面：首页、搜索聚合、自动换源都按这个顺序挑
  return byRank(list)
}

/* ------------------------------------------------------------------ 缓存 */

const cache = new Map<string, { at: number; data: unknown }>()
const inflight = new Map<string, Promise<unknown>>()

function cached<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < ttl) return Promise.resolve(hit.data as T)
  const running = inflight.get(key)
  if (running) return running as Promise<T>
  const p = load()
    .then((data) => {
      cache.set(key, { at: Date.now(), data })
      return data
    })
    .finally(() => inflight.delete(key))
  inflight.set(key, p)
  return p
}

/* ------------------------------------------------------------------ 首页 */

const HOME_BUCKETS: { title: string; match: RegExp }[] = [
  { title: '动漫', match: /(动漫|动画|番剧|国漫|日漫)/ },
  { title: '综艺', match: /(综艺|真人秀|脱口秀)/ },
  { title: '纪录片', match: /(纪录)/ },
  { title: '电影', match: /(电影|片$)/ },
  { title: '电视剧', match: /(剧|连续)/ }
]

function bucketOf(typeName: string): string | null {
  const name = typeName.trim()
  if (!name) return null
  for (const b of HOME_BUCKETS) if (b.match.test(name)) return b.title
  return null
}

/* 分类/首页片流不展示的成人向类型；单独搜索片名不受影响 */
const BLOCKED_TYPE = /(伦理|色情|情色|三级|福利|理论片|成人|写真|热舞|女优|(^|[^a-z])av([^a-z]|$))/i

function isBlockedType(name?: string): boolean {
  return BLOCKED_TYPE.test(String(name ?? ''))
}

export async function home(): Promise<HomeSection[]> {
  const sites = activeSites().slice(0, 3)
  const limit = getSettings().homeLimit

  const pages = await Promise.all(
    sites.flatMap((site) =>
      [1, 2].map((pg) =>
        cached(`list:${site.id}:${pg}`, 10 * 60_000, () => listSite(site, pg)).catch(() => [] as Vod[])
      )
    )
  )

  const seen = new Set<string>()
  const all: Vod[] = []
  for (const list of pages) {
    for (const vod of list) {
      if (isBlockedType(vod.typeName)) continue
      const key = `${vod.siteId}-${vod.vodId}`
      if (seen.has(key) || !vod.pic) continue
      seen.add(key)
      all.push(vod)
    }
  }
  if (!all.length) return []

  const buckets = new Map<string, Vod[]>()
  const byType = new Map<string, Vod[]>()
  for (const vod of all) {
    const b = bucketOf(vod.typeName)
    if (b) {
      const arr = buckets.get(b) ?? []
      if (arr.length < limit) arr.push(vod)
      buckets.set(b, arr)
    }
    if (vod.typeName) {
      const arr = byType.get(vod.typeName) ?? []
      arr.push(vod)
      byType.set(vod.typeName, arr)
    }
  }

  const sections: HomeSection[] = [{ key: 'latest', title: '最新上线', items: all.slice(0, limit) }]

  for (const b of HOME_BUCKETS) {
    if (sections.length >= 4) break
    const items = buckets.get(b.title)
    if (items && items.length >= 4) sections.push({ key: `b-${b.title}`, title: b.title, items })
  }

  if (sections.length < 4) {
    const extra = [...byType.entries()]
      .filter(([name]) => !HOME_BUCKETS.some((b) => b.title === name))
      .sort((a, b) => b[1].length - a[1].length)
    for (const [name, items] of extra) {
      if (sections.length >= 4) break
      if (items.length < 8) continue
      sections.push({ key: `t-${name}`, title: name, items: items.slice(0, limit) })
    }
  }

  if (sections.length) writeHomeCache(sections)
  return sections
}

const HOME_CACHE_KEY = 'moviesmx:home-cache'

function writeHomeCache(sections: HomeSection[]): void {
  try {
    localStorage.setItem(HOME_CACHE_KEY, JSON.stringify({ at: Date.now(), sections }))
  } catch {
    /* 写不进去只是少了预填，不影响功能 */
  }
}

/** 上次的首页片单，超过三天就不要了 */
export function homeCached(): HomeSection[] {
  try {
    const raw = localStorage.getItem(HOME_CACHE_KEY)
    if (!raw) return []
    const data = JSON.parse(raw) as { at?: number; sections?: HomeSection[] }
    if (!data.at || Date.now() - data.at > 3 * 86400_000) return []
    if (Array.isArray(data.sections)) {
      return data.sections
        .map((s) => {
          if (isBlockedType(s.title)) return { ...s, items: [] }
          return { ...s, items: (s.items ?? []).filter((v) => !isBlockedType(v.typeName)) }
        })
        .filter((s) => s.items?.length)
    }
    return []
  } catch {
    return []
  }
}

/* ------------------------------------------------------------------ 分类 */

export const CATS: { key: CatKey; title: string }[] = [
  { key: 'movie', title: '电影' },
  { key: 'tv', title: '剧集' },
  { key: 'show', title: '综艺' },
  { key: 'anime', title: '动漫' },
  { key: 'doc', title: '纪录片' }
]

const CAT_RULES: { key: CatKey; test: RegExp }[] = [
  { key: 'doc', test: /(纪录|记录|紀録|紀錄)/ },
  { key: 'anime', test: /(动漫|动画|番剧|国漫|漫畫|漫画)/ },
  { key: 'show', test: /(综艺|真人秀|脱口秀|訪談|访谈)/ },
  { key: 'tv', test: /(剧|劇)/ },
  { key: 'movie', test: /(电影|片)/ }
]

function catOf(name: string): CatKey | null {
  for (const rule of CAT_RULES) if (rule.test.test(name)) return rule.key
  return null
}

interface SiteClass {
  id: string
  pid: string
  name: string
}

const CLASS_LS = 'moviesmx.classes.v1'
const CLASS_TTL = 6 * 60 * 60_000

interface ClassEntry {
  at: number
  types: SiteClass[]
}

const classCache = new Map<string, ClassEntry>()

/** 站点分类表落盘：重启后直接读，省掉一整轮接口往返（首屏快一拍） */
function hydrateClasses(): void {
  if (classCache.size) return
  try {
    const raw = localStorage.getItem(CLASS_LS)
    if (!raw) return
    const db = JSON.parse(raw) as Record<string, ClassEntry>
    for (const id of Object.keys(db)) {
      const e = db[id]
      if (e && Array.isArray(e.types) && e.types.length && Number(e.at)) classCache.set(id, e)
    }
  } catch {
    /* 坏数据当没有 */
  }
}

function saveClasses(): void {
  try {
    const out: Record<string, ClassEntry> = {}
    for (const [id, e] of classCache) if (e.types.length) out[id] = e
    localStorage.setItem(CLASS_LS, JSON.stringify(out))
  } catch {
    /* 配额满了算了，内存里还有 */
  }
}

async function siteClasses(site: Site): Promise<SiteClass[]> {
  hydrateClasses()
  const hit = classCache.get(site.id)
  if (hit && Date.now() - hit.at < CLASS_TTL) return hit.types
  try {
    const types = await listClasses(site)
    classCache.set(site.id, { at: Date.now(), types })
    if (types.length) saveClasses()
    return types
  } catch {
    // 失败也记一下（内存），免得同一次启动里反复重试拖慢首屏；空的不落盘
    classCache.set(site.id, { at: Date.now(), types: [] })
    return []
  }
}

async function bucketTypes(site: Site, bucket: CatKey): Promise<string[]> {
  const types = await siteClasses(site)
  const picked = new Set<string>()
  for (const t of types) {
    if (isBlockedType(t.name)) continue
    if (catOf(t.name) !== bucket) continue
    const hasChild = types.some((c) => c.pid === t.id)
    if (!hasChild) picked.add(t.id)
  }
  if (!picked.size) {
    for (const t of types) {
      if (isBlockedType(t.name)) continue
      if (catOf(t.name) === bucket) picked.add(t.id)
    }
  }
  return [...picked]
}

const SOFT_WAIT = 3800

export async function categoryFeed(
  bucket: CatKey,
  page = 0,
  onPartial?: (feed: { items: Vod[]; hasMore: boolean }) => void
): Promise<{ items: Vod[]; hasMore: boolean }> {
  const sites = activeSites().slice(0, 6)
  if (!sites.length) return { items: [], hasMore: false }

  const items: Vod[] = []
  const seenItem = new Set<string>()
  const byName = new Map<string, Vod>()
  let full = false

  const absorb = (value: Vod[]): void => {
    if (value.length >= 15) full = true
    let added = false
    for (const vod of value) {
      if (!vod.pic) continue
      if (isBlockedType(vod.typeName)) continue
      const ik = `${vod.siteId}-${vod.vodId}`
      if (seenItem.has(ik)) continue
      let nk = nameKey(vod.name)
      if (vod.year) nk += `#${vod.year}`
      if (!nk) continue
      const kept = byName.get(nk)
      if (kept) {
        if (!kept.score && vod.score) kept.score = vod.score
        if (!kept.year && vod.year) kept.year = vod.year
        if (!kept.remarks && vod.remarks) kept.remarks = vod.remarks
        seenItem.add(ik)
        continue
      }
      seenItem.add(ik)
      byName.set(nk, vod)
      items.push(vod)
      added = true
    }
    if (added && onPartial) onPartial({ items: items.slice(), hasMore: full && page < 60 })
  }

  /*
   * 每个站各走各的：分类表 → 该分类第 N 个细分类 → 片单。
   * 以前要等六个站的分类表全部回来才发片单请求，一个站卡 10 秒整页就跟着等 10 秒。
   * 现在谁先回来先铺谁的片（先到的在前，后来的往后接），慢站不挡快站。
   */
  let started = 0
  let done = 0
  const tasks = sites.map(async (site) => {
    try {
      const types = await bucketTypes(site, bucket)
      if (!types.length) return
      const typeId = types[page % types.length]
      const pg = 1 + Math.floor(page / types.length)
      started++
      try {
        const v = await cached(`cat:${site.id}:${typeId}:${pg}`, 5 * 60_000, () =>
          listSite(site, pg, typeId, 7000)
        )
        if (v.length) absorb(v)
      } finally {
        done++
      }
    } catch {
      /* 单站失败不影响其他站 */
    }
  })
  const allDone = Promise.all(tasks)
  await Promise.race([allDone, new Promise((r) => setTimeout(r, SOFT_WAIT))])
  void allDone
  if (!items.length) await allDone
  // 还有站没回来：后面可能还有货，留着继续往下滚
  if (started > done) full = true
  return { items, hasMore: full && page < 60 }
}

const WARM_CATS: CatKey[] = ['movie', 'tv', 'show', 'anime', 'doc']

export async function warmFeeds(onItems?: (list: Vod[]) => void): Promise<void> {
  if (!activeSites().length) return
  await Promise.all(
    WARM_CATS.map(async (cat, i) => {
      if (i > 0) await new Promise((r) => setTimeout(r, i * 350))
      try {
        const res = await categoryFeed(cat, 0)
        if (res.items.length && onItems) onItems(res.items)
      } catch {
        /* 某个分类抽风不影响其它四个 */
      }
    })
  )
}

/* --------------------------------------------------------- 精选好片（名作墙） */

const MIX_KEY = 'moviesmx.mix.v1'
const MIX_TRY_KEY = 'moviesmx.mix.try'
const MIX_TTL = 30 * 60_000
const MIX_DISK_TTL = 24 * 3600_000

function rand32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffled<T>(arr: T[], seed: number): T[] {
  const rnd = rand32(seed)
  const out = arr.slice()
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    const t = out[i]
    out[i] = out[j]
    out[j] = t
  }
  return out
}

/** 搜到的片名得对得上片单那一条：只认同名或续集/副标题，别让「燃烧」搜出「燃烧吧！爸爸」 */
function nameHit(found: string, want: string): boolean {
  const a = nameKey(found)
  const b = nameKey(want)
  if (!a || !b) return false
  if (a === b) return true
  const raw = String(found).trim()
  const target = String(want).trim()
  if (!target || !raw.startsWith(target)) return false
  const rest = raw.slice(target.length).trim()
  if (!rest) return true
  return /^([0-9]{1,2}|第[0-9一二三四五六七八九十百]{1,3}[季部集篇]|[：:\-—·（(【\[])/.test(rest)
}

/** 片单去重（原表里有重复片名），并打上原始排名 */
const MIX_POOL = (() => {
  const seen = new Set<string>()
  const out: { name: string; rank: number }[] = []
  for (const it of CURATED) {
    const k = nameKey(it.name)
    if (!k || seen.has(k)) continue
    seen.add(k)
    out.push({ name: it.name, rank: it.rank ?? 9999 })
  }
  return out
})()

interface MixDisk {
  at: number
  data: Vod[]
}

function readMixDisk(): MixDisk | null {
  try {
    const raw = localStorage.getItem(MIX_KEY)
    if (!raw) return null
    const db = JSON.parse(raw) as Partial<MixDisk>
    if (db && Array.isArray(db.data) && db.data.length && Number(db.at)) {
      return { at: Number(db.at), data: db.data }
    }
  } catch {
    /* 坏数据当没有 */
  }
  return null
}

function writeMixDisk(data: Vod[]): void {
  try {
    localStorage.setItem(MIX_KEY, JSON.stringify({ at: Date.now(), data }))
  } catch {
    /* 配额满了算了 */
  }
}

const mixMem = new Map<string, { at: number; data: Vod[] }>()
let mixRefreshing = false

async function buildMix(
  cap: number,
  salt: number,
  seed: number,
  key: string,
  onPartial?: (list: Vod[]) => void
): Promise<Vod[]> {
  const sites = activeSites().slice(0, 6)
  if (!sites.length || !MIX_POOL.length) return []

  // 候选池按名气排好；多留余量，但搜够 cap 个就停，避免把站点请求量打满
  const want = shuffled(MIX_POOL, seed)
    .slice(0, Math.min(MIX_POOL.length, Math.max(cap * 2, 54)))
    .sort((a, b) => a.rank - b.rank)

  // 平板实测非凡资源搜索响应约 1s 且名作命中率高，但播放 CDN 可能 403，
  // 所以只把它放在搜索第一位抢首屏；其余仍优先能直连播放的站。
  const ffzy = sites.find((s) => s.api.includes('ffzyapi'))
  const useSites = [...(ffzy ? [ffzy] : []), ...sites.filter((s) => s !== ffzy).slice(0, 4)]
  const out: Vod[] = []
  const taken = new Set<string>()
  let emitTimer = 0

  const emit = () => {
    if (!onPartial) return
    if (emitTimer) return
    emitTimer = window.setTimeout(() => {
      emitTimer = 0
      onPartial(out.slice().sort((a, b) => curatedRank(a.name) - curatedRank(b.name)).slice(0, cap))
    }, 60)
  }

  /**
   * 一个片名在 4 个站并行搜，谁先返回匹配结果就用谁。
   * 单站只打 videolist 单接口（searchSiteFast），超时 4.5s 不重试：
   * 4×10 并发约等于搜索页同时请求量，但 30 部名作能在一两批内到齐。
   */
  const pick = (name: string): Promise<void> =>
    new Promise((resolve) => {
      if (out.length >= cap) return resolve()
      let pending = useSites.length
      let settled = false
      const finish = () => {
        pending -= 1
        if (pending <= 0) resolve()
      }
      for (const site of useSites) {
        searchSiteFast(site, name, 4500)
          .then((list) => {
            if (settled) return
            const ok = list.filter((v) => v.pic && v.name && v.vodId)
            const got =
              ok.find((v) => nameKey(v.name) === nameKey(name)) ?? ok.find((v) => nameHit(v.name, name))
            if (!got) return finish()
            settled = true
            const nk = nameKey(got.name)
            if (out.length < cap && !taken.has(nk)) {
              taken.add(nk)
              out.push(got)
              emit()
            }
            resolve()
          })
          .catch(() => {
            if (!settled) finish()
          })
      }
    })

  // 限制同时搜的片名数量，稳稳地 streaming：每搜到一个立刻吐给界面，不等整批
  let cursor = 0
  const CONCURRENCY = 14
  const worker = async (): Promise<void> => {
    while (out.length < cap) {
      const idx = cursor++
      if (idx >= want.length) return
      await pick(want[idx].name)
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, want.length) }, () => worker())
  )

  if (emitTimer) {
    window.clearTimeout(emitTimer)
    emitTimer = 0
  }
  out.sort((a, b) => curatedRank(a.name) - curatedRank(b.name))
  const result = out.slice(0, cap)
  if (result.length) {
    mixMem.set(key, { at: Date.now(), data: result })
    if (salt === 0) writeMixDisk(result)
  }
  if (onPartial && result.length) onPartial(result)
  return result
}

export async function curatedMixPicks(
  n = 30,
  salt = 0,
  onPartial?: (list: Vod[]) => void
): Promise<Vod[]> {
  const cap = Math.max(1, Math.min(60, n))
  const slot = Math.floor(Date.now() / (10 * 60_000))
  const seed = slot * 37 + salt * 911
  const key = `mix:${cap}:${seed}`

  const mem = mixMem.get(key)
  if (mem && Date.now() - mem.at < MIX_TTL) return mem.data.slice(0, cap)

  // 上次算好的缓存无条件先秒开（哪怕只有几条也比空等强），不够满/过期再后台补
  if (salt === 0) {
    const disk = readMixDisk()
    if (disk && disk.data.length) {
      const age = Date.now() - disk.at
      const valid = disk.data.filter((v) => v && v.pic && v.siteId && v.vodId)
      if (valid.length) {
        mixMem.set(key, { at: Date.now(), data: valid })
        const needMore = valid.length < Math.min(cap, 20) || age >= MIX_DISK_TTL
        let lastTry = 0
        try {
          lastTry = Number(localStorage.getItem(MIX_TRY_KEY) || 0)
        } catch {
          /* ignore */
        }
        if (needMore && !mixRefreshing && Date.now() - lastTry > 15 * 60_000) {
          mixRefreshing = true
          try {
            localStorage.setItem(MIX_TRY_KEY, String(Date.now()))
          } catch {
            /* ignore */
          }
          const base = valid.slice()
          window.setTimeout(() => {
            void buildMix(cap, 0, seed, key, (part) => {
              if (!onPartial) return
              const seen = new Set(base.map((v) => nameKey(v.name)))
              const merged = base.slice()
              for (const v of part) {
                const k = nameKey(v.name)
                if (seen.has(k)) continue
                seen.add(k)
                merged.push(v)
              }
              merged.sort((a, b) => curatedRank(a.name) - curatedRank(b.name))
              onPartial(merged.slice(0, cap))
            })
              .catch(() => undefined)
              .finally(() => {
                mixRefreshing = false
              })
          }, 3000)
        }
        return valid.slice(0, cap)
      }
    }
  }

  return buildMix(cap, salt, seed, key, onPartial)
}

/* ------------------------------------------------------------------ 搜索 */

export function nameKey(name: string): string {
  return name
    .replace(/[\s·:：\-—_,，.。!！?？'"“”‘’()（）[\]【】《》〈〉「」『』]/g, '')
    .toLowerCase()
}

/** 搜索词清理：去掉书名号、引号这类标点，避免用户输入《武林外传》时站点搜不到 */
export function cleanSearchKeyword(raw: string): string {
  return raw
    .replace(/[《》〈〉「」『』【】\[\]"“”'‘’]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function bundleOf(all: Vod[]): VodBundle[] {
  // 同一部片的多个站里，把能直连的站排前面，自动换源第一枪就打在能播的站上
  const rank = new Map(activeSites().map((s) => [s.id, rankOf(s.api)]))
  const items = [...all].sort(
    (a, b) => (rank.get(a.siteId) ?? 1) - (rank.get(b.siteId) ?? 1)
  )
  const map = new Map<string, VodBundle>()
  for (const vod of items) {
    const key = nameKey(vod.name)
    if (!key) continue
    const bundle = map.get(key)
    if (!bundle) {
      map.set(key, {
        name: vod.name,
        pic: vod.pic,
        remarks: vod.remarks,
        year: vod.year,
        items: [vod]
      })
    } else {
      if (!bundle.pic) bundle.pic = vod.pic
      bundle.items.push(vod)
    }
  }
  return [...map.values()].sort((a, b) => {
    if (a.items.length !== b.items.length) return b.items.length - a.items.length
    return a.name.localeCompare(b.name, 'zh-CN')
  })
}

/** 搜索相关性：只保留片名/别名/演员/导演里确实包含关键词的条目，防止个别站忽略 wd 返回整页新片 */
function isSearchRelevant(v: Vod, keyword: string): boolean {
  const tokens = keyword
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean)
  if (!tokens.length) return true
  const hay = [v.name, v.sub, v.actor, v.director]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
  return tokens.every((t) => hay.includes(t))
}

export async function search(
  wd: string,
  onChunk?: (bundles: VodBundle[]) => void
): Promise<VodBundle[]> {
  const keyword = cleanSearchKeyword(wd)
  if (!keyword) return []
  const sites = activeSites()
  const all: Vod[] = []
  await Promise.all(
    sites.map(async (site) => {
      try {
        const list = (await searchSite(site, keyword)).filter((v) =>
          isSearchRelevant(v, keyword)
        )
        if (list.length) {
          all.push(...list)
          onChunk?.(bundleOf(all))
        }
      } catch {
        /* 单个站点挂了不影响其他 */
      }
    })
  )
  return bundleOf(all)
}

/* ------------------------------------------------------------ 详情 / 播放 */

/** 等一组候选里第一个真正带选集的详情，其余结果丢弃即可 */
function firstWithLines(jobs: Promise<VodDetail | null>[]): Promise<VodDetail | null> {
  if (!jobs.length) return Promise.resolve(null)
  return new Promise((resolve) => {
    let left = jobs.length
    let done = false
    for (const job of jobs) {
      job.then(
        (d) => {
          if (done) return
          if (d?.lines?.some((l) => l.episodes?.length)) {
            done = true
            resolve(d)
            return
          }
          left -= 1
          if (left === 0) {
            done = true
            resolve(null)
          }
        },
        () => {
          if (done) return
          left -= 1
          if (left === 0) {
            done = true
            resolve(null)
          }
        }
      )
    }
  })
}

/** 当前源拿不到选集时，按片名并行问所有站点，谁先搜到同名条目并返回选集就用谁（不等慢站） */
function fallbackDetail(name: string, skipSiteId: string, skipVodId: string): Promise<VodDetail | null> {
  const clean = name.trim()
  if (!clean) return Promise.resolve(null)
  const key = nameKey(clean)
  const sites = activeSites()
  if (!sites.length) return Promise.resolve(null)
  return new Promise((resolve) => {
    let left = sites.length
    let done = false
    const finish = (d: VodDetail | null): void => {
      if (done) return
      done = true
      resolve(d)
    }
    for (const site of sites) {
      const run = async (): Promise<VodDetail | null> => {
        const list = await searchSite(site, clean, 3500, 0)
        const matches = list
          .filter((v) => {
            if (v.siteId === skipSiteId && v.vodId === skipVodId) return false
            const nk = nameKey(v.name)
            return nk === key || nk.includes(key) || key.includes(nk)
          })
          .sort((a, b) => {
            const ae = nameKey(a.name) === key ? 0 : 1
            const be = nameKey(b.name) === key ? 0 : 1
            return ae - be
          })
        if (!matches.length) return null
        const jobs = matches.slice(0, 2).map((v) => detailSite(site, v.vodId).catch(() => null))
        return firstWithLines(jobs)
      }
      run().then(
        (d) => {
          if (done) return
          if (d?.lines?.some((l) => l.episodes?.length)) {
            finish(d)
            return
          }
          left -= 1
          if (left === 0) finish(null)
        },
        () => {
          if (done) return
          left -= 1
          if (left === 0) finish(null)
        }
      )
    }
  })
}

export async function detail(siteId: string, vodId: string, hintName = '', force = false): Promise<VodDetail | null> {
  const site = activeSites().find((s) => s.id === siteId)
  if (!site) throw new Error('站点不存在或已被禁用')
  const key = `detail:${siteId}:${vodId}`
  const ttl = 5 * 60_000
  const hit = cache.get(key)
  if (!force && hit && Date.now() - hit.at < ttl) {
    const old = hit.data as VodDetail | null
    if (old?.lines?.length) return old
    cache.delete(key)
  }

  const load = async (): Promise<VodDetail | null> => {
    let first: VodDetail | null = null
    let firstErr: unknown = null
    try {
      first = await detailSite(site, vodId)
    } catch (e) {
      firstErr = e
    }
    if (first?.lines?.some((l) => l.episodes?.length)) return first

    const name = first?.name || hintName
    const jobs: Promise<VodDetail | null>[] = []
    if (first) {
      // 同一个站点换一种接口参数再问一次（有的采集站只对 videolist 返回选集）
      jobs.push(detailSite(site, vodId, 'videolist').catch(() => null))
    } else {
      // 源站超时/报错：稍等重试一次，同时拿片名去其它站兜底
      jobs.push(
        new Promise<VodDetail | null>((resolve) => {
          window.setTimeout(() => {
            detailSite(site, vodId).then(resolve, () => resolve(null))
          }, 350)
        })
      )
    }
    if (name) jobs.push(fallbackDetail(name, siteId, vodId))
    const alt = await firstWithLines(jobs)
    if (alt?.lines?.some((l) => l.episodes?.length)) return alt
    if (first) return first
    throw firstErr ?? new Error('站点没返回选集')
  }

  const running = inflight.get(key)
  let data: VodDetail | null
  if (running) {
    data = (await running) as VodDetail
  } else {
    const job = load()
    inflight.set(key, job)
    try {
      data = await job
    } finally {
      inflight.delete(key)
    }
  }
  if (data?.lines?.length) cache.set(key, { at: Date.now(), data })
  return data
}

export async function playPayload(siteId: string, vodId: string, hintName = ''): Promise<PlayPayload> {
  const site = activeSites().find((s) => s.id === siteId)
  if (!site) return { detail: null, others: [], error: '站点不存在或已被禁用' }
  let vod: VodDetail | null = null
  try {
    vod = await detail(siteId, vodId, hintName)
  } catch (e) {
    return { detail: null, others: [], error: String((e as Error)?.message || '片源没响应') }
  }
  if (!vod) return { detail: null, others: [], error: '站点没返回这部影片' }
  const realSite = activeSites().find((s) => s.id === vod.siteId) || site
  return { detail: vod, others: [], siteApi: realSite.api }
}

export async function otherSources(siteId: string, vodId: string, name: string): Promise<Vod[]> {
  const clean = name.trim()
  if (!clean) return []
  try {
    const bundles = await cached(`search:${nameKey(clean)}`, 5 * 60_000, () => search(clean))
    const bundle = bundles.find((b) => nameKey(b.name) === nameKey(clean))
    return (bundle?.items ?? []).filter((v) => !(v.siteId === siteId && v.vodId === vodId))
  } catch {
    return []
  }
}

/* ------------------------------------------------------------------ 片库 */

export function historyGroups(): HistoryGroup[] {
  const groups = new Map<string, HistoryGroup>()
  for (const item of libStore.get().history) {
    const key = nameKey(item.name)
    const g = groups.get(key)
    if (!g) {
      groups.set(key, { key, name: item.name, pic: item.pic, items: [item] })
    } else if (!g.pic) {
      g.pic = item.pic
      g.items.push(item)
    } else {
      g.items.push(item)
    }
  }
  const list = [...groups.values()]
  for (const g of list) g.items.sort((a, b) => b.updatedAt - a.updatedAt)
  return list.sort((a, b) => (b.items[0]?.updatedAt ?? 0) - (a.items[0]?.updatedAt ?? 0))
}

export function recordHistory(item: HistoryItem): HistoryItem[] {
  // 正在追的剧看到了新的集数：同步推进“已看”，首页/追剧页的红点能立刻消掉
  if (item.epIndex >= 0) {
    followsStore.update((list) =>
      list.map((f) => {
        if (f.siteId !== item.siteId || f.vodId !== item.vodId) return f
        const ep = item.epIndex + 1
        if (ep <= f.seenCount) return f
        const latest = Math.max(f.latestCount, ep)
        return {
          ...f,
          seenCount: ep,
          // 已经看到最新一集：红点自动消掉
          readCount: ep >= f.latestCount ? Math.max(f.readCount ?? 0, latest) : f.readCount,
          latestCount: latest
        }
      })
    )
  }
  // 私密观看模式：进度只写隐私空间，不进普通历史 / 继续观看
  if (isPrivateModeActive()) {
    recordPrivateHistory({ ...item, updatedAt: Date.now() })
    return libStore.get().history
  }
  return libStore.update((lib) => {
    const rest = lib.history.filter(
      (h) =>
        !(
          h.siteId === item.siteId &&
          h.vodId === item.vodId &&
          h.lineIndex === item.lineIndex &&
          h.epIndex === item.epIndex
        )
    )
    return { ...lib, history: [{ ...item, updatedAt: Date.now() }, ...rest].slice(0, 300) }
  }).history
}

export function removeHistory(siteId: string, vodId: string): HistoryItem[] {
  return libStore.update((lib) => ({
    ...lib,
    history: lib.history.filter((h) => !(h.siteId === siteId && h.vodId === vodId))
  })).history
}

export function clearHistory(): void {
  libStore.update((lib) => ({ ...lib, history: [] }))
}

export function favorites(): FavoriteItem[] {
  return [...libStore.get().favorites].sort((a, b) => b.addedAt - a.addedAt)
}

export function addFavorite(item: FavoriteItem): FavoriteItem[] {
  // 隐私观看模式：收藏只进隐私空间，不污染普通收藏列表
  if (isPrivateModeActive()) {
    addPrivateFavorite(item)
    return favorites()
  }
  libStore.update((lib) => ({
    ...lib,
    favorites: [
      { ...item, addedAt: Date.now() },
      ...lib.favorites.filter((f) => !(f.siteId === item.siteId && f.vodId === item.vodId))
    ]
  }))
  return favorites()
}

export function removeFavorite(siteId: string, vodId: string): FavoriteItem[] {
  libStore.update((lib) => ({
    ...lib,
    favorites: lib.favorites.filter((f) => !(f.siteId === siteId && f.vodId === vodId))
  }))
  return favorites()
}

/* ------------------------------------------------------------------ 直播 */

export async function live(refresh = false): Promise<LiveGroup[]> {
  const key = 'live:all'
  if (refresh) cache.delete(key)
  return cached(key, 30 * 60_000, async () => {
    const sources = subsStore
      .get()
      .filter((s) => s.enabled)
      .flatMap((s) => s.live)
    const groups: LiveGroup[] = []
    // 内置央视 1~17 补充源放最前面：同名频道优先走这两年被验证可播的直链
    if (PRESET_CCTV.length) {
      groups.push({
        name: '内置源·央视频道',
        channels: PRESET_CCTV.map((c) => ({ ...c }))
      })
    }
    for (const src of sources) {
      try {
        const parsed = await loadLive(src.url)
        for (const g of parsed) groups.push({ name: `${src.name}·${g.name}`, channels: g.channels })
      } catch {
        /* 单个直播源挂掉不影响别的 */
      }
    }
    return groups
  })
}

/* -------------------------------------------------------------- 首次启动 */

/** 没有任何订阅时，落一条内置源 */
export function seedPreset(): void {
  if (subsStore.get().length > 0) return
  const stamp = Date.now()
  subsStore.set([
    {
      id: newId('sub'),
      name: '内置源 · 公开采集站',
      url: '',
      enabled: true,
      sites: PRESET_SITES.map((s) => ({
        id: s.key,
        name: s.name,
        api: s.api,
        enabled: true,
        syncedAt: stamp
      })),
      live: PRESET_LIVE,
      syncedAt: stamp
    }
  ])
}
