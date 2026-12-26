import type { ActorInfo, ActorWork, Credit, DoubanComment, DoubanMeta, FilmMeta } from '@shared/types'
import { httpBuffer, httpText, UA } from './http'
import { JsonFile } from './store'
import { getSettings } from './stores'

/**
 * 豆瓣影人资料（手机端）：
 * - 影片演员表：rexxar 搜索影片 id → /movie/{id}/celebrities
 * - 演员详情与作品：/celebrity/{id} + /celebrity/{id}/works
 * 结果落盘缓存 12 小时，避免每次点进详情都重复请求豆瓣。
 */

const UA_MOBILE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
const CAST_TTL = 12 * 3600_000
const MAX_CAST_ENTRIES = 300
const MAX_ACTOR_ENTRIES = 300

export interface CreditsResult {
  directors: Credit[]
  actors: Credit[]
}

type CastStore = Record<string, { at: number; data: CreditsResult }>
type ActorStore = Record<string, { at: number; data: ActorInfo }>

let castJob: Promise<JsonFile<CastStore>> | null = null
let actorJob: Promise<JsonFile<ActorStore>> | null = null
let detailJob: Promise<JsonFile<MetaStore>> | null = null
let cmtJob: Promise<JsonFile<CmtStore>> | null = null

type MetaStore = Record<string, { at: number; data: FilmMeta }>
type CmtStore = Record<string, { at: number; data: DoubanComment[] }>
const META_TTL = 6 * 3600_000
const DB_CMT_TTL = 6 * 3600_000
const MY_CMT_TTL = 30 * 60_000
const MAX_META_ENTRIES = 200
const MAX_CMT_ENTRIES = 400

function detailFile(): Promise<JsonFile<MetaStore>> {
  if (!detailJob) {
    detailJob = (async () => {
      const f = new JsonFile<MetaStore>('meta-detail.json', {})
      await f.load({})
      return f
    })()
  }
  return detailJob
}

function cmtFile(): Promise<JsonFile<CmtStore>> {
  if (!cmtJob) {
    cmtJob = (async () => {
      const f = new JsonFile<CmtStore>('meta-comments.json', {})
      await f.load({})
      return f
    })()
  }
  return cmtJob
}

function castFile(): Promise<JsonFile<CastStore>> {
  if (!castJob) {
    castJob = (async () => {
      const f = new JsonFile<CastStore>('meta-cast.json', {})
      await f.load({})
      return f
    })()
  }
  return castJob
}

function actorFile(): Promise<JsonFile<ActorStore>> {
  if (!actorJob) {
    actorJob = (async () => {
      const f = new JsonFile<ActorStore>('meta-actors.json', {})
      await f.load({})
      return f
    })()
  }
  return actorJob
}

function prune<T>(all: Record<string, { at: number; data: T }>, max: number): void {
  const keys = Object.keys(all)
  if (keys.length <= max) return
  keys
    .sort((a, b) => (all[a]?.at ?? 0) - (all[b]?.at ?? 0))
    .slice(0, keys.length - max)
    .forEach((k) => delete all[k])
}

function normTitle(s: string): string {
  return s
    .replace(/[\s·:：\-—_,，.。!！?？'"“”‘’()（）[\]【】]/g, '')
    .replace(/第[一二三四五六七八九十\d]+季/g, '')
    .toLowerCase()
}

async function getJson(url: string, referer: string, timeout = 10000, retries = 1): Promise<any> {
  let cookie = ''
  try {
    cookie = String((getSettings() as unknown as { doubanCookie?: string }).doubanCookie ?? '').trim()
  } catch {
    /* 设置没准备好就当未登录 */
  }
  const headers: Record<string, string> = {
    'User-Agent': UA_MOBILE,
    Referer: referer,
    Accept: 'application/json, text/plain, */*'
  }
  if (cookie) headers.Cookie = cookie
  const txt = await httpText(url, { timeout, retries, headers })
  return JSON.parse(txt) as unknown
}

/* ------------------------------------------------------------ 片名 → 豆瓣条目 */

interface SearchCand {
  id: string
  title: string
  year: string
  isTv: boolean
  score: number
}

const searchCache = new Map<string, { at: number; data: SearchCand[] }>()

async function searchDouban(
  name: string,
  year: string,
  timeout = 10000,
  retries = 1
): Promise<SearchCand[]> {
  const want = normTitle(name)
  if (!want) return []
  const ck = `${want}|${yearOf(year)}`
  const hit = searchCache.get(ck)
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.data
  const q = encodeURIComponent(name)
  const urls = [
    `https://m.douban.com/rexxar/api/v2/search/movie?q=${q}&for_mobile=1`,
    `https://m.douban.com/rexxar/api/v2/search?q=${q}&type=movie&for_mobile=1`
  ]
  for (const url of urls) {
    try {
      const data = await getJson(url, 'https://m.douban.com/search/', timeout, retries)
      const items: any[] = data?.subjects?.items ?? data?.items ?? []
      const found: SearchCand[] = []
      const seen = new Set<string>()
      for (const it of items) {
        const t = it?.target
        if (!t) continue
        const id = String(t.id ?? it.target_id ?? '')
        const title = String(t.title ?? '')
        if (!/^\d+$/.test(id) || !title || seen.has(id)) continue
        const nt = normTitle(title)
        let sc = 0
        if (nt === want) sc = 100
        else if (nt.includes(want) || want.includes(nt)) sc = 50
        if (!sc) continue
        if (year && String(t.year ?? '') === String(year)) sc += 40
        const votes = Number(t?.rating?.count ?? 0) || 0
        if (votes > 0) sc += Math.min(20, Math.log10(votes))
        const uri = String(t.uri ?? '')
        const isTv =
          it.target_type === 'tv' ||
          /douban\.com\/tv\//.test(uri) ||
          /剧/.test(String(it.type_name ?? ''))
        seen.add(id)
        found.push({ id, title, year: String(t.year ?? ''), isTv, score: sc })
      }
      found.sort((a, b) => b.score - a.score)
      if (found.length) {
        const out = found.slice(0, 4)
        searchCache.set(ck, { at: Date.now(), data: out })
        return out
      }
    } catch {
      /* 换下一个接口 */
    }
  }
  return []
}

async function subjectCandidates(name: string, year: string): Promise<string[]> {
  return (await searchDouban(name, year)).slice(0, 3).map((x) => x.id)
}

/* ---------------------------------------------------------------- 演员表 */

function personOf(raw: any, fallbackRole = ''): Credit {
  const av = raw?.avatar
  const avatar =
    typeof av === 'string'
      ? av
      : String(av?.large ?? av?.normal ?? av?.small ?? '').replace(/^http:\/\//, 'https://')
  const char = String(raw?.character ?? raw?.simple_character ?? '').trim()
  return {
    name: String(raw?.name ?? '').trim(),
    avatar,
    role: char ? char.replace(/^饰\s*/, '') : fallbackRole,
    id: raw?.id !== undefined ? String(raw.id) : undefined,
    latin: String(raw?.latin_name ?? '').trim() || undefined
  }
}

async function fetchCredits(id: string): Promise<CreditsResult> {
  const data = await getJson(
    `https://m.douban.com/rexxar/api/v2/movie/${id}/celebrities?for_mobile=1`,
    `https://m.douban.com/movie/subject/${id}/`
  )
  const directors: Credit[] = (Array.isArray(data?.directors) ? data.directors : [])
    .map((x: any) => personOf(x, '导演'))
    .filter((x: Credit) => x.name)
  const actors: Credit[] = (Array.isArray(data?.actors) ? data.actors : [])
    .map((x: any) => personOf(x, '演员'))
    .filter((x: Credit) => x.name)
  return { directors, actors }
}

/* ------------------------------------------------- 多源补全：TMDB 横图 / 头像 */

let avatarJob: Promise<JsonFile<Record<string, { at: number; url: string }>>> | null = null
function avatarFile(): Promise<JsonFile<Record<string, { at: number; url: string }>>> {
  if (!avatarJob) {
    avatarJob = (async () => {
      const f = new JsonFile<Record<string, { at: number; url: string }>>('meta-avatar.json', {})
      await f.load({})
      return f
    })()
  }
  return avatarJob
}

function tmdbKey(): string {
  return String(getSettings().tmdbKey ?? '').trim()
}

async function tmdbGet(path: string): Promise<any> {
  const key = tmdbKey()
  if (!key) return null
  const sep = path.includes('?') ? '&' : '?'
  const txt = await httpText(`https://api.themoviedb.org/3${path}${sep}api_key=${encodeURIComponent(key)}&language=zh-CN`, {
    timeout: 6000,
    headers: { Accept: 'application/json' }
  })
  return JSON.parse(txt)
}

/* ------------------------------------------------------- 首页/详情横版背景图 */

interface BackdropCandidate {
  url: string
  referer?: string
  score: number
  overview?: string
  /** 主地址拉取失败或防盗链时的兜底地址（例如百度缩略图） */
  alt?: { url: string; referer?: string }
}

type BackdropEntry = { at: number; url: string; referer?: string; source: string }
type BackdropStore = Record<string, BackdropEntry>
type BackdropResult = { url: string; overview?: string }

const BACKDROP_TTL = 7 * 24 * 3600_000
/** 失败只短暂记住，避免一次网络抖动让首页 Hero 长时间停留在模糊海报 */
const BACKDROP_FAIL_TTL = 10_000
const BACKDROP_MEM_TTL = 12 * 3600_000
const MAX_BACKDROP_ENTRIES = 120
const MAX_BACKDROP_MEM = 16

let backdropJob: Promise<JsonFile<BackdropStore>> | null = null
function backdropFile(): Promise<JsonFile<BackdropStore>> {
  if (!backdropJob) {
    backdropJob = (async () => {
      const f = new JsonFile<BackdropStore>('meta-backdrop.json', {})
      await f.load({})
      return f
    })()
  }
  return backdropJob
}

const backdropMem = new Map<string, { at: number; url: string; overview?: string }>()
const backdropInflight = new Map<string, Promise<BackdropResult | null>>()
/** 每部片已经用过的横图原始地址，供「换一张图」跳过当前这张 */
const backdropUsed = new Map<string, Set<string>>()
function markBackdropUsed(key: string, url: string): void {
  if (!key || !url) return
  let set = backdropUsed.get(key)
  if (!set) {
    set = new Set()
    backdropUsed.set(key, set)
  }
  set.add(url)
  if (set.size > 16) {
    const first = set.values().next().value
    if (first !== undefined) set.delete(first)
  }
  if (backdropUsed.size > 120) {
    const oldest = backdropUsed.keys().next().value
    if (oldest !== undefined) backdropUsed.delete(oldest)
  }
}

function pruneBackdrops(all: BackdropStore): void {
  const keys = Object.keys(all)
  if (keys.length <= MAX_BACKDROP_ENTRIES) return
  keys
    .sort((a, b) => (all[a]?.at ?? 0) - (all[b]?.at ?? 0))
    .slice(0, keys.length - MAX_BACKDROP_ENTRIES)
    .forEach((k) => delete all[k])
}

const retiredBackdropUrls = new Set<string>()
let backdropRetireTimer: ReturnType<typeof setTimeout> | null = null

/** 被挤出内存缓存的横幅 blob 仍可能挂在 Hero 的内联 background-image 上，等 DOM 不再引用再回收 */
function scheduleBackdropRetire(delay = 30_000): void {
  if (backdropRetireTimer) return
  backdropRetireTimer = setTimeout(() => {
    backdropRetireTimer = null
    const live = new Set<string>()
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('[style*="blob:"]'))) {
      const style = el.getAttribute('style') || ''
      const found = style.match(/blob:[^"')]+/g)
      if (found) for (const u of found) live.add(u)
    }
    for (const url of Array.from(retiredBackdropUrls)) {
      if (live.has(url)) continue
      retiredBackdropUrls.delete(url)
      try {
        URL.revokeObjectURL(url)
      } catch {
        /* ignore */
      }
    }
    if (retiredBackdropUrls.size) scheduleBackdropRetire()
  }, delay)
}

function retireBackdropBlob(url: string): void {
  if (!url.startsWith('blob:')) return
  retiredBackdropUrls.add(url)
  scheduleBackdropRetire()
}

function keepBackdropBlob(key: string, url: string, overview?: string): void {
  backdropMem.delete(key)
  backdropMem.set(key, { at: Date.now(), url, overview })
  if (backdropMem.size <= MAX_BACKDROP_MEM) return
  const oldest = backdropMem.keys().next().value
  if (oldest === undefined) return
  const old = backdropMem.get(oldest)
  if (old?.url) retireBackdropBlob(old.url)
  backdropMem.delete(oldest)
}

function backdropMime(b: Uint8Array): string {
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png'
  if (b[0] === 0x47 && b[1] === 0x49) return 'image/gif'
  if (b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp'
  if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return 'image/avif'
  return 'image/jpeg'
}

/** 读取图片头尺寸，用来过滤竖版海报/头像，避免把竖图铺进横幅 */
function imageDims(b: Uint8Array): { w: number; h: number } | null {
  if (b.length < 24) return null
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    const w = (((b[16] << 24) | (b[17] << 16) | (b[18] << 8) | b[19]) >>> 0)
    const h = (((b[20] << 24) | (b[21] << 16) | (b[22] << 8) | b[23]) >>> 0)
    return w && h ? { w, h } : null
  }
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) {
    const w = b[6] | (b[7] << 8)
    const h = b[8] | (b[9] << 8)
    return w && h ? { w, h } : null
  }
  if (b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
    if (b[12] === 0x56 && b[13] === 0x50 && b[14] === 0x38 && b[15] === 0x58) {
      const w = 1 + (b[24] | (b[25] << 8) | (b[26] << 16))
      const h = 1 + (b[27] | (b[28] << 8) | (b[29] << 16))
      return w && h ? { w, h } : null
    }
    if (b[12] === 0x56 && b[13] === 0x50 && b[14] === 0x38 && b[15] === 0x20) {
      const w = (b[26] | (b[27] << 8)) & 0x3fff
      const h = (b[28] | (b[29] << 8)) & 0x3fff
      return w && h ? { w, h } : null
    }
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) {
        i++
        continue
      }
      const marker = b[i + 1]
      if (marker === 0xff) {
        i++
        continue
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2
        continue
      }
      if (marker === 0xda || marker === 0xd9) break
      const len = (b[i + 2] << 8) | b[i + 3]
      if (len < 2) break
      if (marker >= 0xc0 && marker <= 0xc3) {
        const h = (b[i + 5] << 8) | b[i + 6]
        const w = (b[i + 7] << 8) | b[i + 8]
        return w && h ? { w, h } : null
      }
      i += 2 + len
    }
  }
  return null
}

function cropScore(w: number, h: number): number {
  if (!w || !h) return 0
  const ratio = w / h
  if (ratio < 1.25 || ratio > 3.2) return -999
  return 50 - Math.abs(ratio - 16 / 9) * 24 + Math.min(18, Math.log10(Math.max(1, w)) * 5)
}

function cleanHttpUrl(v: unknown): string {
  const s = String(v ?? '').trim()
  if (!s) return ''
  if (s.startsWith('//')) return `https:${s}`
  return s.replace(/^http:\/\//i, 'https://')
}

function decodeHtml(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function quickDoubanJson(url: string, referer: string, timeout = 6000): Promise<any> {
  let cookie = ''
  try {
    cookie = String((getSettings() as unknown as { doubanCookie?: string }).doubanCookie ?? '').trim()
  } catch {
    /* ignore */
  }
  const headers: Record<string, string> = {
    'User-Agent': UA_MOBILE,
    Referer: referer,
    Accept: 'application/json, text/plain, */*'
  }
  if (cookie) headers.Cookie = cookie
  return httpText(url, { timeout, retries: 0, headers }).then((txt) => JSON.parse(txt) as unknown)
}

async function tmdbBackdropCandidates(name: string, year: string): Promise<BackdropCandidate[]> {
  if (!tmdbKey()) return []
  const data = await tmdbGet(`/search/multi?query=${encodeURIComponent(name)}&include_adult=false`)
  const results: any[] = Array.isArray(data?.results) ? data.results : []
  const y = yearOf(year)
  const scored = results
    .filter((r) => r && r.backdrop_path && (r.media_type === 'movie' || r.media_type === 'tv'))
    .map((r) => {
      const title = String(r.title ?? r.name ?? '')
      const ry = yearOf(String(r.release_date ?? r.first_air_date ?? ''))
      let sc = 0
      if (normTitle(title) === normTitle(name)) sc += 50
      else if (normTitle(title).includes(normTitle(name)) || normTitle(name).includes(normTitle(title))) sc += 25
      if (y && ry === y) sc += 30
      sc += Math.min(20, Math.log10(Number(r.popularity ?? 0) + 1) * 4)
      return { r, sc }
    })
    .sort((a, b) => b.sc - a.sc)
  const top = scored[0]?.r
  if (!top) return []

  const out: BackdropCandidate[] = []
  const overview = String(top.overview ?? '')
  if (top.id && top.media_type) {
    try {
      const images = await tmdbGet(`/${top.media_type}/${top.id}/images`)
      const backs: any[] = Array.isArray(images?.backdrops) ? images.backdrops : []
      const ranked = backs
        .map((b) => ({ b, sc: cropScore(Number(b.width ?? 0), Number(b.height ?? 0)) }))
        .filter((x) => x.sc > -900 && x.b?.file_path)
        .sort((a, b) => b.sc - a.sc)
      for (const x of ranked.slice(0, 4)) {
        out.push({
          url: `https://image.tmdb.org/t/p/original${x.b.file_path}`,
          referer: 'https://www.themoviedb.org/',
          score: x.sc + 40,
          overview
        })
      }
    } catch {
      /* 用搜索结果里的 backdrop 兜底 */
    }
  }
  if (!out.length && top.backdrop_path) {
    out.push({
      url: `https://image.tmdb.org/t/p/w1280${top.backdrop_path}`,
      referer: 'https://www.themoviedb.org/',
      score: 60,
      overview
    })
  }
  return out
}

async function doubanBackdropCandidates(name: string, year: string): Promise<BackdropCandidate[]> {
  const cands = await searchDouban(name, year, 3500, 0)
  const wy = yearOf(year)
  const out: BackdropCandidate[] = []
  const seen = new Set<string>()
  for (const cand of cands.slice(0, 2)) {
    const py = yearOf(cand.year)
    if (wy && py && Math.abs(py - wy) > 2) continue
    try {
      const data = await quickDoubanJson(
        `https://m.douban.com/rexxar/api/v2/movie/${cand.id}/photos?start=0&count=40&type=S&for_mobile=1`,
        `https://m.douban.com/movie/subject/${cand.id}/`
      )
      const photos: any[] = Array.isArray(data?.photos) ? data.photos : []
      const local: BackdropCandidate[] = []
      for (const p of photos) {
        const img = p?.image?.large ?? p?.image?.normal ?? p?.image?.raw
        const w = Number(img?.width ?? 0)
        const h = Number(img?.height ?? 0)
        const url = cleanHttpUrl(img?.url)
        if (!url || seen.has(url)) continue
        const sc = cropScore(w, h)
        if (sc < -900 || w < 640) continue
        seen.add(url)
        const likes = Number(p?.likers_count ?? 0) + Number(p?.comments_count ?? 0)
        local.push({
          url,
          referer: 'https://movie.douban.com/',
          score: 60 + sc + Math.min(12, Math.log10(likes + 1) * 4)
        })
      }
      local.sort((a, b) => b.score - a.score)
      out.push(...local.slice(0, 4))
      if (out.length >= 4) break
    } catch {
      /* 换下一个条目 */
    }
  }
  return out
}

async function bingBackdropCandidates(name: string, year: string): Promise<BackdropCandidate[]> {
  const q = encodeURIComponent(`${name}${year ? ` ${year}` : ''} 电影 剧照 横图`)
  const html = await httpText(`https://cn.bing.com/images/async?q=${q}&first=0&count=24&mmasync=1`, {
    timeout: 5500,
    retries: 0,
    headers: { Referer: `https://cn.bing.com/images/search?q=${q}` }
  })
  const want = normTitle(name)
  const y = String(yearOf(year) || '')
  const out: BackdropCandidate[] = []
  const seen = new Set<string>()
  const re = /\bm="([^"]+)"/g
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) && out.length < 8) {
    let j: any
    try {
      j = JSON.parse(decodeHtml(m[1]))
    } catch {
      continue
    }
    const url = cleanHttpUrl(j?.murl)
    if (!url || seen.has(url)) continue
    const hay = normTitle(`${j?.t ?? ''} ${j?.desc ?? ''} ${j?.purl ?? ''}`)
    if (want && !hay.includes(want)) continue
    seen.add(url)
    const dimMatch =
      /(?:^|[\/_-])w(\d{2,5})h(\d{2,5})(?:[\/_.-]|$)/i.exec(url) ||
      /[?&](?:w|width)=(\d{2,5}).*?[?&](?:h|height)=(\d{2,5})/i.exec(url)
    const w = dimMatch ? Number(dimMatch[1]) : 0
    const h = dimMatch ? Number(dimMatch[2]) : 0
    if (w && h && (w / h < 1.3 || w / h > 2.8)) continue
    out.push({
      url,
      referer: 'https://cn.bing.com/',
      score: 55 + (y && hay.includes(y) ? 12 : 0) + cropScore(w, h)
    })
  }
  return out.sort((a, b) => b.score - a.score)
}

async function so360BackdropCandidates(name: string, year: string): Promise<BackdropCandidate[]> {
  const q = encodeURIComponent(`${name}${year ? ` ${year}` : ''} 剧照`)
  const data = await quickJsonWithHeaders(`https://image.so.com/j?q=${q}&src=srp&sn=0&pn=24`, 'https://image.so.com/', 5000)
  const list: any[] = Array.isArray(data?.list) ? data.list : []
  const want = normTitle(name)
  const y = String(yearOf(year) || '')
  const out: BackdropCandidate[] = []
  const seen = new Set<string>()
  for (const it of list) {
    const url = cleanHttpUrl(it?.img || it?.thumb_bak || it?.thumb)
    if (!url || seen.has(url)) continue
    const w = Number(it?.width ?? 0)
    const h = Number(it?.height ?? 0)
    const sc = cropScore(w, h)
    if (sc < -900 || w < 640) continue
    const hay = normTitle(`${it?.title ?? ''} ${it?.litetitle ?? ''}`)
    if (want && !hay.includes(want)) continue
    seen.add(url)
    out.push({
      url,
      referer: 'https://image.so.com/',
      score: 50 + sc + (y && hay.includes(y) ? 12 : 0)
    })
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 6)
}

function parseLooseJson(txt: string): any {
  try {
    return JSON.parse(txt) as unknown
  } catch {
    // 百度图片接口偶尔在标题里返回未转义的反斜杠，补成合法转义后再解析
    const fixed = txt.replace(/\\(?!["\\/bfnrt]|u[0-9a-fA-F]{4})/g, '\\\\')
    return JSON.parse(fixed) as unknown
  }
}

async function baiduSearchImages(word: string, pn: number): Promise<any[]> {
  const txt = await httpText(
    `https://image.baidu.com/search/acjson?tn=resultjson_com&ipn=rj&word=${encodeURIComponent(word)}&pn=${pn}&rn=24`,
    {
      timeout: 5000,
      retries: 0,
      headers: {
        'User-Agent': UA,
        Referer: 'https://image.baidu.com/',
        Accept: 'application/json, text/plain, */*'
      }
    }
  )
  if (!txt || txt.trimStart().startsWith('<')) return []
  try {
    const data = parseLooseJson(txt)
    return Array.isArray(data?.data) ? data.data : []
  } catch {
    return []
  }
}

async function baiduBackdropCandidates(name: string, year: string): Promise<BackdropCandidate[]> {
  const clean = name.replace(/[《》]/g, '').trim()
  const base = `${clean}${year ? ` ${year}` : ''}`
  // 只搜「片名 剧照」返回的多是竖版海报；带上「横图 / 横版」才会稳定出横版剧照
  const variants = [`${base} 剧照 横图`, `${base} 电影 剧照 横版`, `${base} 横版海报`]
  const want = normTitle(clean)
  const y = String(yearOf(year) || '')
  const out: BackdropCandidate[] = []
  const seen = new Set<string>()
  const collect = (arr: any[]): void => {
    for (const it of arr) {
      if (!it) continue
      const mid = cleanHttpUrl(it.middleURL || it.hoverURL || it.thumbURL)
      const orig = cleanHttpUrl(it.replaceUrl?.[0]?.ObjURL)
      const dedupeKey = mid || orig
      if (!dedupeKey || seen.has(dedupeKey)) continue
      const w = Number(it.width ?? 0)
      const h = Number(it.height ?? 0)
      const sc = cropScore(w, h)
      if (sc < -900 || w < 640) continue
      const hay = normTitle(
        decodeHtml(String(it.fromPageTitleEnc || it.fromPageTitle || '')).replace(/<[^>]+>/g, '')
      )
      if (want && hay && !hay.includes(want)) continue
      seen.add(dedupeKey)
      // 优先用原图保证平板端 Hero 清晰；超过 4K 的原图解码占用太大，退回百度 800px 中转图
      const useOrig = Boolean(orig && orig !== mid && w <= 3840 && h <= 2160)
      out.push({
        url: useOrig ? orig : mid || orig,
        referer: 'https://image.baidu.com/',
        alt: useOrig && mid ? { url: mid, referer: 'https://image.baidu.com/' } : undefined,
        score: 35 + sc + (hay.includes(want) ? 30 : 0) + (y && hay.includes(y) ? 12 : 0)
      })
    }
  }
  const first = await Promise.all(variants.map((q) => baiduSearchImages(q, 0).catch(() => [])))
  first.forEach(collect)
  // 第一页横图不够时再翻一页；多数片名第一页已经够用，不会白白多发请求
  if (out.length < 4) {
    const more = await Promise.all(variants.slice(0, 2).map((q) => baiduSearchImages(q, 24).catch(() => [])))
    more.forEach(collect)
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 10)
}

async function quickJsonWithHeaders(url: string, referer: string, timeout: number): Promise<any> {
  const txt = await httpText(url, {
    timeout,
    retries: 0,
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Referer: referer,
      Accept: 'application/json, text/plain, */*'
    }
  })
  return JSON.parse(txt) as unknown
}

async function downloadBackdropBlob(url: string, referer?: string): Promise<string> {
  const buf = await httpBuffer(url, {
    timeout: 6500,
    retries: 0,
    referer,
    headers: { Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8' }
  })
  if (!buf || buf.byteLength < 4096) throw new Error('横幅图片为空')
  if (buf.byteLength > 8 * 1024 * 1024) throw new Error('横幅图片过大')
  const bytes = new Uint8Array(buf)
  const dims = imageDims(bytes)
  if (dims) {
    const ratio = dims.w / dims.h
    if (ratio < 1.25 || ratio > 3.2 || dims.w < 480) throw new Error('不是横版图片')
  }
  return URL.createObjectURL(new Blob([buf], { type: backdropMime(bytes) }))
}

async function fetchBackdropBlob(
  cand: BackdropCandidate
): Promise<{ url: string; srcUrl: string; srcReferer?: string }> {
  const tries: Array<{ url: string; referer?: string }> = [{ url: cand.url, referer: cand.referer }]
  if (cand.alt?.url && cand.alt.url !== cand.url) tries.push(cand.alt)
  let lastErr: unknown = new Error('横幅图片获取失败')
  for (const t of tries) {
    try {
      const url = await downloadBackdropBlob(t.url, t.referer)
      return { url, srcUrl: t.url, srcReferer: t.referer }
    } catch (err) {
      lastErr = err
    }
  }
  throw lastErr
}

/** 同一线路取前几张并发下载，谁先成功用谁，避免单张图床慢拖住整个首页 */
function fetchFirstBackdrop(
  cands: BackdropCandidate[],
  limit: number
): Promise<{ cand: BackdropCandidate; url: string; srcUrl: string; srcReferer?: string } | null> {
  const list = cands.slice(0, limit)
  if (!list.length) return Promise.resolve(null)
  return new Promise((resolve) => {
    let left = list.length
    let done = false
    for (const cand of list) {
      fetchBackdropBlob(cand)
        .then((fetched) => {
          if (done) {
            try {
              URL.revokeObjectURL(fetched.url)
            } catch {
              /* ignore */
            }
            return
          }
          done = true
          resolve({ cand, url: fetched.url, srcUrl: fetched.srcUrl, srcReferer: fetched.srcReferer })
        })
        .catch(() => {
          left--
          if (!left && !done) resolve(null)
        })
    }
  })
}

async function resolveBackdrop(name: string, year: string, key: string): Promise<BackdropResult | null> {
  const file = await backdropFile()
  const cached = file.get()[key]
  if (cached && Date.now() - cached.at < BACKDROP_TTL) {
    if (!cached.url) {
      if (Date.now() - cached.at < BACKDROP_FAIL_TTL) return null
    } else {
      try {
        const fetched = await fetchBackdropBlob({ url: cached.url, referer: cached.referer, score: 0 })
        keepBackdropBlob(key, fetched.url)
        markBackdropUsed(key, cached.url)
        return { url: fetched.url }
      } catch {
        /* 旧图失效，重新走一遍来源 */
      }
    }
  }

  // 线路顺序：TMDB → 豆瓣官方剧照 → 百度图片 → 必应图片 → 360 图片
  const providers: Array<{ name: string; run: (n: string, y: string) => Promise<BackdropCandidate[]> }> = [
    { name: 'tmdb', run: tmdbBackdropCandidates },
    { name: 'douban', run: doubanBackdropCandidates },
    { name: 'baidu', run: baiduBackdropCandidates },
    { name: 'bing', run: bingBackdropCandidates },
    { name: '360', run: so360BackdropCandidates }
  ]

  for (const provider of providers) {
    let list: BackdropCandidate[] = []
    try {
      list = await provider.run(name, year)
    } catch {
      continue
    }
    if (!list.length) continue
    const picked = await fetchFirstBackdrop(list, provider.name === 'douban' || provider.name === 'tmdb' ? 2 : 3)
    if (picked) {
      const usedUrl = picked.srcUrl || picked.cand.url
      const usedReferer = picked.srcReferer ?? picked.cand.referer
      keepBackdropBlob(key, picked.url, picked.cand.overview)
      markBackdropUsed(key, usedUrl)
      file.update((all) => {
        const next: BackdropStore = {
          ...all,
          [key]: {
            at: Date.now(),
            url: usedUrl,
            referer: usedReferer,
            source: provider.name
          }
        }
        pruneBackdrops(next)
        return next
      })
      return { url: picked.url, overview: picked.cand.overview }
    }
  }

  file.update((all) => {
    const next: BackdropStore = {
      ...all,
      [key]: { at: Date.now(), url: '', referer: '', source: 'none' }
    }
    pruneBackdrops(next)
    return next
  })
  return null
}

/** 影片横版背景图：多线路获取并下载为本地 blob，避免豆瓣等图床防盗链导致空白 */
export async function metaBackdrop(
  name: string,
  year: string
): Promise<{ url: string; overview?: string } | null> {
  const clean = String(name ?? '').trim()
  if (!clean) return null
  const key = metaKey(clean, year)
  const mem = backdropMem.get(key)
  if (mem && Date.now() - mem.at < BACKDROP_MEM_TTL) return { url: mem.url, overview: mem.overview }
  const running = backdropInflight.get(key)
  if (running) return running
  const job = (async () => {
    let r = await resolveBackdrop(clean, year, key)
    if (r || !String(year ?? '').trim()) return r
    /* 带年份搜不到时（片名带副标题、年份偏差等），退回不带年份再找一次 */
    const plainKey = metaKey(clean, '')
    if (plainKey === key) return r
    r = await resolveBackdrop(clean, '', plainKey)
    if (r) {
      const file = await backdropFile()
      const hit = file.get()[plainKey]
      if (hit?.url) {
        markBackdropUsed(key, hit.url)
        file.update((all) => ({ ...all, [key]: { ...hit } }))
      }
    }
    return r
  })().finally(() => {
    backdropInflight.delete(key)
  })
  backdropInflight.set(key, job)
  return job
}

/**
 * 首页 Hero「换一张图」：绕过 7 天缓存，按线路重新找一张当前没用过的横图。
 * 记录每次用过的原图地址，轮流换图时不会总是回到同一张。
 */
export async function metaBackdropRefresh(
  name: string,
  year: string
): Promise<{ url: string; overview?: string } | null> {
  const clean = String(name ?? '').trim()
  if (!clean) return null
  const key = metaKey(clean, year)
  const providers: Array<{ name: string; run: (n: string, y: string) => Promise<BackdropCandidate[]> }> = [
    { name: 'tmdb', run: tmdbBackdropCandidates },
    { name: 'douban', run: doubanBackdropCandidates },
    { name: 'baidu', run: baiduBackdropCandidates },
    { name: 'bing', run: bingBackdropCandidates },
    { name: '360', run: so360BackdropCandidates }
  ]
  const file = await backdropFile()
  const used = backdropUsed.get(key) ?? new Set<string>()
  const tryFind = async (n: string, y: string, storeKey: string): Promise<BackdropResult | null> => {
    for (const provider of providers) {
      let list: BackdropCandidate[] = []
      try {
        list = await provider.run(n, y)
      } catch {
        continue
      }
      const fresh = list.filter((c) => !used.has(c.url))
      if (!fresh.length) continue
      const picked = await fetchFirstBackdrop(fresh, 3)
      if (!picked) continue
      const usedUrl = picked.srcUrl || picked.cand.url
      const usedReferer = picked.srcReferer ?? picked.cand.referer
      markBackdropUsed(storeKey, usedUrl)
      keepBackdropBlob(storeKey, picked.url, picked.cand.overview)
      file.update((all) => {
        const next: BackdropStore = {
          ...all,
          [storeKey]: {
            at: Date.now(),
            url: usedUrl,
            referer: usedReferer,
            source: provider.name
          }
        }
        pruneBackdrops(next)
        return next
      })
      return { url: picked.url, overview: picked.cand.overview }
    }
    return null
  }
  let r = await tryFind(clean, year, key)
  if (!r && String(year ?? '').trim()) {
    const plainKey = metaKey(clean, '')
    if (plainKey !== key) r = await tryFind(clean, '', plainKey)
    if (r?.url) {
      const hit = file.get()[plainKey]
      if (hit?.url) {
        markBackdropUsed(key, hit.url)
        file.update((all) => ({ ...all, [key]: { ...hit } }))
      }
    }
  }
  return r
}

/** 多源头像兜底：豆瓣缺头像时，依次试 TMDB 影人、中文维基百科 */
export async function enrichActorAvatar(name: string, current?: string): Promise<string> {
  if (current) return current
  const clean = String(name ?? '').trim()
  if (!clean) return ''
  const file = await avatarFile()
  const hit = file.get()[clean]
  if (hit && Date.now() - hit.at < 7 * 24 * 3600_000) return hit.url
  let url = ''
  try {
    if (tmdbKey()) {
      const data = await tmdbGet(`/search/person?query=${encodeURIComponent(clean)}&include_adult=false`)
      const p = Array.isArray(data?.results)
        ? data.results.find((x: any) => x?.profile_path)
        : null
      if (p?.profile_path) url = `https://image.tmdb.org/t/p/w185${p.profile_path}`
    }
  } catch {
    /* 换下一个来源 */
  }
  if (!url) {
    try {
      const txt = await httpText(
        `https://zh.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(clean)}?redirect=true`,
        { timeout: 4500, headers: { Accept: 'application/json' } }
      )
      const j = JSON.parse(txt)
      url = String(j?.thumbnail?.source || j?.originalimage?.source || '').replace(/^http:\/\//, 'https://')
    } catch {
      /* 维基不通就留空 */
    }
  }
  file.update((all) => {
    const next = { ...all, [clean]: { at: Date.now(), url } }
    if (Object.keys(next).length > 400) {
      const keys = Object.keys(next)
      for (const k of keys.slice(0, keys.length - 400)) delete next[k]
    }
    return next
  })
  return url
}

async function enrichCreditsAvatars(data: CreditsResult): Promise<CreditsResult> {
  const targets = data.actors.slice(0, 12).filter((a) => !a.avatar && a.name)
  if (!targets.length) return data
  const results = await Promise.allSettled(targets.map((a) => enrichActorAvatar(a.name, a.avatar)))
  const urls = new Map<string, string>()
  targets.forEach((a, i) => {
    const r = results[i]
    if (r?.status === 'fulfilled' && r.value) urls.set(a.name, r.value)
  })
  if (!urls.size) return data
  return {
    ...data,
    actors: data.actors.map((a) => (a.avatar ? a : { ...a, avatar: urls.get(a.name) || '' }))
  }
}

export async function metaCredits(
  subjectId: string,
  name: string,
  year: string
): Promise<CreditsResult> {
  const empty: CreditsResult = { directors: [], actors: [] }
  const direct = String(subjectId ?? '').trim()
  const ids = /^\d+$/.test(direct) ? [direct] : await subjectCandidates(name, year)
  if (!ids.length) return empty

  const file = await castFile()
  const store = file.get()

  for (const id of ids) {
    const hit = store[id]
    if (hit && Date.now() - hit.at < CAST_TTL) {
      if (hit.data.actors.length || hit.data.directors.length) return hit.data
      continue
    }
    try {
      const raw = await fetchCredits(id)
      const data = await enrichCreditsAvatars(raw)
      if (data.actors.length || data.directors.length) {
        file.update((all) => {
          const next: CastStore = { ...all, [id]: { at: Date.now(), data } }
          prune(next, MAX_CAST_ENTRIES)
          return next
        })
        return data
      }
    } catch {
      /* 换下一个候选条目 */
    }
  }
  return empty
}

/* ------------------------------------------------------- 演员详情与作品 */

export async function metaActor(actorId: string): Promise<ActorInfo | null> {
  const id = String(actorId ?? '').trim()
  if (!/^\d+$/.test(id)) return null

  const file = await actorFile()
  const hit = file.get()[id]
  if (hit && Date.now() - hit.at < CAST_TTL) return hit.data

  try {
    const referer = `https://m.douban.com/movie/celebrity/${id}/`
    const [info, firstWorks] = await Promise.all([
      getJson(`https://m.douban.com/rexxar/api/v2/celebrity/${id}`, referer),
      getJson(`https://m.douban.com/rexxar/api/v2/celebrity/${id}/works?start=0&count=50`, referer)
    ])

    const rawWorks: any[] = Array.isArray(firstWorks?.works) ? firstWorks.works.slice() : []
    const total = Number(firstWorks?.total ?? 0) || 0
    if (rawWorks.length >= 50 && total > 50) {
      try {
        const more = await getJson(
          `https://m.douban.com/rexxar/api/v2/celebrity/${id}/works?start=50&count=50`,
          referer
        )
        if (Array.isArray(more?.works)) rawWorks.push(...more.works)
      } catch {
        /* 第一页也够用 */
      }
    }

    const seen = new Set<string>()
    const works: ActorWork[] = []
    for (const it of rawWorks) {
      const w = it?.work
      if (!w) continue
      const wid = String(w.id ?? '')
      if (!wid || seen.has(wid)) continue
      seen.add(wid)
      const cover = w.pic ?? {}
      const pic = String(
        cover?.normal ?? cover?.large ?? cover?.small ?? w.cover_url ?? ''
      ).replace(/^http:\/\//, 'https://')
      const rating = Number(w?.rating?.value ?? 0) || 0
      const count = Number(w?.rating?.count ?? 0) || 0
      works.push({
        id: wid,
        title: String(w.title ?? '').trim(),
        year: String(w.year ?? '').trim(),
        rating,
        count,
        pic,
        roles: Array.isArray(it?.roles) ? it.roles.map((x: any) => String(x)) : [],
        url: String(w.url ?? `https://movie.douban.com/subject/${wid}/`)
      })
    }

    // 知名度：豆瓣评价人数越多越靠前，同人数再按评分高到低
    works.sort((a, b) => b.count - a.count || b.rating - a.rating)

    const infoPairs: [string, string][] = []
    const extraInfo = info?.extra?.info
    if (Array.isArray(extraInfo)) {
      for (const pair of extraInfo) {
        if (Array.isArray(pair) && pair.length >= 2) {
          infoPairs.push([String(pair[0]), String(pair[1])])
        }
      }
    }
    const rawAvatar = String(
      info?.cover_img?.url ??
        info?.cover_img ??
        info?.cover?.large?.url ??
        info?.cover?.normal?.url ??
        ''
    ).replace(/^http:\/\//, 'https://')
    const actorName = String(info?.title ?? '').trim()
    const avatar = rawAvatar || (await enrichActorAvatar(actorName))

    const out: ActorInfo = {
      id,
      name: String(info?.title ?? '').trim(),
      latin: String(info?.latin_title ?? '').trim(),
      avatar,
      info: infoPairs,
      works: works.slice(0, 60)
    }
    file.update((all) => {
      const next: ActorStore = { ...all, [id]: { at: Date.now(), data: out } }
      prune(next, MAX_ACTOR_ENTRIES)
      return next
    })
    return out
  } catch {
    return null
  }
}

/* ------------------------------------------------------- 影片详情 / 短评 */

function yearOf(s: string): number {
  const m = /(19|20)\d{2}/.exec(String(s ?? ''))
  return m ? Number(m[0]) : 0
}

function metaKey(name: string, year: string): string {
  return `${normTitle(name)}|${yearOf(year)}`
}

function parseSubjectJson(j: any, id: string): DoubanMeta | null {
  if (!j || !j.title) return null
  const tv = Boolean(j.is_tv) || j.type === 'tv'
  const rawRating = Number(j?.rating?.value ?? 0) || 0
  const rating = Math.round(rawRating * 10) / 10
  const ratingCount = Number(j?.rating?.count ?? 0) || 0
  const pickPic = (v: any): string =>
    String(v?.large ?? v?.normal ?? v?.small ?? (typeof v === 'string' ? v : '')).replace(/^http:\/\//, 'https://')
  const creditOf = (raw: any, role: string): Credit => {
    const rawAvatar = raw?.avatar
    const avatar =
      typeof rawAvatar === 'string'
        ? rawAvatar
        : pickPic(rawAvatar?.large ? rawAvatar.large : rawAvatar?.normal ? rawAvatar.normal : rawAvatar?.small)
    const char = String(raw?.character ?? '').trim()
    return {
      name: String(raw?.name ?? '').trim(),
      avatar: avatar ? avatar.replace(/^http:\/\//, 'https://') : undefined,
      role: char ? char.replace(/^饰\s*/, '') : role,
      id: raw?.id !== undefined ? String(raw.id) : undefined,
      latin: String(raw?.latin_name ?? '').trim() || undefined
    }
  }
  const pubRaw = Array.isArray(j.pubdate) ? j.pubdate[0] : j.pubdate
  const pubdate = String(pubRaw ?? '')
  return {
    id: String(j.id ?? id),
    title: String(j.title).trim(),
    year: String(j.year ?? ''),
    rating,
    ratingCount,
    stars: Number(j?.rating?.star_count ?? 0) || Math.round(rating / 2),
    genres: Array.isArray(j.genres) ? j.genres.map(String) : [],
    countries: Array.isArray(j.countries) ? j.countries.map(String) : [],
    durations: Array.isArray(j.durations) ? j.durations.map(String) : [],
    pubdate,
    languages: Array.isArray(j.languages) ? j.languages.map(String) : [],
    directors: (Array.isArray(j.directors) ? j.directors : [])
      .map((x: any) => creditOf(x, '导演'))
      .filter((x: Credit) => x.name),
    actors: (Array.isArray(j.actors) ? j.actors : [])
      .map((x: any) => creditOf(x, '演员'))
      .filter((x: Credit) => x.name),
    intro: String(j.intro ?? ''),
    aka: Array.isArray(j.aka) ? j.aka.map(String) : [],
    originalTitle: String(j.original_title ?? ''),
    isTv: tv,
    url: `https://movie.douban.com/subject/${String(j.id ?? id)}/`,
    pic: pickPic(j.pic) || String(j.cover_url ?? '').replace(/^http:\/\//, 'https://')
  }
}

async function fetchDoubanDetail(cand: SearchCand): Promise<DoubanMeta | null> {
  const path = cand.isTv ? 'tv' : 'movie'
  const data = await getJson(
    `https://m.douban.com/rexxar/api/v2/${path}/${cand.id}?for_mobile=1`,
    `https://m.douban.com/movie/subject/${cand.id}/`
  )
  return parseSubjectJson(data, cand.id)
}

async function fetchInterestsComments(id: string, isTv: boolean, limit = 12): Promise<DoubanComment[]> {
  const path = isTv ? 'tv' : 'movie'
  try {
    const data = await getJson(
      `https://m.douban.com/rexxar/api/v2/${path}/${id}/interests?count=${limit}&start=0&order_by=hot`,
      `https://m.douban.com/movie/subject/${id}/`
    )
    const list: any[] = Array.isArray(data?.interests) ? data.interests : []
    const out: DoubanComment[] = []
    for (const it of list) {
      const text = String(it?.comment ?? '').trim()
      if (!text) continue
      const u = it?.user ?? {}
      out.push({
        user: String(u?.name ?? '豆瓣用户').trim() || '豆瓣用户',
        avatar: String(u?.avatar ?? '').replace(/^http:\/\//, 'https://'),
        rating: Number(it?.rating?.value ?? 0) || 0,
        text,
        votes: Number(it?.vote_count ?? 0) || 0,
        at: String(it?.create_time ?? '').slice(0, 10),
        source: '豆瓣'
      })
      if (out.length >= limit) break
    }
    return out
  } catch {
    return []
  }
}

const dbCmtInflight = new Map<string, Promise<DoubanComment[]>>()

async function doubanCommentsFor(
  name: string,
  year: string,
  candHint?: SearchCand
): Promise<DoubanComment[]> {
  const key = metaKey(name, year)
  if (!key || key === '|0') return []
  const file = await cmtFile()
  const hit = file.get()[`d:${key}`]
  if (hit && Date.now() - hit.at < (hit.data.length ? DB_CMT_TTL : 30 * 60_000)) return hit.data

  const jobKey = `d:${key}`
  const running = dbCmtInflight.get(jobKey)
  if (running) return running

  const job = (async () => {
    const cands = candHint ? [candHint, ...(await searchDouban(name, year)).filter((c) => c.id !== candHint.id)] : await searchDouban(name, year)
    const wy = yearOf(year)
    for (const cand of cands.slice(0, 2)) {
      const py = yearOf(cand.year)
      if (wy && py && Math.abs(py - wy) > 3) continue
      const list = await fetchInterestsComments(cand.id, cand.isTv, 12)
      if (list.length) return list
    }
    return []
  })()
  dbCmtInflight.set(jobKey, job)
  try {
    const data = await job
    file.update((all) => {
      const next: CmtStore = { ...all, [jobKey]: { at: Date.now(), data } }
      prune(next, MAX_CMT_ENTRIES)
      return next
    })
    return data
  } finally {
    dbCmtInflight.delete(jobKey)
  }
}

const detailInflight = new Map<string, Promise<FilmMeta | null>>()

export async function metaDetail(name: string, year: string): Promise<FilmMeta | null> {
  const key = metaKey(name, year)
  if (!key || key === '|0') return null
  const file = await detailFile()
  const hit = file.get()[key]
  if (hit && Date.now() - hit.at < META_TTL) return hit.data

  const running = detailInflight.get(key)
  if (running) return running

  const job = (async (): Promise<FilmMeta | null> => {
    const cands = await searchDouban(name, year)
    if (!cands.length) return null
    const wy = yearOf(year)
    const cand = cands.find((c) => !wy || !yearOf(c.year) || Math.abs(yearOf(c.year) - wy) <= 3) ?? cands[0]
    let douban: DoubanMeta | null = null
    try {
      douban = await fetchDoubanDetail(cand)
    } catch {
      douban = null
    }
    if (!douban) return null
    let comments: DoubanComment[] = []
    try {
      comments = await doubanCommentsFor(name, year, cand)
    } catch {
      /* 短评失败不影响详情 */
    }
    const meta: FilmMeta = {
      key,
      name,
      year: douban.year || year,
      douban,
      comments: comments.length ? comments : undefined,
      at: Date.now()
    }
    file.update((all) => {
      const next: MetaStore = { ...all, [key]: { at: Date.now(), data: meta } }
      prune(next, MAX_META_ENTRIES)
      return next
    })
    return meta
  })()
  detailInflight.set(key, job)
  try {
    return await job
  } finally {
    detailInflight.delete(key)
  }
}

/* ------------------------------------------------------------ 猫眼短评 */

function maoyanTitleNorm(s: string): string {
  const cn: Record<string, string> = {
    一: '1',
    二: '2',
    三: '3',
    四: '4',
    五: '5',
    六: '6',
    七: '7',
    八: '8',
    九: '9',
    十: '10'
  }
  let t = String(s ?? '').toLowerCase()
  t = t.replace(/第([一二三四五六七八九十\d]+)季/g, (_, d: string) => cn[d] || d)
  t = t.replace(/season\s*(\d+)/g, '$1')
  return t.replace(/[\s:：·\-—.。!！?？,，'"“”‘’（）()【】[\]]/g, '')
}

function firstYearOfMovie(x: Record<string, unknown>): number {
  const years: number[] = []
  for (const key of ['rt', 'frt', 'pubDesc']) {
    const raw = String(x[key] ?? '')
    for (const m of raw.matchAll(/(19|20)\d{2}/g)) years.push(Number(m[0]))
  }
  return years.length ? Math.min(...years) : 0
}

async function maoyanGet(url: string, referer: string): Promise<string> {
  return httpText(url, {
    timeout: 7000,
    retries: 1,
    headers: {
      'User-Agent': UA_MOBILE,
      Referer: referer,
      'accept-language': 'zh-CN,zh;q=0.9'
    }
  })
}

async function maoyanMovieId(name: string, year: string): Promise<string> {
  const raw = await maoyanGet(
    `https://m.maoyan.com/ajax/search?kw=${encodeURIComponent(name)}&cityId=1&stype=-1`,
    'https://m.maoyan.com/'
  )
  const data = JSON.parse(raw) as { movies?: { list?: Record<string, unknown>[] } }
  const list = Array.isArray(data?.movies?.list) ? data.movies!.list! : []
  const want = maoyanTitleNorm(name)
  const wy = yearOf(year)
  let best: { id: string; diff: number; wish: number } | null = null
  for (const it of list) {
    if (maoyanTitleNorm(String(it.nm ?? '')) !== want) continue
    const id = String(it.id ?? '').trim()
    if (!/^\d+$/.test(id)) continue
    const py = firstYearOfMovie(it)
    const diff = wy && py ? Math.abs(py - wy) : 0
    if (wy && py && diff > 3) continue
    const wish = Number(it.wish ?? 0) || 0
    if (!best || diff < best.diff || (diff === best.diff && wish > best.wish)) {
      best = { id, diff, wish }
    }
  }
  return best?.id ?? ''
}

const myCmtInflight = new Map<string, Promise<DoubanComment[]>>()

async function maoyanComments(name: string, year: string, limit = 12): Promise<DoubanComment[]> {
  const key = metaKey(name, year)
  if (!key || key === '|0') return []
  const file = await cmtFile()
  const storeKey = `m:${key}`
  const hit = file.get()[storeKey]
  if (hit && Date.now() - hit.at < (hit.data.length ? MY_CMT_TTL : 10 * 60_000)) return hit.data

  const running = myCmtInflight.get(storeKey)
  if (running) return running

  const job = (async () => {
    try {
      const id = await maoyanMovieId(name, year)
      if (!id) return []
      const raw = await maoyanGet(
        `https://m.maoyan.com/mmdb/comments/movie/${id}.json?v=yes&offset=0&limit=${limit}`,
        `https://m.maoyan.com/movie/${id}`
      )
      const data = JSON.parse(raw) as { cmts?: Record<string, unknown>[]; hcmts?: Record<string, unknown>[] }
      const rawList = [
        ...(Array.isArray(data?.hcmts) ? data.hcmts : []),
        ...(Array.isArray(data?.cmts) ? data.cmts : [])
      ]
      const seen = new Set<string>()
      const out: DoubanComment[] = []
      for (const c of rawList) {
        const cid = String(c.id ?? '')
        if (cid && seen.has(cid)) continue
        if (cid) seen.add(cid)
        const text = String(c.content ?? '')
          .replace(/\s+/g, ' ')
          .trim()
        if (!text) continue
        out.push({
          user: String(c.nickName ?? c.nick ?? '猫眼用户').trim() || '猫眼用户',
          avatar: String(c.avatarurl ?? '').replace(/^http:\/\//, 'https://'),
          rating: Number(c.score ?? 0) || 0,
          text,
          votes: Number(c.approve ?? 0) || 0,
          at: String(c.time ?? c.startTime ?? '').slice(0, 10),
          source: '猫眼'
        })
        if (out.length >= limit) break
      }
      return out
    } catch {
      return []
    }
  })()
  myCmtInflight.set(storeKey, job)
  try {
    const data = await job
    file.update((all) => {
      const next: CmtStore = { ...all, [storeKey]: { at: Date.now(), data } }
      prune(next, MAX_CMT_ENTRIES)
      return next
    })
    return data
  } finally {
    myCmtInflight.delete(storeKey)
  }
}

/** 短评多源聚合：豆瓣 + 猫眼，交错排列让两边热门都能露出来 */
export async function metaComments(name: string, year: string): Promise<DoubanComment[]> {
  if (!String(name ?? '').trim()) return []
  const [douban, maoyan] = await Promise.all([
    doubanCommentsFor(name, year).catch(() => []),
    maoyanComments(name, year).catch(() => [])
  ])
  const db = douban.map((c) => ({ ...c, source: c.source || '豆瓣' }))
  if (!db.length) return maoyan
  if (!maoyan.length) return db
  const out: DoubanComment[] = []
  const max = Math.max(db.length, maoyan.length)
  for (let i = 0; i < max; i++) {
    if (db[i]) out.push(db[i])
    if (maoyan[i]) out.push(maoyan[i])
  }
  return out
}