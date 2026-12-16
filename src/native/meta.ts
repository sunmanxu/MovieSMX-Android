import type { ActorInfo, ActorWork, Credit } from '@shared/types'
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
  score: number
}

async function subjectCandidates(name: string, year: string): Promise<string[]> {
  const want = normTitle(name)
  if (!want) return []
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
        seen.add(id)
        found.push({ id, score: sc })
      }
      found.sort((a, b) => b.score - a.score)
      if (found.length) return found.slice(0, 3).map((x) => x.id)
    } catch {
      /* 换下一个接口 */
    }
  }
  return []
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
      const data = await fetchCredits(id)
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
    const avatar = String(
      info?.cover_img?.url ??
        info?.cover_img ??
        info?.cover?.large?.url ??
        info?.cover?.normal?.url ??
        ''
    ).replace(/^http:\/\//, 'https://')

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