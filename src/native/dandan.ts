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

import type { DanmakuFetchOptions, DanmakuHit, DanmakuItem, DanmakuResult } from '@shared/types'
import { httpBytes, httpJson, httpPostJson, httpText } from './http'
import { bangumiLocalItems } from './bangumi'
import { bangumiMapStore, type BangumiMapEntry } from './stores'

const MIRROR = 'https://api.danmaku.weeblify.app/ddp/v1?path='
/**
 * 弹弹play 官方 v2 接口优先，镜像只做兜底。
 * 官方需要客户端签名（X-AppId / X-Timestamp / X-Signature），withRelated=true 时会
 * 302 到 cas2.dandanplay.net 合并关联弹幕；镜像没有这层关联，会出现官方有上千条、
 * 镜像 0 条的情况。客户端凭据从本机 .env.local 构建注入，不写进仓库。
 */
const DANDAN_OFFICIAL_BASE = 'https://api.dandanplay.net/api'
const DANDAN_CLIENT_ID = String(import.meta.env.VITE_SMX_DANDAN_APPID ?? '').trim()
const DANDAN_CLIENT_KEY = String(import.meta.env.VITE_SMX_DANDAN_KEY ?? '').trim()
const BGM_API_BASES = ['https://api.agm.lat', 'https://api.bgm.tv']
const BGM_UA = 'MovieSMX/1.3.5 (https://sunmanxu.cn)'
const SEARCH_TIMEOUT = 5000
const DETAIL_TIMEOUT = 5000
const MAP_TIMEOUT = 5000
const COMMENT_TIMEOUT = 12000
const TOTAL_TIMEOUT = 45000
const BGM_SEARCH_TIMEOUT = 6000

function ddpUrl(apiPath: string): string {
  return `${MIRROR}${encodeURIComponent(apiPath)}`
}

function ddpOfficialUrl(apiPath: string): string {
  return `${DANDAN_OFFICIAL_BASE}${apiPath}`
}

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n))
}

/** WebView / 浏览器通用的纯 JS SHA-256，输入 UTF-8，输出 Base64 */
function sha256Base64(input: string): string {
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]
  const bytes = new TextEncoder().encode(input)
  const bitLen = bytes.length * 8
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64
  const msg = new Uint8Array(paddedLen)
  msg.set(bytes)
  msg[bytes.length] = 0x80
  const view = new DataView(msg.buffer)
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000))
  view.setUint32(paddedLen - 4, bitLen >>> 0)
  const w = new Uint32Array(64)
  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19
  for (let i = 0; i < paddedLen; i += 64) {
    for (let j = 0; j < 16; j++) w[j] = view.getUint32(i + j * 4)
    for (let j = 16; j < 64; j++) {
      const s0 = rotr(w[j - 15]!, 7) ^ rotr(w[j - 15]!, 18) ^ (w[j - 15]! >>> 3)
      const s1 = rotr(w[j - 2]!, 17) ^ rotr(w[j - 2]!, 19) ^ (w[j - 2]! >>> 10)
      w[j] = (w[j - 16]! + s0 + w[j - 7]! + s1) >>> 0
    }
    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7
    for (let j = 0; j < 64; j++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + K[j]! + w[j]!) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0
      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }
    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }
  const out = new Uint8Array(32)
  const hv = [h0, h1, h2, h3, h4, h5, h6, h7]
  for (let i = 0; i < 8; i++) {
    out[i * 4] = (hv[i]! >>> 24) & 0xff
    out[i * 4 + 1] = (hv[i]! >>> 16) & 0xff
    out[i * 4 + 2] = (hv[i]! >>> 8) & 0xff
    out[i * 4 + 3] = hv[i]! & 0xff
  }
  let bin = ''
  for (let i = 0; i < out.length; i++) bin += String.fromCharCode(out[i]!)
  return btoa(bin)
}

function danDanSignedHeaders(apiPath: string): Record<string, string> {
  const timestamp = Math.floor(Date.now() / 1000)
  const pathname = `/api${apiPath.split('?')[0]}`
  const signature = sha256Base64(`${DANDAN_CLIENT_ID}${timestamp}${pathname}${DANDAN_CLIENT_KEY}`)
  return {
    Accept: 'application/json',
    'User-Agent': BGM_UA,
    'X-Auth': '1',
    'X-AppId': DANDAN_CLIENT_ID,
    'X-Timestamp': String(timestamp),
    'X-Signature': signature
  }
}

function checkDdpPayload<T>(data: T): T {
  if (data && typeof data === 'object' && (data as { success?: unknown }).success === false) {
    const msg = String((data as { errorMessage?: unknown }).errorMessage ?? '弹弹 play 返回失败')
    throw new Error(msg)
  }
  return data
}

async function ddpRequest<T>(
  url: string,
  headers: Record<string, string>,
  timeout: number
): Promise<T> {
  const data = await httpJson<T>(url, { timeout, retries: 0, headers })
  return checkDdpPayload(data)
}

async function ddpOfficialGet<T>(apiPath: string, timeout = 12000): Promise<T> {
  if (!DANDAN_CLIENT_ID || !DANDAN_CLIENT_KEY) throw new Error('未配置弹弹play客户端签名')
  return ddpRequest<T>(ddpOfficialUrl(apiPath), danDanSignedHeaders(apiPath), timeout)
}

async function ddpMirrorGet<T>(apiPath: string, timeout = 15000): Promise<T> {
  return ddpRequest<T>(
    ddpUrl(apiPath),
    { Accept: 'application/json', 'User-Agent': BGM_UA },
    timeout
  )
}

async function ddpGet<T>(apiPath: string, timeout: number): Promise<T> {
  try {
    return await ddpOfficialGet<T>(apiPath, Math.min(timeout, 12000))
  } catch {
    return await ddpMirrorGet<T>(apiPath, Math.max(timeout, 5000))
  }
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

interface BgmSearchItem {
  id: number
  name?: string
  name_cn?: string
  type?: number
  air_date?: string
  date?: string
}

const bgmSearchCache = new Map<string, BgmSearchItem[]>()

/** Bangumi 搜索：POST v0/search/subjects，只搜动画；镜像优先，官方兜底 */
async function searchBangumiSubjects(keyword: string): Promise<BgmSearchItem[]> {
  const key = keyword.trim()
  if (!key) return []
  const hit = bgmSearchCache.get(key)
  if (hit) return hit
  let lastErr: unknown = null
  for (const base of BGM_API_BASES) {
    try {
      const data = await httpPostJson<{ data?: BgmSearchItem[] }>(
        `${base}/v0/search/subjects?limit=10&offset=0`,
        {
          keyword: key,
          sort: 'heat',
          filter: { type: [2], nsfw: false }
        },
        {
          timeout: BGM_SEARCH_TIMEOUT,
          retries: 0,
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'User-Agent': BGM_UA
          }
        }
      )
      const list = Array.isArray(data?.data) ? data.data : []
      if (bgmSearchCache.size > 80) bgmSearchCache.clear()
      bgmSearchCache.set(key, list)
      return list
    } catch (err) {
      lastErr = err
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Bangumi 搜索失败')
}

async function bgmSearch(keyword: string): Promise<BgmSearchItem[]> {
  try {
    const list = await searchBangumiSubjects(keyword)
    if (list.length) return list
  } catch {
    /* 继续用去掉季数的关键词再试一次 */
  }
  const parsed = parseSeason(keyword)
  const stem = parsed.stem.trim()
  if (parsed.season !== null && stem && stem !== keyword) {
    try {
      return await searchBangumiSubjects(stem)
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
        // 主标题自带季数时必须与搜索词一致；没写季数时不能把第二季以后当第一季
        const primary = raw.animeTitle || titleFromRaw(raw)
        const pSeason = parseSeason(seasonClean(primary)).season
        if (parsedQ.season !== null) {
          if ((pSeason ?? 1) !== parsedQ.season) return null
        } else if (pSeason !== null && pSeason !== 1) {
          return null
        }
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

/* ------------------------------------------- 动漫优先：Bangumi ID 与季别映射 */

const BANGUMI_MAP_VERSION = 3
const bangumiMaps = new Map<string, BangumiMapEntry>()
let bangumiMapsLoaded = false

function bangumiMapKey(name: string, year?: string): string {
  return `${normalTitle(name)}|${String(year ?? '').trim().slice(0, 4)}`
}

function loadBangumiMaps(): void {
  if (bangumiMapsLoaded) return
  bangumiMapsLoaded = true
  try {
    const raw = bangumiMapStore.get()
    for (const e of raw?.items ?? []) {
      if (e && e.bangumiId && e.v === BANGUMI_MAP_VERSION) {
        bangumiMaps.set(bangumiMapKey(e.name, e.year), e)
      }
    }
  } catch {
    /* 首次运行或文件损坏时按空表处理，下次匹配会重建 */
  }
}

function saveBangumiMaps(): void {
  try {
    bangumiMapStore.set({ items: [...bangumiMaps.values()] })
    void bangumiMapStore.flush()
  } catch {
    /* 映射缓存写不进去不影响本次播放，只是下次需要重新查 */
  }
}

function findBangumiMap(name: string, year?: string): BangumiMapEntry | undefined {
  loadBangumiMaps()
  const target = normalTitle(name)
  const y = String(year ?? '').trim().slice(0, 4)
  let loose: BangumiMapEntry | undefined
  for (const e of bangumiMaps.values()) {
    const names = [e.name, e.bangumiTitle ?? ''].map(normalTitle).filter(Boolean)
    if (!names.includes(target)) continue
    const ey = String(e.year ?? '').trim().slice(0, 4)
    if (y && ey && y !== ey) {
      loose ??= e
      continue
    }
    return e
  }
  return loose
}

/** 只有分类/标签明确是动漫才走 Bangumi 优先，不能仅凭“有 ID”或地区判断 */
export function looksLikeAnimeMedia(typeName?: string, classes?: string): boolean {
  const text = `${typeName ?? ''} ${classes ?? ''}`
  return /(动漫|动画|番剧|国漫|日漫|ova|oad)/i.test(text)
}

function seasonNo(s: string): number | null {
  const t = s.replace(/\s+/g, '')
  const cn: Record<string, number> = {
    一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
    壹: 1, 贰: 2, 叁: 3, 肆: 4, 伍: 5, 陆: 6, 柒: 7, 捌: 8, 玖: 9, 拾: 10
  }
  const zh = t.match(/第([一二三四五六七八九十壹贰叁肆伍陆柒捌玖拾\d]+)[季部期]/)
  if (zh) {
    const raw = zh[1]!
    if (/^\d+$/.test(raw)) return Number(raw)
    if (raw.length === 1) return cn[raw] ?? null
    if (raw.length === 2 && raw[0] === '十') return 10 + (cn[raw[1]!] ?? 0)
    return 10 + (cn[raw[0]!] ?? 0)
  }
  const en = t.match(/season(\d+)|(\d+)(?:st|nd|rd|th)/i)
  if (en) return Number(en[1] ?? en[2])
  if (/[Ⅱ]|ii$/i.test(t)) return 2
  if (/[Ⅲ]|iii$/i.test(t)) return 3
  return null
}

/** 去掉季/部/期标记，用于判断是不是同一部作品 */
function stripSeasonMarkers(s: string): string {
  return s
    .replace(/第[一二三四五六七八九十壹贰叁肆伍陆柒捌玖拾\d]+[季部期]/g, '')
    .replace(/season\s*\d+/gi, '')
    .replace(/\d+(?:st|nd|rd|th)/gi, '')
    .replace(/[ⅡⅢ]/g, '')
}

/** 按标题判断是不是同一部：去掉季数/修饰后基础片名必须一致，不能只是包含关系 */
function bangumiTitleMatches(target: string, candidate: string): boolean {
  const a = normalTitle(target)
  const b = normalTitle(candidate)
  if (!a || !b) return false
  const sa = seasonNo(target)
  const sb = seasonNo(candidate)
  if (sa !== null && sb !== null && sa !== sb) return false
  // 第二季以后不能拿没写季数的条目（通常就是第一季）当成同一季
  if (sa !== null && sb === null && sa !== 1) return false
  if (sb !== null && sa === null && sb !== 1) return false
  if (a === b) return true
  const ba = normalTitle(stripSeasonMarkers(target))
  const bb = normalTitle(stripSeasonMarkers(candidate))
  return !!ba && ba === bb
}

function pickBangumiSubject(
  keyword: string,
  list: BgmSearchItem[],
  year?: string
): BgmSearchItem | undefined {
  const target = keyword.trim()
  const targetSeason = seasonNo(target)
  const targetYear = String(year ?? '').trim().slice(0, 4)
  const itemYear = (x: BgmSearchItem): string =>
    String(x.date ?? x.air_date ?? '').trim().slice(0, 4)
  let candidates = list
  let seasonYearFallback: BgmSearchItem[] = []
  if (targetSeason !== null) {
    const seasonal = list.filter((x) => seasonNo(`${x.name_cn ?? ''} ${x.name ?? ''}`) === targetSeason)
    if (seasonal.length) {
      candidates = seasonal
    } else {
      /*
       * 采集站常写成「鬼灭之刃 第二季」，Bangumi 却按「鬼灭之刃 游郭篇」收录，
       * 标题里没有季数。此时用基础片名 + 播出年份筛选；没有年份时不硬猜，
       * 避免把第一季误当成第二季。
       */
      const base = normalTitle(stripSeasonMarkers(target))
      if (base.length >= 2 && targetYear) {
        seasonYearFallback = list.filter((x) => {
          const sn = seasonNo(`${x.name_cn ?? ''} ${x.name ?? ''}`)
          if (sn !== null && sn !== targetSeason) return false
          if (itemYear(x) !== targetYear) return false
          return [x.name_cn ?? '', x.name ?? ''].some((n) => normalTitle(n).startsWith(base))
        })
        if (seasonYearFallback.length) candidates = seasonYearFallback
      }
      // 既没有季数一致的条目，也没有基础片名 + 年份匹配的条目时宁可不映射，
      // 不能继续拿第一季条目兜底导致串季
      if (!seasonal.length && !seasonYearFallback.length) return undefined
    }
  } else {
    const firstPool = list.filter((x) => {
      const sn = seasonNo(`${x.name_cn ?? ''} ${x.name ?? ''}`)
      return sn === null || sn === 1
    })
    if (!firstPool.length) return undefined
    candidates = firstPool
  }
  const targetN = normalTitle(target)
  const exactMatches = candidates.filter(
    (x) => normalTitle(x.name_cn ?? '') === targetN || normalTitle(x.name ?? '') === targetN
  )
  const exact =
    (targetYear ? exactMatches.find((x) => itemYear(x) === targetYear) : undefined) ?? exactMatches[0]
  if (exact) return exact
  const partial = candidates
    .filter((x) => bangumiTitleMatches(target, `${x.name_cn ?? ''} ${x.name ?? ''}`))
    .sort((a, b) => {
      const na = normalTitle(a.name_cn || a.name || '')
      const nb = normalTitle(b.name_cn || b.name || '')
      return Math.abs(na.length - targetN.length) - Math.abs(nb.length - targetN.length)
    })
  // Bangumi 搜索是模糊检索，搜不到同名会塞回一堆无关条目，不能拿第一条硬映射
  if (partial[0]) return partial[0]
  return seasonYearFallback[0]
}

function findLocalBangumiStrict(
  name: string,
  year?: string,
  alias?: string
): { id: number; title: string } | null {
  try {
    const items = bangumiLocalItems()
    const targetNames = [name, ...(alias ? [alias] : [])]
    const targets = targetNames.map(normalTitle).filter(Boolean)
    const candidates = items.filter((it) => {
      const names = [it.title, it.nameCn, it.name].filter(Boolean)
      return names.some(
        (n) => targets.includes(normalTitle(n)) || targetNames.some((t) => bangumiTitleMatches(t, n))
      )
    })
    if (!candidates.length) return null
    const y = String(year ?? '').trim().slice(0, 4)
    const sameYear = y
      ? candidates.filter((it) => !it.year || String(it.year).trim().slice(0, 4) === y)
      : candidates
    const hit = sameYear[0] ?? candidates[0]
    return hit ? { id: hit.id, title: hit.title } : null
  } catch {
    return null
  }
}

async function mapBangumiToDanDan(bangumiId: number): Promise<RawBangumi | null> {
  const data = await ddpGet<{ bangumi?: RawBangumi }>(
    `/v2/bangumi/bgmtv/${bangumiId}`,
    MAP_TIMEOUT
  )
  const b = data.bangumi
  if (!b || !Number(b.animeId ?? 0)) return null
  const animeId = Number(b.animeId)
  const title = b.animeTitle || titleFromRaw(b)
  return {
    ...b,
    animeId,
    animeTitle: title,
    typeDescription: b.typeDescription ?? 'TV动画',
    episodeCount: b.episodeCount ?? b.episodes?.length ?? 0
  }
}

/**
 * 动漫优先链路：Bangumi 条目 ID（本地追番 / 缓存 / Bangumi 搜索）
 * → 弹弹play /v2/bangumi/bgmtv/{id} 映射 animeId。映射结果落盘复用。
 */
async function resolveAnimeDanDan(
  title: string,
  options?: DanmakuFetchOptions
): Promise<{ raw: RawBangumi; bangumiId: number } | null> {
  const year = options?.year
  const alias = options?.alias
  const cached = findBangumiMap(title, year)
  if (cached?.dandanAnimeId) {
    return {
      raw: {
        animeId: cached.dandanAnimeId,
        animeTitle: cached.dandanAnimeTitle ?? cached.bangumiTitle ?? title,
        typeDescription: cached.dandanType ?? 'TV动画',
        episodeCount: cached.dandanEpisodeCount ?? 0
      },
      bangumiId: cached.bangumiId
    }
  }

  let bangumiId = options?.bangumiId ?? cached?.bangumiId
  let bangumiTitle = cached?.bangumiTitle ?? ''
  if (!bangumiId) {
    const local = findLocalBangumiStrict(title, year, alias)
    if (local) {
      bangumiId = local.id
      bangumiTitle = local.title
    }
  }
  if (!bangumiId) {
    try {
      const baseTitle = stripSeasonMarkers(title).trim()
      const searchKeyword = baseTitle && baseTitle !== title ? baseTitle : title
      const list = await searchBangumiSubjects(searchKeyword)
      let sub = pickBangumiSubject(title, list, year)
      if (!sub && alias && alias.trim() && alias.trim() !== searchKeyword) {
        const aliasList = await searchBangumiSubjects(alias)
        sub = pickBangumiSubject(alias, aliasList, year)
      }
      if (sub?.id) {
        bangumiId = sub.id
        bangumiTitle = sub.name_cn || sub.name || ''
      }
    } catch {
      /* Bangumi 搜索不可用时，继续退回原来的弹弹play 标题搜索 */
    }
  }
  if (!bangumiId) return null

  const key = bangumiMapKey(title, year)
  const yearShort = String(year ?? '').trim().slice(0, 4) || undefined
  try {
    const raw = await mapBangumiToDanDan(bangumiId)
    if (raw) {
      const hitTitle = raw.animeTitle || titleFromRaw(raw) || bangumiTitle || title
      const entry: BangumiMapEntry = {
        key,
        name: title,
        year: yearShort,
        bangumiId,
        bangumiTitle,
        dandanAnimeId: raw.animeId,
        dandanAnimeTitle: hitTitle,
        dandanType: raw.typeDescription ?? 'TV动画',
        dandanEpisodeCount: raw.episodeCount ?? raw.episodes?.length ?? 0,
        v: BANGUMI_MAP_VERSION,
        at: Date.now()
      }
      bangumiMaps.set(key, entry)
      saveBangumiMaps()
      return { raw: { ...raw, animeTitle: hitTitle }, bangumiId }
    }
  } catch {
    /* 映射接口偶尔网络抖动：保留 Bangumi ID，退回标题搜索，下次再补映射 */
  }
  if (!bangumiMaps.has(key)) {
    bangumiMaps.set(key, {
      key,
      name: title,
      year: yearShort,
      bangumiId,
      bangumiTitle,
      v: BANGUMI_MAP_VERSION,
      at: Date.now()
    })
    saveBangumiMaps()
  }
  return null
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
  const apiPath = `/v2/comment/${episodeId}?from=0&withRelated=true&chConvert=1`
  const toList = (raw: RawComment[] | undefined): DanmakuItem[] =>
    (Array.isArray(raw) ? raw : [])
      .map(toItem)
      .filter((c): c is DanmakuItem => Boolean(c))
      .sort((a, b) => a.time - b.time)

  // 官方接口优先：签名跳转会合并关联弹幕（如巴哈 Gamer），数据也按正片时间轴；
  // 官方失败或这一集没有数据时再用镜像兜底。
  try {
    const data = await ddpOfficialGet<{ comments?: RawComment[] }>(apiPath, COMMENT_TIMEOUT)
    const list = toList(data.comments)
    if (list.length) return list
  } catch {
    /* 官方不通或没数据时走镜像 */
  }
  const data = await ddpMirrorGet<{ comments?: RawComment[] }>(apiPath, 15000)
  return toList(data.comments)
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
      // 风控命中后强制换一份新的游客指纹 Cookie，稍等再试一次（即使指纹相同也退避重试）
      const fresh = await getBiliCookie(true)
      if (fresh) headers.Cookie = fresh
      await new Promise((resolve) => setTimeout(resolve, 650))
      return await httpText(url, { timeout: BILI_TIMEOUT, retries: 0, headers })
    }
    throw err
  }
}

/** 解压 B 站弹幕 XML：OkHttp 拿到的是 deflate 压缩字节，部分环境也可能已经自动解压 */
async function decodeBiliXml(bytes: Uint8Array): Promise<string> {
  const utf8 = new TextDecoder('utf-8').decode(bytes)
  if (/^\s*</.test(utf8)) return utf8
  if (typeof DecompressionStream !== 'undefined') {
    for (const fmt of ['deflate-raw', 'deflate', 'gzip'] as const) {
      try {
        const stream = new Blob([bytes.buffer as ArrayBuffer]).stream().pipeThrough(new DecompressionStream(fmt))
        const text = await new Response(stream).text()
        if (/^\s*</.test(text)) return text
      } catch {
        /* 换下一种压缩格式 */
      }
    }
  }
  throw new Error('B站弹幕返回不是可读 XML')
}

async function biliFetchXml(url: string, referer: string): Promise<string> {
  const headers: Record<string, string> = {
    'User-Agent': BILI_UA,
    Referer: referer,
    Accept: 'application/xml, text/xml, */*'
  }
  const cookie = await getBiliCookie()
  if (cookie) headers.Cookie = cookie
  const load = async (): Promise<string> =>
    decodeBiliXml(await httpBytes(url, { timeout: BILI_TIMEOUT, retries: 0, headers }))
  try {
    return await load()
  } catch (err) {
    if (/412|429/.test(String((err as Error)?.message ?? ''))) {
      const fresh = await getBiliCookie(true)
      if (fresh) headers.Cookie = fresh
      await new Promise((resolve) => setTimeout(resolve, 650))
      return await load()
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
    const xml = await biliFetchXml(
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
    return {
      ok: false,
      count: 0,
      comments: [],
      error: `弹弹 play 没响应：${(err as Error).message}`,
      retryable: true
    }
  }
}

/** 按片名自动匹配弹弹 play 条目并取某一集弹幕 */
export async function fetchDandanByTitle(
  name: string,
  epLabel: string,
  epIndex: number,
  options?: DanmakuFetchOptions
): Promise<DanmakuResult> {
  const title = name.trim()
  if (!title) return { ok: false, count: 0, comments: [], error: '没有片名，找不到弹弹 play 弹幕' }
  try {
    return await withTimeout(
      (async () => {
        const anime = looksLikeAnimeMedia(options?.typeName, options?.classes)
        let mapped: { raw: RawBangumi; bangumiId: number } | null = null
        if (anime) {
          mapped = await resolveAnimeDanDan(title, options)
        }
        if (mapped) {
          const animeId = Number(mapped.raw.animeId ?? 0)
          if (animeId > 0) {
            let raw = mapped.raw
            let r: DanmakuResult
            if (raw.episodes?.length) {
              const rawTitle = raw.animeTitle || titleFromRaw(raw) || title
              r = await resultFromDetail(raw, rawTitle, epLabel, epIndex)
            } else {
              try {
                raw = await getDetail(animeId)
                const rawTitle = raw.animeTitle || titleFromRaw(raw) || title
                r = await resultFromDetail(raw, rawTitle, epLabel, epIndex)
              } catch (err) {
                r = {
                  ok: false,
                  count: 0,
                  comments: [],
                  error: `弹弹 play 没响应：${(err as Error).message}`,
                  retryable: true
                }
              }
            }
            return { ...r, bangumiId: mapped.bangumiId }
          }
        }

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
        const mappedOld = await resolveViaBangumi(title)
        for (const raw of mappedOld) {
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
          error: directErr || '弹弹play里没有这部'
        }
      })(),
      TOTAL_TIMEOUT,
      '弹弹 play 请求超时'
    )
  } catch (err) {
    return {
      ok: false,
      count: 0,
      comments: [],
      error: `弹弹 play 没响应：${(err as Error).message}`,
      retryable: true
    }
  }
}