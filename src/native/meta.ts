import type { ActorInfo, ActorWork, Credit, DoubanComment, DoubanMeta, FilmMeta } from '@shared/types'
import { httpText } from './http'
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

async function getJson(url: string, referer: string): Promise<any> {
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
  const txt = await httpText(url, { timeout: 10000, retries: 1, headers })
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

async function searchDouban(name: string, year: string): Promise<SearchCand[]> {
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
      const data = await getJson(url, 'https://m.douban.com/search/')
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

/** 影片横版背景图：有 TMDB Key 时优先 TMDB，失败返回 null 由页面回退竖版封面 */
export async function metaBackdrop(
  name: string,
  year: string
): Promise<{ url: string; overview?: string } | null> {
  if (!tmdbKey() || !name.trim()) return null
  try {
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
    if (!top) return null
    return {
      url: `https://image.tmdb.org/t/p/w1280${top.backdrop_path}`,
      overview: String(top.overview ?? '')
    }
  } catch {
    return null
  }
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