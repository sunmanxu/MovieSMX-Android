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
import { detailSite, fetchText, listClasses, listSite, searchSite } from './cms'
import { loadLive } from './live'
import { PRESET_LIVE, PRESET_SITES } from './preset'
import { byRank, rankOf } from './siteRank'
import { getSettings, libStore, newId, subsStore } from './stores'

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

export function listSubs(): Subscription[] {
  return subsStore.get()
}

export async function addSub(url: string, name?: string): Promise<Subscription> {
  const clean = url.trim()
  if (!clean) throw new Error('订阅地址不能为空')
  if (!/^https?:\/\//i.test(clean)) {
    throw new Error('平板端只支持订阅链接（http/https），本地文件请先把内容传到网上')
  }
  const text = await fetchText(clean)
  const json = JSON.parse(text) as TvBoxConfig
  if (!Array.isArray(json.sites) || json.sites.length === 0) {
    throw new Error('这个配置里没有可用的站点（需要 sites 数组）')
  }
  const stamp = Date.now()
  const sub: Subscription = {
    id: newId('sub'),
    name: name?.trim() || clean.split('/').pop()?.replace(/\.json$/i, '') || '订阅',
    url: clean,
    enabled: true,
    sites: toSites(json.sites, stamp),
    live: (json.lives ?? [])
      .filter((l) => typeof l.url === 'string')
      .map((l) => ({ name: l.name ?? '直播源', url: l.url as string })),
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
    const json = JSON.parse(text) as TvBoxConfig
    const stamp = Date.now()
    // 站点 id 按 api 复用，历史记录才不会对不上
    const old = new Map(sub.sites.map((s) => [s.api, s]))
    const sites = toSites(json.sites, stamp).map((s) => ({ ...s, id: old.get(s.api)?.id ?? s.id }))
    const next: Subscription = {
      ...sub,
      sites,
      live: (json.lives ?? [])
        .filter((l) => typeof l.url === 'string')
        .map((l) => ({ name: l.name ?? '直播源', url: l.url as string })),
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
  const list = subsStore
    .get()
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
    return Array.isArray(data.sections) ? data.sections.filter((s) => s.items?.length) : []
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

const classCache = new Map<string, { at: number; types: SiteClass[] }>()

async function siteClasses(site: Site): Promise<SiteClass[]> {
  const hit = classCache.get(site.id)
  if (hit && Date.now() - hit.at < 30 * 60_000) return hit.types
  try {
    const types = await listClasses(site)
    classCache.set(site.id, { at: Date.now(), types })
    return types
  } catch {
    classCache.set(site.id, { at: Date.now(), types: [] })
    return []
  }
}

async function bucketTypes(site: Site, bucket: CatKey): Promise<string[]> {
  const types = await siteClasses(site)
  const picked = new Set<string>()
  for (const t of types) {
    if (catOf(t.name) !== bucket) continue
    const hasChild = types.some((c) => c.pid === t.id)
    if (!hasChild) picked.add(t.id)
  }
  if (!picked.size) {
    for (const t of types) if (catOf(t.name) === bucket) picked.add(t.id)
  }
  return [...picked]
}

const STREAMS_PER_PAGE = 8
const SOFT_WAIT = 4200

export async function categoryFeed(
  bucket: CatKey,
  page = 0
): Promise<{ items: Vod[]; hasMore: boolean }> {
  const sites = activeSites().slice(0, 6)
  if (!sites.length) return { items: [], hasMore: false }

  const lists = await Promise.all(sites.map((s) => bucketTypes(s, bucket).catch(() => [] as string[])))
  const all: { site: Site; typeId: string }[] = []
  sites.forEach((site, i) => {
    for (const typeId of lists[i]) all.push({ site, typeId })
  })
  if (!all.length) return { items: [], hasMore: false }

  const k = Math.min(STREAMS_PER_PAGE, all.length)
  const start = (page * k) % all.length
  const round = Math.floor((page * k) / all.length)
  const picks: { site: Site; typeId: string; pg: number }[] = []
  for (let i = 0; i < k; i++) {
    picks.push({ ...all[(start + i) % all.length], pg: 1 + round })
  }

  const got: Vod[][] = picks.map(() => [])
  let filled = 0
  const settled = picks.map((p, i) =>
    cached(`cat:${p.site.id}:${p.typeId}:${p.pg}`, 5 * 60_000, () =>
      listSite(p.site, p.pg, p.typeId, 7000)
    )
      .then((v) => {
        got[i] = v
        filled++
      })
      .catch(() => {
        filled++
      })
  )
  const allDone = Promise.all(settled)
  await Promise.race([allDone, new Promise((r) => setTimeout(r, SOFT_WAIT))])
  void allDone
  if (!filled && SOFT_WAIT > 0) await allDone

  const seenItem = new Set<string>()
  const byName = new Map<string, Vod>()
  const items: Vod[] = []
  let full = filled < picks.length
  for (const value of got) {
    if (value.length >= 15) full = true
    for (const vod of value) {
      if (!vod.pic) continue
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
    }
  }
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

/* ------------------------------------------------------------------ 搜索 */

export function nameKey(name: string): string {
  return name
    .replace(/[\s·:：\-—_,，.。!！?？'"“”‘’()（）[\]【】]/g, '')
    .toLowerCase()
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

export async function search(
  wd: string,
  onChunk?: (bundles: VodBundle[]) => void
): Promise<VodBundle[]> {
  const keyword = wd.trim()
  if (!keyword) return []
  const sites = activeSites()
  const all: Vod[] = []
  await Promise.all(
    sites.map(async (site) => {
      try {
        const list = await searchSite(site, keyword)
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

export async function detail(siteId: string, vodId: string): Promise<VodDetail | null> {
  const site = activeSites().find((s) => s.id === siteId)
  if (!site) throw new Error('站点不存在或已被禁用')
  return cached(`detail:${siteId}:${vodId}`, 5 * 60_000, () => detailSite(site, vodId))
}

export async function playPayload(siteId: string, vodId: string): Promise<PlayPayload> {
  const site = activeSites().find((s) => s.id === siteId)
  if (!site) return { detail: null, others: [], error: '站点不存在或已被禁用' }
  let vod: VodDetail | null = null
  try {
    vod = await detail(siteId, vodId)
  } catch (e) {
    return { detail: null, others: [], error: String((e as Error)?.message || '片源没响应') }
  }
  if (!vod) return { detail: null, others: [], error: '站点没返回这部影片' }
  return { detail: vod, others: [], siteApi: site.api }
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
