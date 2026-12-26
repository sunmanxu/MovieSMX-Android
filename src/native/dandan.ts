/**
 * 弹弹 play（dandanplay）直连弹幕源。
 *
 * 走安卓原生 CapacitorHttp（OkHttp），不受 WebView CORS 限制，也便于带自定义 UA。
 * 接口通过 weeblify 镜像转发：
 *   https://api.danmaku.weeblify.app/ddp/v1?path=<encodeURIComponent(apiPath)>
 *
 * 自动匹配流程：
 * 1. 先用站内片名直搜弹弹 play（/v2/search/anime）
 * 2. 标题、季数、年份都匹配得上才用；标题译名不一致时走 Bangumi 搜索映射
 *    （https://api.bgm.tv/search/subject/... → /v2/bangumi/bgmtv/{subjectId}）
 * 3. 取番剧详情，按集数找 episodeId，再拉评论
 *
 * 这里的网络请求都带独立超时；外层再套总超时，弹弹 play 挂掉不会把播放器拖死。
 */

import type { DanmakuHit, DanmakuItem, DanmakuResult } from '@shared/types'
import { httpJson, httpText } from './http'

const MIRROR = 'https://api.danmaku.weeblify.app/ddp/v1?path='
const BGM_UA = 'MovieSMX/1.2.7 (https://sunmanxu.cn)'
const SEARCH_TIMEOUT = 5000
const DETAIL_TIMEOUT = 5000
const COMMENT_TIMEOUT = 10000
const TOTAL_TIMEOUT = 20000

function ddpUrl(apiPath: string): string {
  return `${MIRROR}${encodeURIComponent(apiPath)}`
}

async function ddpGet<T>(apiPath: string, timeout: number): Promise<T> {
  const data = await httpJson<T>(ddpUrl(apiPath), {
    timeout,
    retries: 0,
    headers: { Accept: 'application/json' }
  })
  if (data && typeof data === 'object' && (data as { success?: unknown }).success === false) {
    const msg = String((data as { errorMessage?: unknown }).errorMessage ?? '弹弹 play 返回失败')
    throw new Error(msg)
  }
  return data
}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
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

/* ------------------------------------------------------------ 标题 / 季数匹配 */

const CN_DIGIT: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9
}

function cnToNum(s: string): number {
  if (/^\d+$/.test(s)) return Number(s)
  if (s === '十') return 10
  if (s.length === 1) return CN_DIGIT[s] ?? NaN
  const m = /^([一二三四五六七八九])?十([一二三四五六七八九])?$/.exec(s)
  if (m) return (m[1] ? CN_DIGIT[m[1]] : 1) * 10 + (m[2] ? CN_DIGIT[m[2]] : 0)
  return NaN
}

function normalTitle(raw: string): string {
  return String(raw ?? '')
    .replace(/from\s+\S+$/i, '')
    .replace(/[（(][^)）]*[)）]/g, '')
    .replace(/【[^】]*】/g, '')
    .replace(/[\s·:：\-—_,，.。!！?？'"“”‘’]/g, '')
    .toLowerCase()
    .trim()
}

const ROMAN_SEASON: Record<string, number> = {
  i: 1,
  ii: 2,
  iii: 3,
  iv: 4,
  v: 5,
  vi: 6,
  vii: 7,
  viii: 8,
  ix: 9,
  x: 10
}

/** 解析季数：支持「第二季 / Season 2 / S2 / Ⅱ / II」；没写季数返回 null */
function parseSeason(raw: string): { season: number | null; stem: string } {
  const text = String(raw ?? '')
  let season: number | null = null
  let stem = text
  let m = /第\s*([一二三四五六七八九十\d]+)\s*季/.exec(text)
  if (m) {
    const n = cnToNum(m[1] as string)
    if (Number.isFinite(n)) {
      season = n
      stem = text.replace(m[0], ' ')
    }
  }
  if (season === null) {
    m = /(?:season|season\s*no\.?)\s*0?(\d{1,2})/i.exec(text)
    if (m) {
      season = Number(m[1])
      stem = text.replace(m[0], ' ')
    }
  }
  if (season === null) {
    m = /(?:^|[\s._\-])(?:s)\s*0?(\d{1,2})(?=$|[\s._\-])/i.exec(text)
    if (m) {
      season = Number(m[1])
      stem = text.replace(m[0], ' ')
    }
  }
  if (season === null) {
    const roman = /(?:^|[\s._\-])(viii|vii|iii|ii|iv|vi|ix|v|x|i)(?=$|[\s._\-])/i.exec(text)
    if (roman) {
      season = ROMAN_SEASON[roman[1]!.toLowerCase()] ?? null
      if (season !== null) stem = text.replace(roman[0], ' ')
    }
  }
  if (season === null) {
    // 中日文片名里紧贴的罗马数字/全角数字，如「幼女战记Ⅱ」
    const attached = /([ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ])/u.exec(text)
    if (attached) {
      const map: Record<string, number> = {
        'Ⅰ': 1,
        'Ⅱ': 2,
        'Ⅲ': 3,
        'Ⅳ': 4,
        'Ⅴ': 5,
        'Ⅵ': 6,
        'Ⅶ': 7,
        'Ⅷ': 8,
        'Ⅸ': 9,
        'Ⅹ': 10
      }
      season = map[attached[1]!] ?? null
      if (season !== null) stem = text.replace(attached[0], ' ')
    }
  }
  if (season === null) {
    const bare = /(Ⅰ|Ⅱ|Ⅲ|Ⅳ|Ⅴ|Ⅵ|Ⅶ|Ⅷ|Ⅸ|Ⅹ)$/.exec(text.trim())
    if (bare) {
      const map: Record<string, number> = { 'Ⅰ': 1, 'Ⅱ': 2, 'Ⅲ': 3, 'Ⅳ': 4, 'Ⅴ': 5, 'Ⅵ': 6, 'Ⅶ': 7, 'Ⅷ': 8, 'Ⅸ': 9, 'Ⅹ': 10 }
      season = map[bare[1]!] ?? null
      if (season !== null) stem = text.replace(bare[0], ' ')
    }
  }
  if (season === null) {
    // 采集站常把续集写成「幼女战记2」「芙莉莲2」，末尾 1-2 位数字按季数处理；
    // 限制 1-20 并排除「请回答1988」「赛博朋克2077」这类年份/数字片名
    const trimmed = text.trim()
    const tail = /^(.*\D)(\d{1,2})$/.exec(trimmed)
    if (tail) {
      const n = Number(tail[2])
      if (n >= 1 && n <= 20) {
        season = n
        stem = trimmed.slice(0, trimmed.length - tail[2]!.length)
      }
    }
  }
  return { season, stem }
}

/** 去掉季数判断用的干扰信息（from 来源、方括号标签、年份括号），保留真正的片名与季标 */
function seasonClean(raw: string): string {
  return String(raw ?? '')
    .replace(/from\s+\S+$/i, '')
    .replace(/[【\[][^】\]]*[】\]]/g, '')
    .replace(/[（(]\s*(?:19|20)\d{2}\s*[)）]/g, '')
    .trim()
}

/** 严格匹配用片名：去掉来源/标签/年份，但保留（美版）这类版本说明，避免误配剪辑版 */
function matchTitle(raw: string): string {
  return seasonClean(raw)
    .replace(/[\s·:：\-—_,，.。!！?？'"“”‘’（）()]/g, '')
    .toLowerCase()
    .trim()
}

/** 严格标题匹配：基础片名必须同名，季数冲突直接拒绝；不能只靠包含关系硬套 */
export function titleMatches(query: string, candidate: string): boolean {
  const qRaw = seasonClean(query)
  const cRaw = seasonClean(candidate)
  const q = parseSeason(qRaw)
  const c = parseSeason(cRaw)
  const a = matchTitle(query)
  const b = matchTitle(candidate)
  if (!a || !b) return false
  if (q.season !== null) {
    if ((c.season ?? 1) !== q.season) return false
  } else if (c.season !== null && c.season !== 1) {
    return false
  }
  if (a === b) return true
  const qa = matchTitle(q.stem)
  const cb = matchTitle(c.stem)
  return !!qa && qa === cb
}

function yearOfTitle(raw: string): number | null {
  const m = /(?:^|[^\d])((?:19|20)\d{2})(?:$|[^\d])/.exec(String(raw ?? ''))
  return m ? Number(m[1]) : null
}

function yearOfDate(raw?: string): number | null {
  const m = /^(\d{4})/.exec(String(raw ?? ''))
  return m ? Number(m[1]) : null
}

function lev(a: string, b: string): number {
  if (a === b) return 0
  if (!a.length || !b.length) return Math.max(a.length, b.length)
  let prev: number[] = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur: number[] = [i]
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j]! + 1,
        cur[j - 1]! + 1,
        prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)
      )
    }
    prev = cur
  }
  return prev[b.length]!
}

function seasonsCompatible(query: { season: number | null }, cand: { season: number | null }): boolean {
  const q = query.season ?? 1
  const c = cand.season ?? 1
  return q === c
}

/**
 * 给候选条目打分：季数必须一致，再看片名主干；标题完全不沾边直接否。
 * 年份在两边都有值时作为强约束（避免同名不同年的重制版混在一起）。
 */
function scoreTitle(query: string, candidate: string, candidateYear?: number | null): number {
  const q = parseSeason(query)
  const c = parseSeason(candidate)
  if (!seasonsCompatible(q, c)) return -1
  const qn = normalTitle(query)
  const cn = normalTitle(candidate)
  if (!qn || !cn) return -1
  let score = -1
  if (qn === cn) {
    score = 100
  } else {
    const qs = normalTitle(q.stem)
    const cs = normalTitle(c.stem)
    if (!qs || !cs) return -1
    if (qs === cs) {
      score = 92
    } else if (qs.includes(cs) || cs.includes(qs)) {
      score = Math.min(qs.length, cs.length) >= 2 ? 78 : -1
    } else {
      const dist = lev(qs, cs)
      if (dist <= 1) score = 72
      else if (dist <= 2 && Math.min(qs.length, cs.length) >= 6) score = 62
    }
  }
  if (score < 0) return -1
  const qYear = yearOfTitle(query)
  if (qYear && candidateYear) {
    const diff = Math.abs(qYear - candidateYear)
    if (diff > 1) return -1
    if (diff === 0) score += 8
  }
  return score
}

/* ------------------------------------------------------------ 响应类型 */

interface RawTitle {
  language?: string
  title?: string
}

interface RawEpisode {
  episodeId: number
  episodeTitle?: string
  episodeNumber?: string
}

interface RawBangumi {
  animeId?: number
  animeTitle?: string
  name_cn?: string
  name?: string
  title?: string
  typeDescription?: string
  startDate?: string
  episodeCount?: number
  titles?: RawTitle[]
  metadata?: string[]
  episodes?: RawEpisode[]
  searchKeyword?: string
}

interface RawSearchItem {
  animeId: number
  animeTitle?: string
  name_cn?: string
  name?: string
  title?: string
  titles?: RawTitle[]
  typeDescription?: string
  episodeCount?: number
  startDate?: string
}

interface BgmSearchItem {
  id: number
  name?: string
  name_cn?: string
  type?: number
  air_date?: string
}

interface RawComment {
  p?: string
  m?: string
  t?: number
}

function titleFromRaw(item: RawSearchItem | RawBangumi): string {
  const direct = item.animeTitle || item.name_cn || item.name || item.title
  if (direct) return String(direct)
  const t = (item.titles ?? []).find((x) => x?.title)?.title
  return String(t ?? '')
}

function detailAliases(raw: RawBangumi): string[] {
  const list: string[] = []
  const push = (v: unknown): void => {
    const s = String(v ?? '').trim()
    if (s && !list.includes(s)) list.push(s)
  }
  push(raw.animeTitle)
  push(raw.name_cn)
  push(raw.name)
  push(raw.title)
  push(raw.searchKeyword)
  for (const t of raw.titles ?? []) push(t?.title)
  for (const line of raw.metadata ?? []) {
    const s = String(line ?? '')
    if (!s.includes('别名')) continue
    for (const part of s.split(/别名\s*[:：]/).slice(1)) {
      const v = part.replace(/\s+/g, ' ').trim()
      if (v) push(v)
    }
  }
  return list
}

/* ------------------------------------------------------------ 接口封装 */

async function searchRaw(keyword: string): Promise<RawSearchItem[]> {
  const data = await ddpGet<{ animes?: RawSearchItem[] }>(
    `/v2/search/anime?keyword=${encodeURIComponent(keyword)}`,
    SEARCH_TIMEOUT
  )
  return Array.isArray(data.animes) ? data.animes : []
}

async function getDetail(animeId: number): Promise<RawBangumi> {
  const data = await ddpGet<{ bangumi?: RawBangumi }>(`/v2/bangumi/${animeId}`, DETAIL_TIMEOUT)
  if (!data.bangumi) throw new Error('弹弹 play 没有返回番剧详情')
  return data.bangumi
}

function pickDirect(keyword: string, items: RawSearchItem[]): { item: RawSearchItem; score: number } | null {
  let best: { item: RawSearchItem; score: number } | null = null
  for (const item of items) {
    const title = titleFromRaw(item)
    if (!title) continue
    const score = scoreTitle(keyword, title, yearOfDate(item.startDate))
    if (score < 0) continue
    if (!best || score > best.score) best = { item, score }
  }
  // 至少到「主干包含 / 差一个字」以上才信直搜结果，避免同名片段误选
  return best && best.score >= 70 ? best : null
}

async function bgmSearchOnce(keyword: string): Promise<BgmSearchItem[]> {
  const url = `https://api.bgm.tv/search/subject/${encodeURIComponent(keyword)}?type=2&responseGroup=small`
  try {
    const data = await httpJson<{ list?: BgmSearchItem[] }>(url, {
      timeout: SEARCH_TIMEOUT,
      retries: 0,
      headers: {
        'User-Agent': BGM_UA,
        Accept: 'application/json'
      }
    })
    return Array.isArray(data.list) ? data.list : []
  } catch (err) {
    // 直连偶发失败：稍等重试一次；仍然走同一套原生 OkHttp（CapacitorHttp）
    await new Promise((r) => setTimeout(r, 300))
    const data = await httpJson<{ list?: BgmSearchItem[] }>(url, {
      timeout: SEARCH_TIMEOUT,
      retries: 0,
      headers: {
        'User-Agent': BGM_UA,
        Accept: 'application/json'
      }
    })
    if (!Array.isArray(data.list)) throw err
    return data.list
  }
}

async function bgmSearch(keyword: string): Promise<BgmSearchItem[]> {
  try {
    const list = await bgmSearchOnce(keyword)
    if (list.length) return list
  } catch {
    /* 继续用去掉季数的关键词再试一次 */
  }
  const parsed = parseSeason(keyword)
  const stem = parsed.stem.trim()
  if (parsed.season !== null && stem && stem !== keyword) {
    try {
      return await bgmSearchOnce(stem)
    } catch {
      return []
    }
  }
  return []
}

/** 通过 Bangumi 搜索再映射到弹弹 play 条目（解决站内译名和弹弹 play 标题不一致） */
async function resolveViaBangumi(keyword: string): Promise<RawBangumi[]> {
  const list = await bgmSearch(keyword)
  if (!list.length) return []
  const parsedQ = parseSeason(keyword)
  const qYear = yearOfTitle(keyword)
  const compatible = list
    .filter((x) => {
      const title = String(x.name_cn || x.name || '')
      if (title) {
        if (!seasonsCompatible(parsedQ, parseSeason(title))) return false
      }
      if (qYear) {
        const y = yearOfDate(x.air_date)
        if (y && Math.abs(qYear - y) > 1) return false
      }
      return true
    })
    .slice(0, 4)
  const pool = compatible.length ? compatible : list.slice(0, 2)
  const mapped = await Promise.all(
    pool.map(async (hit) => {
      try {
        const data = await ddpGet<{ bangumi?: RawBangumi }>(
          `/v2/bangumi/bgmtv/${hit.id}`,
          DETAIL_TIMEOUT
        )
        if (!data.bangumi) return null
        const raw = data.bangumi
        // 有些镜像条目的 animeTitle 为空，统一补回可用标题
        if (!raw.animeTitle) raw.animeTitle = titleFromRaw(raw) || String(hit.name_cn || hit.name || '')
        let best = -1
        for (const alias of detailAliases(raw)) {
          const s = scoreTitle(keyword, alias)
          if (s > best) best = s
        }
        if (best < 70) {
          for (const alias of detailAliases(raw)) {
            if (titleMatches(keyword, alias)) {
              best = Math.max(best, 78)
              break
            }
          }
        }
        // 标题完全对不上就不收，不能因为 Bangumi 模糊搜索给了结果就硬映射
        if (best < 70) return null
        return { raw, score: best, originOrder: pool.indexOf(hit) }
      } catch {
        return null
      }
    })
  )
  return mapped
    .filter((x): x is { raw: RawBangumi; score: number; originOrder: number } => Boolean(x))
    .map((x, i) => ({ ...x, rank: x.score - x.originOrder * 2 + (x.score >= 80 ? 30 : 0), idx: i }))
    .sort((a, b) => b.rank - a.rank || a.originOrder - b.originOrder)
    .map((x) => x.raw)
}

/* ------------------------------------------------------------ 评论解析 */

function toHex(color: string | undefined): string {
  const n = Number(color ?? 16777215)
  if (!Number.isFinite(n) || n === 16777215) return ''
  return `#${n.toString(16).padStart(6, '0')}`
}

function toItem(raw: RawComment): DanmakuItem | null {
  const text = String(raw.m ?? '').trim()
  if (!text) return null
  const parts = String(raw.p ?? '').split(',')
  const time = Number(raw.t ?? parts[0] ?? 0)
  if (!Number.isFinite(time) || time < 0) return null
  const mode = Number(parts[1] ?? 1) || 1
  return { time, text, color: toHex(parts[2]), mode, src: 'dandan' }
}

function episodeNo(epLabel: string, epIndex: number): number {
  return Number(/(\d+)/.exec(epLabel)?.[1] ?? epIndex + 1) || epIndex + 1
}

function matchEpisode(eps: RawEpisode[], epLabel: string, epIndex: number): RawEpisode | null {
  if (!eps.length) return null
  const epNo = episodeNo(epLabel, epIndex)
  const numeric = eps.filter((e) => /^\d+$/.test(String(e.episodeNumber ?? '').trim()))
  const byNo = numeric.find((e) => Number(e.episodeNumber) === epNo)
  if (byNo) return byNo
  const byTitle = eps.find((e) => new RegExp(`第\\s*${epNo}\\s*[话話集]`).test(String(e.episodeTitle ?? '')))
  if (byTitle) return byTitle
  // 之前回退到 list 的索引可能撞上 S1/C1 特典集，先在正片里按索引兜底
  return numeric[epIndex] ?? eps[epIndex] ?? eps[0] ?? null
}

async function loadComments(episodeId: number): Promise<DanmakuItem[]> {
  const data = await ddpGet<{ comments?: RawComment[] }>(
    `/v2/comment/${episodeId}?from=0&withRelated=true&chConvert=1`,
    COMMENT_TIMEOUT
  )
  return (Array.isArray(data.comments) ? data.comments : [])
    .map(toItem)
    .filter((c): c is DanmakuItem => Boolean(c))
    .sort((a, b) => a.time - b.time)
}

async function resultFromDetail(
  raw: RawBangumi,
  animeTitle: string,
  epLabel: string,
  epIndex: number
): Promise<DanmakuResult> {
  const eps = raw.episodes ?? []
  if (!eps.length) {
    return { ok: false, count: 0, comments: [], error: '弹弹 play 这个条目下面没有剧集' }
  }
  const ep = matchEpisode(eps, epLabel, epIndex)
  if (!ep) {
    return { ok: false, count: 0, comments: [], error: '弹弹 play 没找到对应集数' }
  }
  const list = await loadComments(ep.episodeId)
  if (!list.length) {
    return {
      ok: false,
      count: 0,
      comments: [],
      error: `弹弹 play 第 ${episodeNo(epLabel, epIndex)} 集还没有弹幕`
    }
  }
  return {
    ok: true,
    count: list.length,
    comments: list,
    episodeTitle: ep.episodeTitle,
    animeTitle: animeTitle || titleFromRaw(raw),
    source: 'dandan',
    sources: ['dandan']
  }
}

/* ------------------------------------------------------------ B站 PGC 弹幕 */

/**
 * 弹弹play 主要收番剧、影视，国产纪录片和 B 站自制综艺经常搜不到。
 * 这里直接查 B 站影视/纪录片条目，按集号取对应 cid 的官方弹幕。
 */
const BILI_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const BILI_TIMEOUT = 7000

interface BiliPgcSearchItem {
  media_id?: number
  season_id?: number
  title?: string
  season_type_name?: string
}

interface BiliPgcEpisode {
  ep_id?: number
  cid?: number
  title?: string
  long_title?: string
}

const biliPgcSearchCache = new Map<string, { at: number; list: BiliPgcSearchItem[] }>()
let biliCookieCache: { at: number; value: string } | null = null

/** B 站搜索接口不带 buvid Cookie 时容易 412，先取一份游客指纹 Cookie */
async function getBiliCookie(force = false): Promise<string> {
  if (!force && biliCookieCache && Date.now() - biliCookieCache.at < 6 * 3600_000) {
    return biliCookieCache.value
  }
  try {
    const data = await httpJson<{ code?: number; data?: { b_3?: string; b_4?: string } }>(
      'https://api.bilibili.com/x/frontend/finger/spi',
      { timeout: BILI_TIMEOUT, retries: 0, headers: { 'User-Agent': BILI_UA } }
    )
    const parts: string[] = []
    if (data.data?.b_3) parts.push(`buvid3=${data.data.b_3}`)
    if (data.data?.b_4) parts.push(`buvid4=${data.data.b_4}`)
    const value = parts.join('; ')
    if (value) biliCookieCache = { at: Date.now(), value }
    return value || biliCookieCache?.value || ''
  } catch {
    return biliCookieCache?.value || ''
  }
}

async function biliFetchText(url: string, referer: string): Promise<string> {
  const headers: Record<string, string> = {
    'User-Agent': BILI_UA,
    Referer: referer,
    Accept: 'application/json, text/plain, */*'
  }
  const cookie = await getBiliCookie()
  if (cookie) headers.Cookie = cookie
  try {
    return await httpText(url, { timeout: BILI_TIMEOUT, retries: 0, headers })
  } catch (err) {
    if (/412|429/.test(String((err as Error)?.message ?? ''))) {
      const fresh = await getBiliCookie(true)
      if (fresh && fresh !== cookie) {
        headers.Cookie = fresh
        return await httpText(url, { timeout: BILI_TIMEOUT, retries: 0, headers })
      }
    }
    throw err
  }
}

/** 去掉 B 站接口标题里的高亮标签与 HTML 实体 */
function cleanBiliTitle(raw: string | undefined): string {
  return String(raw ?? '')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d)))
    .trim()
}

function decodeXmlText(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d)))
    .trim()
}

async function searchBiliPgc(title: string): Promise<BiliPgcSearchItem[]> {
  const hit = biliPgcSearchCache.get(title)
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.list
  const u = new URL('https://api.bilibili.com/x/web-interface/search/type')
  u.searchParams.set('search_type', 'media_ft')
  u.searchParams.set('keyword', title)
  u.searchParams.set('page', '1')
  let lastErr: unknown = null
  for (let i = 0; i < 2; i++) {
    try {
      const text = await biliFetchText(u.toString(), 'https://search.bilibili.com/')
      if (/^\s*</.test(text)) throw new Error('B站接口限流')
      const data = JSON.parse(text) as {
        code?: number
        data?: { result?: BiliPgcSearchItem[] }
      }
      if (data.code !== 0) throw new Error(`B站返回 ${data.code}`)
      const list = data.data?.result ?? []
      biliPgcSearchCache.set(title, { at: Date.now(), list })
      return list
    } catch (err) {
      lastErr = err
      if (i === 0) await new Promise((resolve) => setTimeout(resolve, 700))
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('B站搜索失败')
}

function pickBiliPgc(title: string, list: BiliPgcSearchItem[]): BiliPgcSearchItem | undefined {
  if (!list.length) return undefined
  const target = normalTitle(title)
  const targetSeason = parseSeason(title).season
  const clean = list
    .map((x) => ({ x, plain: cleanBiliTitle(x.title) }))
    .filter((v) => !!v.x.season_id)
  const exact = clean.find((v) => normalTitle(v.plain) === target)
  if (exact) return exact.x
  const partial = clean.filter((v) => titleMatches(title, v.plain))
  if (!partial.length) return undefined
  if (targetSeason !== null) {
    const same = partial.find((v) => parseSeason(v.plain).season === targetSeason)
    if (same) return same.x
  } else {
    const first = partial
      .filter((v) => {
        const sn = parseSeason(v.plain).season
        return sn === null || sn === 1
      })
      .sort(
        (a, b) =>
          Math.abs(normalTitle(a.plain).length - target.length) -
          Math.abs(normalTitle(b.plain).length - target.length)
      )[0]
    if (first) return first.x
  }
  partial.sort(
    (a, b) =>
      Math.abs(normalTitle(a.plain).length - target.length) -
      Math.abs(normalTitle(b.plain).length - target.length)
  )
  return partial[0]?.x
}

/** B 站弹幕 XML：<d p="时间,模式,字号,颜色,...">内容</d> */
function parseBiliDanmakuXml(xml: string): DanmakuItem[] {
  const out: DanmakuItem[] = []
  const re = /<d\s+p="([^"]*)"[^>]*>([\s\S]*?)<\/d>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(xml))) {
    const parts = (m[1] ?? '').split(',')
    const time = Number(parts[0] ?? 0)
    if (!Number.isFinite(time) || time < 0) continue
    const mode = Number(parts[1] ?? 1) || 1
    if (mode > 6) continue
    const text = decodeXmlText(m[2] ?? '')
    if (!text) continue
    out.push({
      time,
      text,
      color: toHex(parts[3]),
      mode,
      src: 'bilibili'
    })
  }
  out.sort((a, b) => a.time - b.time)
  return out
}

async function fetchBilibiliPgcDanmaku(
  title: string,
  epLabel: string,
  epIndex: number
): Promise<DanmakuResult | null> {
  try {
    const list = await searchBiliPgc(title)
    const best = pickBiliPgc(title, list)
    if (!best?.season_id) return null
    const seasonText = await biliFetchText(
      `https://api.bilibili.com/pgc/view/web/season?season_id=${best.season_id}`,
      'https://www.bilibili.com/'
    )
    const season = JSON.parse(seasonText) as {
      code?: number
      result?: { title?: string; episodes?: BiliPgcEpisode[] }
    }
    if (season.code !== 0) return null
    const eps = season.result?.episodes ?? []
    if (!eps.length) return null
    const epNo = episodeNo(epLabel, epIndex)
    const ep =
      eps.find((e) => {
        const no = /\d+/.exec(String(e.title ?? ''))
        return no ? Number(no[0]) === epNo : false
      }) ??
      eps[Math.min(epIndex, eps.length - 1)] ??
      eps[0]
    if (!ep?.cid) return null
    const xml = await biliFetchText(
      `https://api.bilibili.com/x/v1/dm/list.so?oid=${encodeURIComponent(String(ep.cid))}`,
      `https://www.bilibili.com/bangumi/play/ep${ep.ep_id ?? ''}`
    )
    const comments = parseBiliDanmakuXml(xml)
    if (!comments.length) return null
    const animeTitle = season.result?.title ?? cleanBiliTitle(best.title)
    const rawEpTitle = (ep.title ?? '').trim()
    const epTitle = rawEpTitle
      ? /^\d+$/.test(rawEpTitle)
        ? `第${rawEpTitle}集`
        : rawEpTitle
      : ''
    return {
      ok: true,
      count: comments.length,
      comments,
      episodeTitle: [epTitle, ep.long_title ?? ''].filter(Boolean).join(' · '),
      animeTitle,
      source: 'bilibili',
      sources: ['bilibili']
    }
  } catch {
    // B 站搜索被限流/条目不存在时静默走后续兜底
    return null
  }
}

/* ------------------------------------------------------------ 对外能力 */

/** 手动搜索弹幕：弹弹 play 直搜；没有结果时用 Bangumi 搜索映射补候选 */
export async function searchDandanHits(keyword: string): Promise<DanmakuHit[]> {
  const kw = keyword.trim()
  if (!kw) return []
  const out: DanmakuHit[] = []
  const seen = new Set<number>()
  try {
    const list = await searchRaw(kw)
    for (const item of list) {
      if (!item || typeof item.animeId !== 'number' || seen.has(item.animeId)) continue
      const title = titleFromRaw(item)
      if (!title) continue
      seen.add(item.animeId)
      out.push({
        animeId: item.animeId,
        animeTitle: title,
        typeDescription: item.typeDescription,
        episodeCount: item.episodeCount,
        source: 'dandan',
        provider: 'dandan'
      })
    }
  } catch {
    /* 直搜失败时走 Bangumi 映射 */
  }
  if (out.length) return out
  try {
    const mapped = await resolveViaBangumi(kw)
    for (const raw of mapped) {
      const id = Number(raw.animeId ?? 0)
      if (!id || seen.has(id)) continue
      const title = raw.animeTitle || titleFromRaw(raw)
      if (!title) continue
      seen.add(id)
      out.push({
        animeId: id,
        animeTitle: title,
        typeDescription: raw.typeDescription,
        episodeCount: raw.episodeCount ?? raw.episodes?.length,
        source: 'dandan',
        provider: 'dandan'
      })
    }
  } catch {
    /* 两个来源都失败就返回空列表，让界面提示没搜到 */
  }
  return out
}

/** 从指定弹弹 play 条目取某一集弹幕（手动选择 / 已保存手动映射复用） */
export async function fetchDandanFromAnime(
  animeId: number,
  epLabel: string,
  epIndex: number,
  fallbackTitle?: string
): Promise<DanmakuResult> {
  try {
    const raw = await getDetail(animeId)
    const title = raw.animeTitle || titleFromRaw(raw) || fallbackTitle || ''
    return await resultFromDetail(raw, title, epLabel, epIndex)
  } catch (err) {
    return { ok: false, count: 0, comments: [], error: `弹弹 play 没响应：${(err as Error).message}` }
  }
}

/** 按片名自动匹配弹弹 play 条目并取某一集弹幕 */
export async function fetchDandanByTitle(
  name: string,
  epLabel: string,
  epIndex: number
): Promise<DanmakuResult> {
  const title = name.trim()
  if (!title) return { ok: false, count: 0, comments: [], error: '没有片名，找不到弹弹 play 弹幕' }
  try {
    return await withTimeout(
      (async () => {
        let directErr = ''
        let directBest: RawSearchItem | null = null
        try {
          const rawList = await searchRaw(title)
          const best = pickDirect(title, rawList)
          if (best) {
            directBest = best.item
            const itemTitle = titleFromRaw(best.item)
            const r = await fetchDandanFromAnime(best.item.animeId, epLabel, epIndex, itemTitle)
            if (r.ok) return r
            directErr = r.error || ''
          }
        } catch (err) {
          directErr = (err as Error).message || ''
        }

        // 弹弹play 没搜到：国产纪录片/综艺经常不在弹弹play里，但 B 站有正片和完整弹幕
        if (!directBest) {
          const bili = await fetchBilibiliPgcDanmaku(title, epLabel, epIndex)
          if (bili) return bili
        }

        // 直搜失败 / 命中不了 / 集数没拿到：走 Bangumi 搜索映射（严格校验标题）
        const mapped = await resolveViaBangumi(title)
        for (const raw of mapped) {
          const id = Number(raw.animeId ?? 0)
          if (!id) continue
          const r = await resultFromDetail(raw, raw.animeTitle || titleFromRaw(raw), epLabel, epIndex)
          if (r.ok) return r
          if (!directErr) directErr = r.error || ''
        }
        return {
          ok: false,
          count: 0,
          comments: [],
          error: directErr || '弹弹 play 没找到这部，Bangumi 映射也没命中'
        }
      })(),
      TOTAL_TIMEOUT,
      '弹弹 play 请求超时'
    )
  } catch (err) {
    return { ok: false, count: 0, comments: [], error: `弹弹 play 没响应：${(err as Error).message}` }
  }
}