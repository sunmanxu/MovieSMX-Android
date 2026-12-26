import bangumiTopSeed from '@shared/data/bangumiTop.json'
import {
  rankingDefById,
  type RankingChart,
  type RankingDef,
  type RankingEntry
} from '@shared/ranking'
import { httpJson, httpPostJson, httpRequestText } from './http'
import { JsonFile } from './store'

/**
 * 分类页外部榜单：客户端直连公开接口 + 本地落盘缓存。
 *
 * - 豆瓣：m.douban.com rexxar 榜单接口，免 Key、带完整排名与评分；
 * - AniList：GraphQL 热门动画榜，免 Key；
 * - Bangumi：公开评分榜，免 Key；国内网络直连可能超时，失败时回退随包的
 *   top 50 快照，等有代理/可直连时下一次刷新自动覆盖为实时数据。
 */

const TTL = 30 * 60_000
const MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'

interface CachedChart {
  at: number
  chart: RankingChart
}

type RankingStore = Record<string, CachedChart>

let storeJob: Promise<JsonFile<RankingStore>> | null = null
const inflight = new Map<string, Promise<RankingChart>>()

function store(): Promise<JsonFile<RankingStore>> {
  if (!storeJob) {
    const f = new JsonFile<RankingStore>('rankings.json', {})
    storeJob = f.load({}).then(() => f)
  }
  return storeJob
}

function baseChart(def: RankingDef, items: RankingEntry[]): RankingChart {
  return {
    id: def.id,
    title: def.title,
    subtitle: def.sub,
    source: def.source,
    sourceLabel: def.sourceLabel,
    updatedAt: Date.now(),
    items
  }
}

/** 把旧缓存里的原图封面顺手换成缩略图，避免升级后还要等缓存过期才生效 */
function displayChart(def: RankingDef, chart: RankingChart): RankingChart {
  if (!chart?.items?.length) return chart
  let changed = false
  const items = chart.items.map((item) => {
    const old = String(item.cover ?? '')
    if (!old) return item
    let cover = old
    if (def.source === 'bangumi') cover = shrinkBgmCover(old)
    else if (def.source === 'bilibili') cover = shrinkBiliCover(old)
    else if (def.source === 'anilist') {
      cover = old
        .replace(/\/cover\/large\//i, '/cover/medium/')
        .replace(/\/cover\/extraLarge\//i, '/cover/medium/')
    }
    if (cover && cover !== old) {
      changed = true
      return { ...item, cover }
    }
    return item
  })
  return changed ? { ...chart, items } : chart
}

const BGM_IMAGE_HOST = 'lain.agm.lat'
const BGM_IMAGE_HOST_RE = /^https?:\/\/(?:lain\.bgm\.tv|lain\.agm\.lat|lain\.chii\.sarl|bgmimg\.anibt\.net)\//i

/** 封面统一改走国内可直连的镜像图床；图床失效时 imgCache 还会自动切备用域名 */
function rewriteBgmHost(url: string): string {
  return url.replace(BGM_IMAGE_HOST_RE, `https://${BGM_IMAGE_HOST}/`)
}

/** 榜单封面用于 100px 左右的小海报，不需要下载 large 原图 */
function shrinkBgmCover(url?: string): string {
  const u = String(url ?? '').trim()
  if (!u) return ''
  return rewriteBgmHost(
    u.replace(/^http:\/\//i, 'https://').replace(/\/pic\/cover\/l\//i, '/pic/cover/m/')
  )
}

/* Bangumi 官方域名国内 DNS 会被污染成假 IP，直连必超时；优先走社区镜像，失败再回官方 */
const BGM_API_BASES = ['https://api.agm.lat', 'https://api.chii.sarl', 'https://api.bgm.tv']

interface BgmRequestOpts {
  method?: 'GET' | 'POST'
  body?: unknown
  timeout?: number
  headers?: Record<string, string>
}

async function bgmRequestJson<T>(path: string, o: BgmRequestOpts = {}): Promise<T> {
  const method = o.method ?? 'GET'
  const headers: Record<string, string> = {
    'User-Agent': BANGUMI_UA,
    Accept: 'application/json',
    ...(o.headers ?? {})
  }
  const hasBody = o.body !== undefined
  if (hasBody) headers['Content-Type'] = 'application/json'
  const body = hasBody ? JSON.stringify(o.body) : undefined
  let lastErr: unknown = new Error('Bangumi 请求失败')
  for (const base of BGM_API_BASES) {
    try {
      const res = await httpRequestText(`${base}${path}`, method, {
        timeout: o.timeout ?? 6000,
        headers,
        body
      })
      if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`)
      const text = String(res.text ?? '').trim()
      if (!text) throw new Error('空响应')
      return JSON.parse(text) as T
    } catch (err) {
      lastErr = err
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr))
}

function pickBgmCover(images?: { large?: string; medium?: string; common?: string; grid?: string; small?: string }): string {
  return shrinkBgmCover(
    images?.medium || images?.common || images?.grid || images?.small || images?.large || ''
  )
}

function shrinkBiliCover(url?: string): string {
  const u = String(url ?? '').trim()
  if (!u) return ''
  const [base, query] = u.split('?')
  const clean = base.replace(/@[^/]+$/, '')
  if (!/hdslb\.com\//i.test(clean)) return u
  return `${clean}@240w_360h_1c.webp${query ? `?${query}` : ''}`
}

function bangumiSeed(def: RankingDef): RankingChart {
  const raw = bangumiTopSeed as unknown as RankingEntry[]
  const items = raw
    .filter((x) => x && x.title)
    .map((x, i) => ({
      rank: Number(x.rank) || i + 1,
      title: String(x.title),
      originalTitle: x.originalTitle ? String(x.originalTitle) : undefined,
      aliases: Array.isArray(x.aliases) ? x.aliases.map(String) : [String(x.title)],
      year: x.year ? String(x.year) : undefined,
      score: Number(x.score) || undefined,
      cover: x.cover ? shrinkBgmCover(String(x.cover)) : undefined,
      url: x.url ? String(x.url) : undefined
    }))
  return { ...baseChart(def, items), updatedAt: 0, seeded: true }
}

/* ------------------------------------------------------------ 豆瓣榜单 */

interface DoubanSpec {
  collections: { collection: string; count: number }[]
  region?: 'all' | 'domestic' | 'overseas'
  sort?: 'source' | 'score'
  limit?: number
}

/**
 * 豆瓣公开榜单：整体热门 / 国内 / 海外 / 高分全部免 Key。
 * 国内、海外用豆瓣条目里的地区字段过滤；过滤后不足时由渲染层用采集站 area 兜底。
 */
const DOUBAN_SPECS: Record<string, DoubanSpec> = {
  douban_movie_hot: {
    collections: [
      { collection: 'movie_real_time_hotest', count: 20 },
      { collection: 'movie_showing', count: 50 }
    ],
    limit: 40
  },
  douban_movie_cn: {
    collections: [
      { collection: 'movie_showing', count: 50 },
      { collection: 'movie_real_time_hotest', count: 20 },
      { collection: 'movie_weekly_best', count: 20 }
    ],
    region: 'domestic',
    limit: 30
  },
  douban_movie_global: {
    collections: [
      { collection: 'movie_real_time_hotest', count: 20 },
      { collection: 'movie_showing', count: 50 },
      { collection: 'movie_weekly_best', count: 20 }
    ],
    region: 'overseas',
    limit: 30
  },
  douban_movie_top250: {
    collections: [{ collection: 'movie_top250', count: 250 }],
    limit: 250
  },
  douban_tv_hot: {
    collections: [{ collection: 'tv_hot', count: 50 }],
    limit: 50
  },
  douban_tv_cn: {
    collections: [{ collection: 'tv_hot', count: 50 }],
    region: 'domestic',
    limit: 30
  },
  douban_tv_global: {
    collections: [{ collection: 'tv_hot', count: 50 }],
    region: 'overseas',
    limit: 30
  },
  douban_tv_high: {
    collections: [
      { collection: 'tv_chinese_best_weekly', count: 20 },
      { collection: 'tv_global_best_weekly', count: 20 }
    ],
    sort: 'score',
    limit: 30
  },
  douban_show_hot: {
    collections: [{ collection: 'tv_variety_show', count: 50 }],
    limit: 50
  },
  douban_show_cn: {
    collections: [{ collection: 'tv_variety_show', count: 50 }],
    region: 'domestic',
    limit: 30
  },
  douban_show_global: {
    collections: [{ collection: 'tv_variety_show', count: 50 }],
    region: 'overseas',
    limit: 30
  },
  douban_show_high: {
    collections: [{ collection: 'tv_variety_show', count: 50 }],
    sort: 'score',
    limit: 30
  },
  douban_doc_hot: {
    collections: [{ collection: 'tv_documentary', count: 50 }],
    limit: 50
  },
  douban_doc_cn: {
    collections: [{ collection: 'tv_documentary', count: 50 }],
    region: 'domestic',
    limit: 30
  },
  douban_doc_global: {
    collections: [{ collection: 'tv_documentary', count: 50 }],
    region: 'overseas',
    limit: 30
  },
  douban_doc_high: {
    collections: [{ collection: 'tv_documentary', count: 50 }],
    sort: 'score',
    limit: 30
  }
}

interface DoubanItem {
  title?: string
  year?: string
  card_subtitle?: string
  cover_url?: string
  pic?: { large?: string; normal?: string }
  rating?: { value?: number; count?: number }
  url?: string
}

interface DoubanResponse {
  subject_collection_items?: DoubanItem[]
}

function isDomesticArea(raw?: string): boolean {
  const s = String(raw ?? '').replace(/\s+/g, '')
  if (!s) return false
  return /(中国大陆|中国内地|大陆|内地|国产|中国|香港|台灣|台湾|澳門|澳门)/.test(s)
}

function normDoubanKey(title: string, year?: string): string {
  return `${title.trim().toLowerCase()}|${year ?? ''}`
}

const doubanRawCache = new Map<string, { at: number; items: RankingEntry[] }>()
const doubanRawInflight = new Map<string, Promise<RankingEntry[]>>()
const DOUBAN_RAW_TTL = 10 * 60_000

async function fetchDoubanCollection(collection: string, count: number): Promise<RankingEntry[]> {
  const key = `${collection}:${count}`
  const hit = doubanRawCache.get(key)
  if (hit && Date.now() - hit.at < DOUBAN_RAW_TTL) return hit.items.map((x) => ({ ...x }))
  const running = doubanRawInflight.get(key)
  if (running) return running

  const job = (async () => {
    const url =
      `https://m.douban.com/rexxar/api/v2/subject_collection/${collection}/items` +
      `?start=0&count=${count}`
    const data = await httpJson<DoubanResponse>(url, {
      timeout: 10_000,
      retries: 0,
      headers: {
        'User-Agent': MOBILE_UA,
        Referer: 'https://m.douban.com/'
      }
    })
    const list = Array.isArray(data.subject_collection_items) ? data.subject_collection_items : []
    const items: RankingEntry[] = []
    for (const raw of list) {
      const title = String(raw.title ?? '').trim()
      if (!title) continue
      const parts = String(raw.card_subtitle ?? '')
        .split(' / ')
        .map((s) => s.trim())
        .filter(Boolean)
      const yearHit = /^\d{4}$/.test(parts[0] ?? '') ? parts[0] : String(raw.year ?? '').trim()
      const area = parts[1] || undefined
      const subtitle = parts.slice(1, 3).join(' · ')
      const score = Number(raw.rating?.value) || 0
      items.push({
        rank: items.length + 1,
        title,
        year: yearHit || undefined,
        score: score > 0 ? score : undefined,
        cover: String(raw.pic?.large || raw.pic?.normal || raw.cover_url || ''),
        subtitle: subtitle || undefined,
        area,
        url: String(raw.url ?? '')
      })
    }
    if (!items.length) throw new Error(`豆瓣榜单 ${collection} 返回空数据`)
    doubanRawCache.set(key, { at: Date.now(), items })
    return items
  })().finally(() => {
    doubanRawInflight.delete(key)
  })

  doubanRawInflight.set(key, job)
  return job
}

async function fetchDouban(def: RankingDef): Promise<RankingEntry[]> {
  const spec = DOUBAN_SPECS[def.id]
  if (!spec) throw new Error('未配置的豆瓣榜单')
  const groups = await Promise.all(
    spec.collections.map((c) => fetchDoubanCollection(c.collection, c.count))
  )
  const merged: RankingEntry[] = []
  const seen = new Set<string>()
  for (const group of groups) {
    for (const item of group) {
      const k = normDoubanKey(item.title, item.year)
      if (seen.has(k)) continue
      seen.add(k)
      merged.push({ ...item })
    }
  }

  let out = merged
  if (spec.region === 'domestic') out = out.filter((x) => isDomesticArea(x.area))
  else if (spec.region === 'overseas') {
    out = out.filter((x) => String(x.area ?? '').trim() && !isDomesticArea(x.area))
  }

  if (spec.sort === 'score') {
    const scored = out
      .filter((x) => Number(x.score ?? 0) > 0)
      .sort(
        (a, b) =>
          Number(b.score ?? 0) - Number(a.score ?? 0) ||
          Number((b.year ?? '').slice(0, 4) || 0) - Number((a.year ?? '').slice(0, 4) || 0)
      )
    out = scored.length >= 4 ? scored : out.slice()
  }
  if (spec.limit) out = out.slice(0, spec.limit)
  if (!out.length) throw new Error('豆瓣榜单筛选后没有条目')
  return out.map((item, i) => ({ ...item, rank: i + 1 }))
}

/* ------------------------------------------------------------ Bangumi */

interface BangumiSubject {
  id?: number
  name?: string
  name_cn?: string
  date?: string
  air_date?: string
  platform?: string
  image?: string
  images?: { large?: string; medium?: string; common?: string; grid?: string; small?: string }
  rating?: { rank?: number; score?: number; total?: number }
}

const BANGUMI_UA = 'MovieSMX/1.1.3 (https://sunmanxu.cn)'

function bgmPlatformLabel(platform?: string): string | undefined {
  const p = String(platform ?? '').trim()
  if (!p) return undefined
  if (p === 'TV') return 'TV动画'
  if (p === '剧场' || p === 'movie' || p === 'Movie') return '剧场版'
  if (p === 'WEB') return 'WEB动画'
  return p
}

function bgmEntry(raw: BangumiSubject, rank: number): RankingEntry | null {
  const title = String(raw.name_cn || raw.name || '').trim()
  if (!title) return null
  const original = String(raw.name ?? '').trim()
  const aliases = Array.from(
    new Set([raw.name_cn, raw.name].map((s) => String(s ?? '').trim()).filter(Boolean))
  )
  const score = Number(raw.rating?.score) || 0
  const year = /^\d{4}/.exec(String(raw.date || raw.air_date || ''))?.[0] ?? ''
  return {
    rank,
    title,
    originalTitle: original && original !== title ? original : undefined,
    aliases,
    year: year || undefined,
    score: score > 0 ? score : undefined,
    cover: pickBgmCover(raw.images) || shrinkBgmCover(raw.image),
    subtitle: bgmPlatformLabel(raw.platform),
    url: raw.id ? `https://bgm.tv/subject/${raw.id}` : undefined
  }
}

function rankDate(offsetDays: number): string {
  const d = new Date(Date.now() + offsetDays * 86400_000)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function currentSeasonStart(): Date {
  const now = new Date()
  const month = Math.floor(now.getMonth() / 3) * 3
  return new Date(now.getFullYear(), month, 1)
}

function formatDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

async function fetchBangumiRecent(def: RankingDef): Promise<RankingEntry[]> {
  const body = {
    sort: 'heat',
    filter: {
      type: [2],
      air_date: [`>=${rankDate(-365)}`, `<${rankDate(60)}`],
      nsfw: false
    }
  }
  const data = await bgmRequestJson<{ data?: BangumiSubject[] }>(
    '/v0/search/subjects?limit=30&offset=0',
    {
      method: 'POST',
      body,
      timeout: 6000,
      headers: { 'User-Agent': BANGUMI_UA, Accept: 'application/json' }
    }
  )
  const items: RankingEntry[] = []
  for (const raw of Array.isArray(data.data) ? data.data : []) {
    const e = bgmEntry(raw, items.length + 1)
    if (e) items.push(e)
  }
  if (!items.length) throw new Error('Bangumi 近期热门返回空数据')
  return items
}

async function fetchBangumiSeason(def: RankingDef): Promise<RankingEntry[]> {
  let pool: BangumiSubject[] = []
  try {
    const cal = await bgmRequestJson<{ items?: BangumiSubject[] }[]>('/calendar', {
      timeout: 6000,
      headers: { 'User-Agent': BANGUMI_UA, Accept: 'application/json' }
    })
    const seen = new Set<string>()
    for (const day of Array.isArray(cal) ? cal : []) {
      for (const it of Array.isArray(day?.items) ? day.items : []) {
        if (!it) continue
        const key = it.id ? String(it.id) : `${it.name ?? ''}|${it.air_date ?? ''}`
        if (seen.has(key)) continue
        seen.add(key)
        pool.push(it)
      }
    }
  } catch {
    pool = []
  }

  const cutoff = currentSeasonStart().getTime() - 30 * 86400_000
  const fresh = pool.filter((it) => {
    const t = Date.parse(String(it.air_date || it.date || ''))
    return Number.isFinite(t) && t >= cutoff
  })
  const source = fresh.length >= 4 ? fresh : pool
  const sorted = [...source]
    .sort(
      (a, b) =>
        Number(b.rating?.total || 0) - Number(a.rating?.total || 0) ||
        Number(b.rating?.score || 0) - Number(a.rating?.score || 0)
    )
    .slice(0, 30)

  const items: RankingEntry[] = []
  for (const raw of sorted) {
    const e = bgmEntry(raw, items.length + 1)
    if (e) items.push(e)
  }
  if (items.length >= 4) return items

  // 每日放送表异常时退回当季搜索
  const startDate = currentSeasonStart()
  const endDate = new Date(startDate.getFullYear(), startDate.getMonth() + 3, 1)
  const data = await bgmRequestJson<{ data?: BangumiSubject[] }>(
    '/v0/search/subjects?limit=30&offset=0',
    {
      method: 'POST',
      body: {
        sort: 'heat',
        filter: {
          type: [2],
          air_date: [`>=${formatDate(startDate)}`, `<${formatDate(endDate)}`],
          nsfw: false
        }
      },
      timeout: 6000,
      headers: { 'User-Agent': BANGUMI_UA, Accept: 'application/json' }
    }
  )
  const fallback: RankingEntry[] = []
  for (const raw of Array.isArray(data.data) ? data.data : []) {
    const e = bgmEntry(raw, fallback.length + 1)
    if (e) fallback.push(e)
  }
  if (!fallback.length) throw new Error('Bangumi 当季新番返回空数据')
  return fallback
}

async function fetchBangumi(def: RankingDef): Promise<RankingEntry[]> {
  const data = await bgmRequestJson<{ data?: BangumiSubject[] }>(
    '/v0/subjects?type=2&limit=50&offset=0&sort=rank',
    {
      timeout: 6000,
      headers: {
        'User-Agent': BANGUMI_UA,
        Accept: 'application/json'
      }
    }
  )
  const list = Array.isArray(data.data) ? data.data : []
  const items: RankingEntry[] = []
  for (const raw of list) {
    const title = String(raw.name_cn || raw.name || '').trim()
    if (!title) continue
    const original = String(raw.name ?? '').trim()
    const aliases = Array.from(new Set([raw.name_cn, raw.name].map((s) => String(s ?? '').trim()).filter(Boolean)))
    const score = Number(raw.rating?.score) || 0
    const year = /^\d{4}/.exec(String(raw.date ?? ''))?.[0] ?? ''
    items.push({
      rank: items.length + 1,
      title,
      originalTitle: original !== title ? original : undefined,
      aliases,
      year: year || undefined,
      score: score > 0 ? score : undefined,
      cover: pickBgmCover(raw.images),
      subtitle: raw.platform ? String(raw.platform) : undefined,
      url: raw.id ? `https://bgm.tv/subject/${raw.id}` : undefined
    })
  }
  if (!items.length) throw new Error('Bangumi 返回空数据')
  return items
}

/* ------------------------------------------------------------ AniList */

interface AniMedia {
  id?: number
  title?: { romaji?: string; native?: string; english?: string }
  synonyms?: string[]
  coverImage?: { extraLarge?: string; large?: string; medium?: string }
  averageScore?: number | null
  startDate?: { year?: number | null }
  seasonYear?: number | null
  format?: string | null
  episodes?: number | null
  popularity?: number | null
}

const ANILIST_QUERY = `query ($page: Int, $perPage: Int) {
  Page(page: $page, perPage: $perPage) {
    media(type: ANIME, sort: TRENDING_DESC) {
      id
      title { romaji native english }
      synonyms
      coverImage { extraLarge large medium }
      averageScore
      startDate { year }
      seasonYear
      format
      episodes
      popularity
    }
  }
}`

function hasCjk(s: string): boolean {
  return /[\u3040-\u30ff\u3400-\u9fff]/.test(s)
}

async function fetchAniList(def: RankingDef): Promise<RankingEntry[]> {
  const data = await httpPostJson<{ data?: { Page?: { media?: AniMedia[] } } }>(
    'https://graphql.anilist.co',
    { query: ANILIST_QUERY, variables: { page: 1, perPage: 50 } },
    { timeout: 10_000, retries: 0 }
  )
  const list = data.data?.Page?.media ?? []
  const items: RankingEntry[] = []
  for (const raw of list) {
    if (!raw?.id) continue
    const t = raw.title ?? {}
    const romaji = String(t.romaji ?? '').trim()
    const native = String(t.native ?? '').trim()
    const english = String(t.english ?? '').trim()
    const title = native && hasCjk(native) ? native : romaji || english || native
    if (!title) continue
    const aliases = Array.from(
      new Set([native, romaji, english, ...(raw.synonyms ?? []).map((s) => String(s ?? '').trim())].filter(Boolean))
    )
    const score = Number(raw.averageScore) || 0
    const year = Number(raw.seasonYear || raw.startDate?.year) || 0
    const extra = [
      raw.format ? String(raw.format) : '',
      raw.episodes ? `${raw.episodes} 集` : ''
    ]
      .filter(Boolean)
      .join(' · ')
    items.push({
      rank: items.length + 1,
      title,
      originalTitle: romaji && romaji !== title ? romaji : undefined,
      aliases,
      year: year > 0 ? String(year) : undefined,
      score: score > 0 ? score : undefined,
      cover: String(raw.coverImage?.medium || raw.coverImage?.large || raw.coverImage?.extraLarge || ''),
      subtitle: extra || undefined,
      url: `https://anilist.co/anime/${raw.id}`
    })
  }
  if (!items.length) throw new Error('AniList 返回空数据')
  return items
}

/* ------------------------------------------------------------ B站国创 */

const BILI_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

interface BiliRankItem {
  season_id?: number | string
  title?: string
  cover?: string
  ss_horizontal_cover?: string
  rating?: string
  new_ep?: { index_show?: string }
}

interface BiliRankResponse {
  code?: number
  message?: string
  result?: { list?: BiliRankItem[] }
}

/** B站国创榜（国产动画）：免 Key 公开接口，返回 30 条 */
async function fetchBilibiliDomesticAnime(def: RankingDef): Promise<RankingEntry[]> {
  const data = await httpJson<BiliRankResponse>(
    'https://api.bilibili.com/pgc/web/rank/list?day=3&season_type=4',
    {
      timeout: 9000,
      retries: 0,
      headers: {
        'User-Agent': BILI_UA,
        Referer: 'https://www.bilibili.com/',
        Accept: 'application/json, text/plain, */*'
      }
    }
  )
  if (Number(data.code ?? 0) !== 0) {
    throw new Error(`B站国创榜暂不可用${data.message ? `：${data.message}` : ''}`)
  }
  const list = Array.isArray(data.result?.list) ? data.result.list : []
  const items: RankingEntry[] = []
  for (const raw of list.slice(0, 30)) {
    const title = String(raw.title ?? '').trim()
    if (!title) continue
    const parsed = Number.parseFloat(String(raw.rating ?? '').replace(/[^\d.]/g, ''))
    const eps = String(raw.new_ep?.index_show ?? '').trim()
    items.push({
      rank: items.length + 1,
      title,
      aliases: [title],
      score: Number.isFinite(parsed) && parsed > 0 ? parsed : undefined,
      cover: shrinkBiliCover(raw.cover || raw.ss_horizontal_cover),
      subtitle: eps ? `国产动画 · ${eps}` : '国产动画',
      url: raw.season_id ? `https://www.bilibili.com/bangumi/play/ss${String(raw.season_id)}` : undefined
    })
  }
  if (!items.length) throw new Error('B站国创榜返回空数据')
  return items
}

/* ------------------------------------------------------------ 出口 */

async function loadChart(def: RankingDef): Promise<RankingChart> {
  let items: RankingEntry[]
  if (def.source === 'douban') items = await fetchDouban(def)
  else if (def.source === 'bilibili') items = await fetchBilibiliDomesticAnime(def)
  else if (def.id === 'bangumi_anime_recent') items = await fetchBangumiRecent(def)
  else if (def.id === 'bangumi_anime_season') items = await fetchBangumiSeason(def)
  else if (def.source === 'bangumi') items = await fetchBangumi(def)
  else items = await fetchAniList(def)
  return baseChart(def, items)
}

export async function getRanking(id: string, force = false): Promise<RankingChart> {
  const def = rankingDefById(id)
  if (!def) throw new Error('未知榜单')
  const f = await store()
  const hit = f.get()[id]
  if (!force && hit?.chart?.items?.length && Date.now() - hit.at < TTL) {
    return displayChart(def, hit.chart)
  }

  const running = inflight.get(id)
  if (running && !force) return running

  const job = loadChart(def)
    .then((chart) => {
      const clean = displayChart(def, chart)
      f.update((cur) => ({ ...cur, [id]: { at: Date.now(), chart: clean } }))
      return clean
    })
    .catch((err) => {
      if (hit?.chart?.items?.length) {
        return { ...displayChart(def, hit.chart), stale: true } as RankingChart
      }
      if (def.id === 'bangumi_anime_top') {
        const seeded = bangumiSeed(def)
        // 兜底快照缓存 10 分钟后再试，避免每次进动漫页都卡 4.5 秒等超时
        f.update((cur) => ({
          ...cur,
          [id]: { at: Date.now() - TTL + 10 * 60_000, chart: seeded }
        }))
        return seeded
      }
      throw err instanceof Error ? err : new Error('榜单加载失败')
    })
    .finally(() => {
      inflight.delete(id)
    })

  inflight.set(id, job)
  return job
}