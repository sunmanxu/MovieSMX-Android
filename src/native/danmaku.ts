/**
 * 弹幕：App 内置了 danmu-api（Node 24 运行时由 Capacitor 插件在后台线程拉起）。
 *
 * 两个默认地址，按顺序试：
 * 1) 本机内置服务 http://127.0.0.1:9421 —— 出门、离开家里 Wi-Fi 也能用
 * 2) 家里 PC 的局域网 9322（PC 上已把 9322 转到 9321 并放行防火墙）—— 内置起不来时兜底
 * 用户手填过地址就只用手填的那个。
 *
 * 默认模式同时融合「本地多平台聚合」和「弹弹 play 直连」：
 * - 本地聚合 >= 1500 条：直接使用本地结果，不等弹弹 play
 * - 本地聚合 < 1500 条：最多再等弹弹 play 1.8 秒，及时返回就合并去重，超时先用本地
 * - 本地聚合失败/为空：总兜底等待 4 秒，弹弹 play 没及时给出结果就尽快报没找到
 * - 弹弹 play 先返回时最多再等本地聚合 1.8 秒，超时直接先用弹弹 play
 * 打开「仅使用弹弹 play」后完全不请求本地聚合。
 */

import type { DanmakuFetchOptions, DanmakuHit, DanmakuItem, DanmakuResult } from '@shared/types'
import {
  fetchDandanByTitle,
  fetchDandanFromAnime,
  looksLikeAnimeMedia,
  searchDandanHits,
  titleMatches
} from './dandan'

const LOCAL_BASE = 'http://127.0.0.1:9421/87654321'
const LAN_BASE = 'http://192.168.31.144:9322'
const BASE_KEY = 'smx.danmaku.base'
const BASES_KEY = 'smx.danmaku.bases'
const PICK_KEY = 'smx.danmaku.pick'
const TIMEOUT = 25000

/** 最多同时问几个候选条目 */
const MAX_SRC = 8
/** 补源时的单源超时：别让一个慢站拖住整集；热门长篇首次拉评论可能超过 8 秒 */
const SRC_TIMEOUT = 12000

/** 默认融合模式下，本地聚合弹幕数达到这个阈值就直接用本地，不再等弹弹 play */
const FUSE_THRESHOLD = 1500
/** 本地已有可用弹幕但不够厚时，最多等弹弹 play 这么久来合并 */
const WAIT_DANDAN_AFTER_LOCAL = 1800
/** 弹弹 play 先返回时，最多再等本地聚合这么久 */
const WAIT_LOCAL_AFTER_DANDAN = 1800
/** 一边明确失败/为空时，另一边兜底最多等到这个总时限，避免没结果还空等 */
const FAIL_WAIT = 4000
/** 动漫优先：首次冷启动最多等官方链路（搜索 + 映射 + 拉评论）这么久 */
const ANIME_DD_WAIT_MS = 9000
/** 缓存约 20 分钟 */
const CACHE_TTL = 20 * 60_000

let onlyDandan = false

/** 设置里切换「仅使用弹弹 play」时同步到运行时 */
export function setDanmakuOnlyDandan(v: boolean): void {
  onlyDandan = Boolean(v)
}

export function danmakuOnlyDandan(): boolean {
  return onlyDandan
}

function readBases(): string[] {
  try {
    const raw = localStorage.getItem(BASES_KEY)
    if (raw) {
      const arr = JSON.parse(raw) as unknown
      if (Array.isArray(arr)) {
        return arr
          .map((x) => String(x ?? '').trim().replace(/\/+$/, ''))
          .filter(Boolean)
          .slice(0, 8)
      }
    }
    const v = localStorage.getItem(BASE_KEY)?.trim()
    if (v) return [v.replace(/\/+$/, '')]
  } catch {
    /* localStorage 不可用就走自动 */
  }
  return []
}

/** 用户没手填时为空数组，表示「自动挑一个能用的」；自定义地址按优先级依次尝试 */
let bases = readBases()
/** 上一次成功的地址，下次优先用它，省掉一次失败重试 */
let lastGood = ''

function candidates(): string[] {
  if (bases.length) {
    // 保持用户设置的优先级；上次成功的地址只在它本来就在列表里时提前（不越级）
    const ordered = bases.slice()
    if (lastGood && ordered.includes(lastGood)) {
      return [lastGood, ...ordered.filter((b) => b !== lastGood)]
    }
    return ordered
  }
  const list: string[] = []
  if (lastGood) list.push(lastGood)
  for (const b of [LOCAL_BASE, LAN_BASE]) if (!list.includes(b)) list.push(b)
  return list
}

export function danmakuBase(): string {
  return bases[0] || lastGood || LOCAL_BASE
}

export function danmakuBases(): string[] {
  return bases.slice()
}

/** 设置里改地址：留空就是回到「内置优先、PC 兜底」的自动模式 */
export function setDanmakuBase(v: string): void {
  const clean = v.trim().replace(/\/+$/, '')
  setDanmakuBases(clean ? [clean] : [])
}

/** 多地址弹幕源（最多 8 个，按传入顺序为优先级） */
export function setDanmakuBases(list: string[]): void {
  const clean = (Array.isArray(list) ? list : [])
    .map((x) => String(x ?? '').trim().replace(/\/+$/, ''))
    .filter(Boolean)
    .filter((x, i, a) => a.indexOf(x) === i)
    .slice(0, 8)
  bases = clean
  lastGood = ''
  try {
    if (clean.length) localStorage.setItem(BASES_KEY, JSON.stringify(clean))
    else localStorage.removeItem(BASES_KEY)
    localStorage.removeItem(BASE_KEY)
  } catch {
    /* 存不进去就这次生效 */
  }
}

/** 给设置页测速：单地址探活，返回延迟和首个 anime 数量 */
export async function probeDanmakuBase(v: string): Promise<{ ok: boolean; ms: number; error?: string }> {
  const b = v.trim().replace(/\/+$/, '')
  if (!b) return { ok: false, ms: 0, error: '地址为空' }
  const t0 = Date.now()
  try {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), 8000)
    try {
      const res = await fetch(`${b}/api/search?keyword=${encodeURIComponent('测试')}&page=1&size=1`, {
        signal: ctl.signal,
        headers: { Accept: 'application/json' }
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      await res.json()
      return { ok: true, ms: Date.now() - t0 }
    } finally {
      clearTimeout(timer)
    }
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, error: (e as Error)?.message || '连不上' }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

/** 单次请求；网络不通会抛，HTTP 错误也会抛 */
async function fetchOnce<T>(url: string, timeout: number): Promise<T> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeout)
  try {
    const res = await fetch(url, { signal: ctl.signal, headers: { Accept: 'application/json' } })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return (await res.json()) as T
  } finally {
    clearTimeout(timer)
  }
}

async function getJson<T>(path: string, timeout = TIMEOUT): Promise<T> {
  const list = candidates()
  let lastErr: unknown
  for (const b of list) {
    // 刚进 App 时内置的 Node 可能还在启动，给本机地址多试两次
    const tries = /^http:\/\/(127\.0\.0\.1|localhost)/.test(b) ? 3 : 1
    for (let t = 0; t < tries; t++) {
      try {
        const data = await fetchOnce<T>(`${b}${path}`, timeout)
        lastGood = b
        return data
      } catch (e) {
        lastErr = e
        // 超时说明服务在、只是这集慢；换地址也没用，直接抛
        if ((e as Error)?.name === 'AbortError') throw e
        if (t + 1 < tries) await sleep(1200)
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('连不上弹幕服务')
}

/** 「迷宫饭(2023)【日番】from bilibili」→「迷宫饭」 */
function normalTitle(raw: string): string {
  return raw
    .replace(/from\s+\S+$/i, '')
    .replace(/[（(][^)）]*[)）]/g, '')
    .replace(/【[^】]*】/g, '')
    .replace(/[\s·:：\-—_,，.。!！?？'"“”‘’]/g, '')
    .toLowerCase()
    .trim()
}

/** 「…from bilibili」/ source 字段 → 站点代号（danmu-api 会把多站写在一起：bilibili&iqiyi） */
function sourcesOf(animeTitle?: string, raw?: string): string[] {
  const hit = raw || /from\s+([A-Za-z0-9&+]+)\s*$/i.exec(String(animeTitle ?? ''))?.[1]
  if (!hit) return []
  return hit
    .split(/[&+]/)
    .map((s) => s.toLowerCase())
    .filter(Boolean)
}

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

/** 「哥谭 第一季」→ 1 / 「哥谭」→ null */
function seasonOf(title: string): number | null {
  const m = /第([一二三四五六七八九十\d]+)季/.exec(title)
  if (!m) return null
  const n = cnToNum(m[1] as string)
  return Number.isFinite(n) ? n : null
}

/** 去掉季度，只留剧名主干 */
function stemOf(title: string): string {
  return normalTitle(title).replace(/第[一二三四五六七八九十\d]+季/g, '')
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

/**
 * 这个候选是不是「同一部片的同一季」。
 * 跨站补弹幕最怕把第二季、衍生剧的弹幕混进来：季号不同直接否，季号相同再比剧名主干（容一个字的译名差）。
 */
function sameShow(name: string, base: string): boolean {
  const s1 = seasonOf(name)
  const s2 = seasonOf(base)
  if (s1 !== null && s2 !== null && s1 !== s2) return false
  return lev(stemOf(name), stemOf(base)) <= 1
}

interface AnimeHit {
  animeId: number
  animeTitle: string
  typeDescription?: string
  episodeCount?: number
  source?: string
}

interface EpisodeHit {
  episodeId: number
  episodeTitle?: string
  episodeNumber?: string
}

interface CommentRaw {
  p?: string
  m?: string
  t?: number
}

function toHex(color: string | undefined): string {
  const n = Number(color ?? 16777215)
  if (!Number.isFinite(n) || n === 16777215) return ''
  return `#${n.toString(16).padStart(6, '0')}`
}

/** 把 p 字段（time,mode,color,[source]）拆开 */
function toItem(raw: CommentRaw): DanmakuItem | null {
  const text = (raw.m ?? '').trim()
  if (!text) return null
  const parts = (raw.p ?? '').split(',')
  const time = Number(raw.t ?? parts[0] ?? 0)
  if (!Number.isFinite(time) || time < 0) return null
  const mode = Number(parts[1] ?? 1) || 1
  return { time, text, color: toHex(parts[2]), mode }
}

/** 「第3集 / HD中字 / 正片」里抠集数，抠不到就按索引 */
function episodeNo(epLabel: string, epIndex: number): number {
  return Number(/(\d+)/.exec(epLabel)?.[1] ?? epIndex + 1) || epIndex + 1
}

async function loadComments(episodeId: number, timeout = TIMEOUT): Promise<DanmakuItem[]> {
  const data = await getJson<{ comments?: CommentRaw[] }>(
    `/api/v2/comment/${episodeId}?withRelated=true&chConvert=1`,
    timeout
  )
  return (data.comments ?? [])
    .map(toItem)
    .filter((c): c is DanmakuItem => Boolean(c))
    .sort((a, b) => a.time - b.time)
}

/** 一条候选：哪个条目的哪一集，来自哪些站（danmu-api 常把两个站合成一个条目） */
interface Cand {
  ep: EpisodeHit
  animeTitle: string
  srcs: string[]
}

/**
 * 多源合并：同一个时间点、同一句话只留一条。
 * 不同站之间常有大量互相搬运的弹幕，不去重会叠成一片。
 * 重复项保留来源标识；两边来源不同就都记在 src 里（如 bilibili+dandan）。
 */
function mergeComments(lists: DanmakuItem[][]): DanmakuItem[] {
  const byKey = new Map<string, DanmakuItem>()
  for (const list of lists) {
    for (const c of list) {
      const key = `${Math.round(c.time * 2)}|${c.text}`
      const prev = byKey.get(key)
      if (prev) {
        if (c.src) {
          const parts = new Set((prev.src || '').split('+').filter(Boolean))
          parts.add(c.src)
          prev.src = [...parts].join('+')
        }
        continue
      }
      byKey.set(key, { ...c })
    }
  }
  return [...byKey.values()].sort((a, b) => a.time - b.time)
}

/** 单个候选去取弹幕，失败当空，别让一个站挂掉拖垮整集 */
async function loadSafe(c: Cand, timeout = SRC_TIMEOUT): Promise<{ c: Cand; list: DanmakuItem[] }> {
  try {
    const raw = await loadComments(c.ep.episodeId, timeout)
    const src = c.srcs[0] || 'local'
    const list = raw.map((item) => ({ ...item, src: item.src || src }))
    return { c, list }
  } catch {
    return { c, list: [] }
  }
}

/* ------------------------------------------------------------ 缓存 / 手动指定 */

const cache = new Map<string, { at: number; result: DanmakuResult }>()

interface Pick {
  animeId: number
  animeTitle: string
  at: number
  provider?: 'local' | 'dandan'
}

const pickCache = new Map<string, Pick>()
let pickLoaded = false

function scopeName(): 'all' | 'dandan' {
  return onlyDandan ? 'dandan' : 'all'
}

function pickKey(name: string, scope: 'all' | 'dandan' = scopeName()): string {
  return `${scope}:${normalTitle(name)}`
}

function cacheKey(
  name: string,
  epNo: number,
  scope: 'all' | 'dandan' = scopeName(),
  year = '',
  animePreferred = false
): string {
  const yearKey = String(year ?? '').trim().slice(0, 4)
  return `${normalTitle(name)}|${yearKey}|${epNo}|${scope}${animePreferred ? '|anime' : ''}`
}

function clearTitleCache(name: string): void {
  const prefix = `${normalTitle(name)}|`
  for (const k of [...cache.keys()]) {
    if (k.startsWith(prefix)) cache.delete(k)
  }
}

function loadPicks(): void {
  if (pickLoaded) return
  pickLoaded = true
  try {
    const raw = localStorage.getItem(PICK_KEY)
    if (!raw) return
    const obj = JSON.parse(raw) as Record<string, Pick>
    for (const [k, v] of Object.entries(obj ?? {})) {
      if (!v || typeof v.animeId !== 'number') continue
      // 兼容旧版本：没有前缀的手动映射原本就是本地聚合的 ID
      const key = k.startsWith('all:') || k.startsWith('dandan:') ? k : `all:${k}`
      pickCache.set(key, {
        animeId: v.animeId,
        animeTitle: String(v.animeTitle ?? ''),
        at: Number(v.at ?? 0),
        provider: v.provider === 'dandan' ? 'dandan' : 'local'
      })
    }
  } catch {
    /* 还没挑过就没有这条记录 */
  }
}

function savePicks(): void {
  try {
    const obj: Record<string, Pick> = {}
    for (const [k, v] of pickCache) obj[k] = v
    localStorage.setItem(PICK_KEY, JSON.stringify(obj))
  } catch {
    /* 写不进去不影响这次播放 */
  }
}

function savePick(
  key: string,
  animeId: number,
  animeTitle: string,
  provider?: 'local' | 'dandan'
): void {
  pickCache.set(key, { animeId, animeTitle, at: Date.now(), ...(provider ? { provider } : {}) })
  savePicks()
  const titleKey = key.includes(':') ? key.slice(key.indexOf(':') + 1) : key
  clearTitleCache(titleKey)
}

/** 云同步 / 备份用：导出全部手动匹配的弹幕条目 */
export function exportDanmakuPicks(): Record<
  string,
  { animeId: number; animeTitle: string; at: number; provider?: 'local' | 'dandan' }
> {
  loadPicks()
  const out: Record<string, { animeId: number; animeTitle: string; at: number; provider?: 'local' | 'dandan' }> = {}
  for (const [k, v] of pickCache) {
    out[k] = {
      animeId: v.animeId,
      animeTitle: v.animeTitle,
      at: v.at ?? 0,
      ...(v.provider ? { provider: v.provider } : {})
    }
  }
  return out
}

/** 云同步 / 恢复：按 at 新者优先合并，返回新增/更新条数 */
export function mergeDanmakuPicks(
  incoming: Record<string, { animeId?: number; animeTitle?: string; at?: number; provider?: 'local' | 'dandan' }>
): number {
  loadPicks()
  let changed = 0
  for (const [rawKey, v] of Object.entries(incoming ?? {})) {
    if (!v || typeof v.animeId !== 'number') continue
    const oldScopeKey = rawKey.startsWith('all:') || rawKey.startsWith('dandan:')
    const key = oldScopeKey ? rawKey : `all:${rawKey}`
    const provider: 'local' | 'dandan' = v.provider === 'dandan' ? 'dandan' : 'local'
    const old = pickCache.get(key)
    if (!old || (v.at ?? 0) > (old.at ?? 0)) {
      pickCache.set(key, {
        animeId: v.animeId,
        animeTitle: String(v.animeTitle ?? ''),
        at: Number(v.at ?? 0),
        provider
      })
      changed++
    }
  }
  if (changed) savePicks()
  return changed
}

/** 撤销手动指定：当前模式这部片回到自动匹配 */
export function forgetPick(name: string): boolean {
  loadPicks()
  const key = pickKey(name)
  const had = pickCache.delete(key)
  if (had) savePicks()
  // 无论有没有手动映射，都清掉这部片当前前缀下的缓存，避免旧结果残留
  clearTitleCache(name)
  return had
}

/* ------------------------------------------------------------ 本地多平台聚合 */

async function searchLocal(keyword: string): Promise<DanmakuHit[]> {
  const kw = keyword.trim()
  if (!kw) return []
  const r = await getJson<{ animes?: AnimeHit[] }>(
    `/api/v2/search/anime?keyword=${encodeURIComponent(kw)}`
  )
  return (r.animes ?? []).map((a) => ({
    animeId: a.animeId,
    animeTitle: a.animeTitle,
    typeDescription: a.typeDescription,
    episodeCount: a.episodeCount,
    source: sourcesOf(a.animeTitle, a.source)[0],
    provider: 'local' as const
  }))
}

/** 从本地聚合的指定条目取某一集弹幕（不写缓存/手动映射） */
async function localFromAnime(
  animeId: number,
  epLabel: string,
  epIndex: number,
  pickedTitle?: string
): Promise<DanmakuResult> {
  const epNo = episodeNo(epLabel, epIndex)
  try {
    const detail = await getJson<{ bangumi?: { animeTitle?: string; episodes?: EpisodeHit[] } }>(
      `/api/v2/bangumi/${animeId}`
    )
    const eps = detail.bangumi?.episodes ?? []
    if (!eps.length) return { ok: false, count: 0, comments: [], error: '这个条目下面没有剧集' }

    const ep =
      eps.find((e) => Number(e.episodeNumber) === epNo) ??
      eps[Math.min(epIndex, eps.length - 1)] ??
      (eps[0] as EpisodeHit)

    const raw = await loadComments(ep.episodeId)
    const animeTitle = detail.bangumi?.animeTitle ?? pickedTitle
    const srcs = sourcesOf(animeTitle)
    const itemSrc = srcs[0] || 'local'
    const list = raw.map((c) => ({ ...c, src: c.src || itemSrc }))
    if (!list.length) {
      return { ok: false, count: 0, comments: [], error: `这个条目的第 ${epNo} 集还没有弹幕` }
    }
    const sources = srcs.length ? srcs : ['local']
    return {
      ok: true,
      count: list.length,
      comments: list,
      episodeTitle: ep.episodeTitle,
      animeTitle,
      source: sources[0],
      sources,
      ...(pickedTitle ? { picked: pickedTitle } : {})
    }
  } catch (err) {
    return { ok: false, count: 0, comments: [], error: `弹幕服务没响应：${(err as Error).message}` }
  }
}

function typeTagOf(title?: string): string {
  const m = /【([^】]+)】/.exec(String(title ?? ''))
  return m ? m[1]!.trim() : ''
}

/** 动画/动漫/动画标签视为同类；类型信息缺失时不误杀 */
function sameTypeFamily(candidateTitle: string, candidateType: string, wantType: string): boolean {
  if (!wantType) return true
  const rawType = typeTagOf(candidateTitle) || candidateType
  if (!rawType) return true
  if (rawType.includes(wantType) || rawType.includes(`【${wantType}】`)) return true
  const animeLike = (s: string): boolean => /动画|动漫/.test(s)
  return animeLike(rawType) && animeLike(wantType)
}

/** 弹幕时间轴总长：最后一条的时间，用来判断两个源的版本长短是否一致 */
function spanOf(list: DanmakuItem[]): number {
  let max = 0
  for (const c of list) if (c.time > max) max = c.time
  return max
}

/** 本地多平台聚合自动匹配（保留原有按片名搜索、同季筛选、多站补源逻辑） */
async function localAuto(name: string, epLabel: string, epIndex: number): Promise<DanmakuResult> {
  const title = name.trim()
  if (!title) return { ok: false, count: 0, comments: [], error: '没有片名，找不到弹幕' }
  const epNo = episodeNo(epLabel, epIndex)

  loadPicks()
  const picked = pickCache.get(pickKey(title, 'all'))
  if (picked && picked.provider !== 'dandan') {
    const fromPick = await localFromAnime(picked.animeId, epLabel, epIndex, picked.animeTitle)
    if (fromPick.ok) return { ...fromPick, picked: picked.animeTitle }
    /* 挑过的条目这集没弹幕，退回自动匹配再试一次 */
  }

  try {
    const search = await getJson<{ animes?: AnimeHit[] }>(
      `/api/v2/search/anime?keyword=${encodeURIComponent(title)}`
    )
    const target = normalTitle(title)
    const list = search.animes ?? []
    // 弹幕聚合接口是模糊搜索，搜不到同名会塞回一堆无关条目，不能拿第一条硬映射
    const matched = list.filter((a) => a?.animeTitle && titleMatches(title, a.animeTitle))
    const best =
      matched.find((a) => normalTitle(a.animeTitle) === target) ?? matched[0]
    if (!best) return { ok: false, count: 0, comments: [], error: '弹幕库里没有这部' }

    const eps = await getJson<{ animes?: (AnimeHit & { episodes?: EpisodeHit[] })[] }>(
      `/api/v2/search/episodes?anime=${encodeURIComponent(normalTitle(best.animeTitle))}&episode=${epNo}`
    )
    /*
     * 同名条目常常好几个（电影版/续集/不同字幕组/不同站点），按站点归到一起：
     * 一集弹幕少于 1500 条就把其它站的同一集也拉过来合并，冷门片才有得看。
     * 只收「同一季」的候选：哥谭第一季的弹幕要是混进第二季、衍生剧，就全串了。
     */
    const base = best.animeTitle
    const targetType = best.typeDescription ?? ''
    const titleMatched = (eps.animes ?? []).filter((a) => sameShow(a.animeTitle, base))
    const typeMatched = titleMatched.filter((a) =>
      sameTypeFamily(a.animeTitle, a.typeDescription ?? '', targetType)
    )
    const chosenAnimes = typeMatched.length ? typeMatched : titleMatched
    const cands: Cand[] = []
    for (const a of chosenAnimes) {
      const srcs = sourcesOf(a.animeTitle, a.source)
      for (const ep of a.episodes ?? []) {
        // episodeNumber 经常是空串，Number('') 是 0，不能拿来直接比
        const noRaw = String(ep.episodeNumber ?? '').trim()
        const no = Number(noRaw)
        if (noRaw && Number.isFinite(no) && no !== epNo) continue
        cands.push({ ep, animeTitle: a.animeTitle, srcs })
      }
    }
    if (!cands.length) {
      return { ok: false, count: 0, comments: [], error: `没找到第 ${epNo} 集的弹幕` }
    }

    const tasks = cands.slice(0, MAX_SRC).map((c) => loadSafe(c))
    const all = (await Promise.all(tasks)).filter((v) => v.list.length)
    if (!all.length) {
      return { ok: false, count: 0, comments: [], error: `弹幕库里第 ${epNo} 集还没有人发弹幕` }
    }

    /*
     * 本地源偶发串集：同一集不同源时间轴长度差好几倍，多是某个源把别的片子
     * 或整季拼接视频挂到了这一集上（24 分钟番剧混进 70 分钟电影弹幕）。
     * 最短源在正常单集时长内、其它源比它长出 1.8 倍以上时，丢弃长轴异常源。
     */
    let filled = all
    if (filled.length > 1) {
      const spans = filled.map((v) => spanOf(v.list)).sort((a, b) => a - b)
      const minSpan = spans[0] ?? 0
      if (minSpan >= 600 && minSpan <= 3000) {
        const limit = Math.max(minSpan * 1.8, minSpan + 120)
        const consistent = filled.filter((v) => spanOf(v.list) <= limit)
        if (consistent.length) filled = consistent
      }
    }

    // 条数最多的那个当主源；带 & 标记的合并集优先，只有弹幕偏少才补别的站
    filled.sort((a, b) => b.list.length - a.list.length)
    const mergedEp = filled.find((v) => /[&＆]/.test(v.c.ep.episodeTitle ?? ''))
    const basePick = mergedEp ?? filled[0]!
    const extras =
      !mergedEp && basePick.list.length < FUSE_THRESHOLD
        ? filled.filter((v) => v !== basePick).slice(0, 2)
        : []
    const comments = mergeComments([basePick.list, ...extras.map((v) => v.list)])
    const sources: string[] = []
    for (const v of [basePick, ...extras]) {
      for (const s of v.c.srcs) if (!sources.includes(s)) sources.push(s)
    }
    if (!sources.length) sources.push('local')

    return {
      ok: true,
      count: comments.length,
      comments,
      episodeTitle: basePick.c.ep.episodeTitle,
      animeTitle: basePick.c.animeTitle,
      source: sources[0],
      sources
    }
  } catch (err) {
    return {
      ok: false,
      count: 0,
      comments: [],
      error: `连不上弹幕服务（${danmakuBase()}）：${(err as Error).message}`
    }
  }
}

/* ------------------------------------------------------------ 弹弹 play 融合 */

async function dandanAuto(
  name: string,
  epLabel: string,
  epIndex: number,
  options?: DanmakuFetchOptions
): Promise<DanmakuResult> {
  try {
    return await fetchDandanByTitle(name, epLabel, epIndex, options)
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

function resultSources(r: DanmakuResult | null | undefined): string[] {
  if (!r) return []
  if (r.sources?.length) return r.sources.slice()
  if (r.source) return [r.source]
  return r.ok && r.count > 0 ? ['local'] : []
}

function mergeResultSources(local: DanmakuResult, dandan: DanmakuResult): string[] {
  const out: string[] = []
  for (const s of [...resultSources(local), ...resultSources(dandan)]) {
    if (s && !out.includes(s)) out.push(s)
  }
  if (!out.length) out.push('local')
  return out
}

/** 本地 + 弹弹 play 融合结果：相同内容去重，保留每条弹幕的来源标识 */
function mergeLocalDandan(local: DanmakuResult, dandan: DanmakuResult): DanmakuResult {
  const comments = mergeComments([local.comments, dandan.comments])
  const sources = mergeResultSources(local, dandan)
  return {
    ok: true,
    count: comments.length,
    comments,
    episodeTitle: local.episodeTitle ?? dandan.episodeTitle,
    animeTitle: local.animeTitle ?? dandan.animeTitle,
    source: sources[0],
    sources,
    ...(dandan.bangumiId ? { bangumiId: dandan.bangumiId } : {}),
    ...(local.picked ? { picked: local.picked } : {})
  }
}

/**
 * 按阈值决定用谁：
 * 1. 本地成功且 >= 1500 → 本地
 * 2. 本地成功但 < 1500 → 有弹弹结果就合并，否则本地
 * 3. 本地失败/为空 → 弹弹
 * 4. 两边都失败/为空 → 错误
 */
function chooseFused(local: DanmakuResult | null, dandan: DanmakuResult | null): DanmakuResult {
  if (local?.ok && local.count >= FUSE_THRESHOLD) return local
  if (local?.ok && local.count > 0) {
    if (dandan && dandan.ok && dandan.count > 0) return mergeLocalDandan(local, dandan)
    return local
  }
  if (dandan && dandan.ok && dandan.count > 0) return dandan
  const errs = [local?.error, dandan?.error].filter(Boolean) as string[]
  if (errs.some((e) => e.includes('没有这部'))) {
    return { ok: false, count: 0, comments: [], error: '没有这部弹幕' }
  }
  return {
    ok: false,
    count: 0,
    comments: [],
    error: errs.length ? errs.join('；') : '没找到弹幕'
  }
}

/** 限时等待另一个源；超时返回 null，不再让播放页一直转圈 */
function waitAtMost<T>(p: Promise<T>, ms: number): Promise<T | null> {
  if (ms <= 0) return Promise.resolve(null)
  return new Promise((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolve(null)
    }, ms)
    p.then(
      (v) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(v)
      },
      () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(null)
      }
    )
  })
}

/** 限时等待并保留超时标记，用于动漫优先的官方链路限时等待 */
function raceResult<T>(
  p: Promise<T>,
  ms: number
): Promise<{ timedOut: boolean; value?: T }> {
  if (ms <= 0) return Promise.resolve({ timedOut: true })
  return new Promise((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolve({ timedOut: true })
    }, ms)
    p.then(
      (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve({ timedOut: false, value })
      },
      () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve({ timedOut: false })
      }
    )
  })
}

async function fetchDefault(
  title: string,
  epLabel: string,
  epIndex: number,
  picked: Pick | undefined,
  options?: DanmakuFetchOptions
): Promise<DanmakuResult> {
  // 默认模式下手动指定了条目：以用户的选择为准（本地聚合 / 弹弹 play 两种 ID 分开保存）
  if (picked) {
    if (picked.provider === 'dandan') {
      const r = await fetchDandanFromAnime(picked.animeId, epLabel, epIndex, picked.animeTitle)
      if (r.ok) return { ...r, picked: picked.animeTitle }
    } else {
      const r = await localFromAnime(picked.animeId, epLabel, epIndex, picked.animeTitle)
      if (r.ok) return { ...r, picked: picked.animeTitle }
    }
  }

  const startedAt = Date.now()
  const localP = localAuto(title, epLabel, epIndex)
  const dandanP = dandanAuto(title, epLabel, epIndex, options)

  /*
   * 动漫优先按 Bangumi ID → 弹弹play bgmtv 映射 → 官方签名接口走：
   * 弹弹play 成功就直接用这一份，不和本地聚合混在一起（本地源历史上出现过
   * 串集/时间轴错位的源，混进来反而污染正确弹幕）；失败或为空才回退本地。
   */
  if (looksLikeAnimeMedia(options?.typeName, options?.classes)) {
    const ddWait = await raceResult(dandanP, ANIME_DD_WAIT_MS)
    const dd = ddWait.timedOut ? null : (ddWait.value ?? null)
    if (dd?.ok) return dd
    const left = Math.max(1000, ANIME_DD_WAIT_MS + 1000 - (Date.now() - startedAt))
    const localWait = await raceResult(localP, left)
    if (!localWait.timedOut && localWait.value?.ok) return localWait.value
    const failed = dd ?? (localWait.timedOut ? null : localWait.value) ?? null
    if (failed) {
      return { ...failed, retryable: Boolean(failed.retryable || localWait.timedOut) }
    }
    return {
      ok: false,
      count: 0,
      comments: [],
      error: localWait.timedOut ? '弹幕服务超时' : '没找到弹幕',
      retryable: Boolean(localWait.timedOut || dd?.retryable)
    }
  }

  const first = await Promise.race([
    localP.then((r) => ({ who: 'local' as const, r })),
    dandanP.then((r) => ({ who: 'dandan' as const, r }))
  ])

  if (first.who === 'local') {
    // 本地先返回且够厚：直接用本地，不等弹弹 play
    if (first.r.ok && first.r.count >= FUSE_THRESHOLD) return first.r
    if (first.r.ok && first.r.count > 0) {
      // 本地已有可用弹幕：最多再等一小会儿弹弹 play，到点就先显示本地，不让播放页干等
      const dandan = await waitAtMost(dandanP, WAIT_DANDAN_AFTER_LOCAL)
      return chooseFused(first.r, dandan)
    }
    // 本地失败/为空：兜底总时限内等到弹弹就用，等不到就尽快返回错误
    const left = FAIL_WAIT - (Date.now() - startedAt)
    const dandan = await waitAtMost(dandanP, left)
    return chooseFused(first.r, dandan)
  }

  // 弹弹 play 先返回
  if (first.r.ok && first.r.count > 0) {
    // 最多再等本地聚合一小会儿；本地及时回来就按阈值合并/选择，否则直接用弹弹 play
    const local = await waitAtMost(localP, WAIT_LOCAL_AFTER_DANDAN)
    return local ? chooseFused(local, first.r) : first.r
  }

  // 弹弹 play 先失败：在兜底总时限内等本地，本地有内容仍可用本地兜底
  const left = FAIL_WAIT - (Date.now() - startedAt)
  const local = await waitAtMost(localP, left)
  return chooseFused(local, first.r)
}

/* ------------------------------------------------------------ 对外接口 */

/** 手动搜索：默认模式列出本地聚合 + 弹弹 play；仅弹弹模式只列弹弹 play */
export async function searchDanmaku(keyword: string): Promise<DanmakuHit[]> {
  const kw = keyword.trim()
  if (!kw) return []
  if (onlyDandan) {
    try {
      return await searchDandanHits(kw)
    } catch {
      return []
    }
  }
  const [localRes, dandanRes] = await Promise.allSettled([
    searchLocal(kw),
    searchDandanHits(kw)
  ])
  const local = localRes.status === 'fulfilled' ? localRes.value : []
  const dandan = dandanRes.status === 'fulfilled' ? dandanRes.value : []
  const out: DanmakuHit[] = [...local]
  const seen = new Set(local.map((h) => `${h.provider ?? 'local'}:${h.animeId}`))
  for (const h of dandan) {
    const k = `${h.provider ?? 'dandan'}:${h.animeId}`
    if (seen.has(k)) continue
    seen.add(k)
    out.push(h)
  }
  return out
}

/** 从指定条目取某一集的弹幕（手动挑完、以及之后自动复用都走这里） */
export async function fetchDanmakuFrom(
  animeId: number,
  epLabel: string,
  epIndex: number,
  remember?: { name: string; animeTitle: string },
  provider?: 'local' | 'dandan'
): Promise<DanmakuResult> {
  const useDandan = provider ? provider === 'dandan' : onlyDandan
  const scope: 'all' | 'dandan' = onlyDandan ? 'dandan' : 'all'
  const epNo = episodeNo(epLabel, epIndex)
  const result = useDandan
    ? await fetchDandanFromAnime(animeId, epLabel, epIndex, remember?.animeTitle)
    : await localFromAnime(animeId, epLabel, epIndex, remember?.animeTitle)

  if (!result.ok) return result

  const finalResult: DanmakuResult = remember?.animeTitle
    ? { ...result, picked: remember.animeTitle }
    : result
  if (remember?.name) {
    savePick(
      pickKey(remember.name, scope),
      animeId,
      remember.animeTitle || finalResult.animeTitle || '',
      useDandan ? 'dandan' : 'local'
    )
    cache.set(cacheKey(remember.name, epNo, scope), { at: Date.now(), result: finalResult })
  }
  return finalResult
}

export async function fetchDanmaku(
  name: string,
  epLabel: string,
  epIndex: number,
  options?: DanmakuFetchOptions
): Promise<DanmakuResult> {
  const title = name.trim()
  if (!title) return { ok: false, count: 0, comments: [], error: '没有片名，找不到弹幕' }
  const epNo = episodeNo(epLabel, epIndex)
  const scope = scopeName()
  const animePreferred = looksLikeAnimeMedia(options?.typeName, options?.classes)
  const key = cacheKey(title, epNo, scope, options?.year ?? '', animePreferred)
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < CACHE_TTL) return hit.result

  loadPicks()
  const picked = pickCache.get(pickKey(title, scope))

  if (onlyDandan) {
    // 仅使用弹弹 play：优先手动指定 -> 自动匹配；弹弹play 失败/为空才兜底本地聚合
    if (picked?.animeId) {
      const fromPick = await fetchDandanFromAnime(picked.animeId, epLabel, epIndex, picked.animeTitle)
      if (fromPick.ok) {
        const res = { ...fromPick, picked: picked.animeTitle }
        cache.set(key, { at: Date.now(), result: res })
        return res
      }
    }
    const r = await dandanAuto(title, epLabel, epIndex, options)
    if (r.ok) {
      cache.set(key, { at: Date.now(), result: r })
      return r
    }
    const local = await waitAtMost(localAuto(title, epLabel, epIndex), 25000)
    if (local?.ok) {
      cache.set(key, { at: Date.now(), result: local })
      return local
    }
    return r
  }

  const r = await fetchDefault(title, epLabel, epIndex, picked, options)
  if (r.ok) cache.set(key, { at: Date.now(), result: r })
  return r
}