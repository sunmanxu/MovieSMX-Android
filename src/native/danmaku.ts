/**
 * 弹幕：App 内置了 danmu-api（Node 24 运行时由 Capacitor 插件在后台线程拉起）。
 *
 * 两个默认地址，按顺序试：
 * 1) 本机内置服务 http://127.0.0.1:9421 —— 出门、离开家里 Wi-Fi 也能用
 * 2) 家里 PC 的局域网 9322（PC 上已把 9322 转到 9321 并放行防火墙）—— 内置起不来时兜底
 * 用户手填过地址就只用手填的那个。
 */

import type { DanmakuHit, DanmakuItem, DanmakuResult } from '@shared/types'

const LOCAL_BASE = 'http://127.0.0.1:9421/87654321'
const LAN_BASE = 'http://192.168.31.144:9322'
const BASE_KEY = 'smx.danmaku.base'
const BASES_KEY = 'smx.danmaku.bases'
const PICK_KEY = 'smx.danmaku.pick'
const TIMEOUT = 25000

/** 单个源一次给出的弹幕少于这个数，就再去别的站补（冷门片、老片常见） */
const MIN_COUNT = 500
/** 最多同时问几个候选条目 */
const MAX_SRC = 8
/** 补源时的单源超时：别让一个慢站拖住整集 */
const SRC_TIMEOUT = 8000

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
 */
function mergeComments(lists: DanmakuItem[][]): DanmakuItem[] {
  const seen = new Set<string>()
  const out: DanmakuItem[] = []
  for (const list of lists) {
    for (const c of list) {
      const key = `${Math.round(c.time * 2)}|${c.text}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push(c)
    }
  }
  return out.sort((a, b) => a.time - b.time)
}

/** 单个候选去取弹幕，失败当空，别让一个站挂掉拖垮整集 */
async function loadSafe(c: Cand, timeout = SRC_TIMEOUT): Promise<{ c: Cand; list: DanmakuItem[] }> {
  try {
    return { c, list: await loadComments(c.ep.episodeId, timeout) }
  } catch {
    return { c, list: [] }
  }
}

/** 谁先满足条件就用谁：热门片只等最快那个源，不用陪着慢站一起等 */
function firstMatching(
  tasks: Promise<{ c: Cand; list: DanmakuItem[] }>[],
  ok: (v: { c: Cand; list: DanmakuItem[] }) => boolean
): Promise<{ c: Cand; list: DanmakuItem[] } | null> {
  return new Promise((resolve) => {
    let left = tasks.length
    let done = false
    for (const t of tasks) {
      void t.then((v) => {
        if (!done && ok(v)) {
          done = true
          resolve(v)
        }
      }).finally(() => {
        if (--left === 0 && !done) {
          done = true
          resolve(null)
        }
      })
    }
  })
}

/* ------------------------------------------------------------ 手动指定 */

const cache = new Map<string, { at: number; result: DanmakuResult }>()

interface Pick {
  animeId: number
  animeTitle: string
  at: number
}

const pickCache = new Map<string, Pick>()
let pickLoaded = false

function loadPicks(): void {
  if (pickLoaded) return
  pickLoaded = true
  try {
    const raw = localStorage.getItem(PICK_KEY)
    if (!raw) return
    const obj = JSON.parse(raw) as Record<string, Pick>
    for (const [k, v] of Object.entries(obj ?? {})) {
      if (v && typeof v.animeId === 'number') pickCache.set(k, v)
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

function savePick(key: string, animeId: number, animeTitle: string): void {
  pickCache.set(key, { animeId, animeTitle, at: Date.now() })
  savePicks()
}

/** 云同步 / 备份用：导出全部手动匹配的弹幕条目 */
export function exportDanmakuPicks(): Record<string, { animeId: number; animeTitle: string; at: number }> {
  loadPicks()
  const out: Record<string, { animeId: number; animeTitle: string; at: number }> = {}
  for (const [k, v] of pickCache) out[k] = { animeId: v.animeId, animeTitle: v.animeTitle, at: v.at ?? 0 }
  return out
}

/** 云同步 / 恢复：按 at 新者优先合并，返回新增/更新条数 */
export function mergeDanmakuPicks(
  incoming: Record<string, { animeId?: number; animeTitle?: string; at?: number }>
): number {
  loadPicks()
  let changed = 0
  for (const [k, v] of Object.entries(incoming ?? {})) {
    if (!v || typeof v.animeId !== 'number') continue
    const old = pickCache.get(k)
    if (!old || (v.at ?? 0) > (old.at ?? 0)) {
      pickCache.set(k, { animeId: v.animeId, animeTitle: String(v.animeTitle ?? ''), at: Number(v.at ?? 0) })
      changed++
    }
  }
  if (changed) savePicks()
  return changed
}

/** 撤销手动指定：这部片回到自动匹配 */
export function forgetPick(name: string): boolean {
  loadPicks()
  const key = normalTitle(name)
  const had = pickCache.delete(key)
  if (!had) return false
  savePicks()
  for (const k of [...cache.keys()]) {
    if (k.startsWith(`${key}|`)) cache.delete(k)
  }
  return true
}

/** 手动搜索：把候选列表原样交给界面挑 */
export async function searchDanmaku(keyword: string): Promise<DanmakuHit[]> {
  const kw = keyword.trim()
  if (!kw) return []
  try {
    const r = await getJson<{ animes?: AnimeHit[] }>(
      `/api/v2/search/anime?keyword=${encodeURIComponent(kw)}`
    )
    return (r.animes ?? []).map((a) => ({
      animeId: a.animeId,
      animeTitle: a.animeTitle,
      typeDescription: a.typeDescription,
      episodeCount: a.episodeCount,
      source: sourcesOf(a.animeTitle, a.source)[0]
    }))
  } catch {
    return []
  }
}

/** 从指定条目取某一集的弹幕（手动挑完、以及之后自动复用都走这里） */
export async function fetchDanmakuFrom(
  animeId: number,
  epLabel: string,
  epIndex: number,
  remember?: { name: string; animeTitle: string }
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

    const list = await loadComments(ep.episodeId)
    if (!list.length) {
      return { ok: false, count: 0, comments: [], error: `这个条目的第 ${epNo} 集还没有弹幕` }
    }

    if (remember?.name) savePick(normalTitle(remember.name), animeId, remember.animeTitle)
    const animeTitle = detail.bangumi?.animeTitle ?? remember?.animeTitle
    const srcs = sourcesOf(animeTitle)
    const result: DanmakuResult = {
      ok: true,
      count: list.length,
      comments: list,
      episodeTitle: ep.episodeTitle,
      animeTitle,
      source: srcs[0],
      sources: srcs,
      ...(remember?.name ? { picked: remember.animeTitle } : {})
    }
    cache.set(`${normalTitle(remember?.name ?? '')}|${epNo}`, { at: Date.now(), result })
    return result
  } catch (err) {
    return { ok: false, count: 0, comments: [], error: `弹幕服务没响应：${(err as Error).message}` }
  }
}

export async function fetchDanmaku(
  name: string,
  epLabel: string,
  epIndex: number
): Promise<DanmakuResult> {
  const title = name.trim()
  if (!title) return { ok: false, count: 0, comments: [], error: '没有片名，找不到弹幕' }
  const epNo = episodeNo(epLabel, epIndex)
  const key = `${normalTitle(title)}|${epNo}`
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < 20 * 60_000) return hit.result

  loadPicks()
  const picked = pickCache.get(normalTitle(title))
  if (picked) {
    const fromPick = await fetchDanmakuFrom(picked.animeId, epLabel, epIndex)
    if (fromPick.ok) return { ...fromPick, picked: picked.animeTitle }
    /* 挑过的条目这集没弹幕，退回自动匹配再试一次 */
  }

  try {
    const search = await getJson<{ animes?: AnimeHit[] }>(
      `/api/v2/search/anime?keyword=${encodeURIComponent(title)}`
    )
    const target = normalTitle(title)
    const list = search.animes ?? []
    const best =
      list.find((a) => normalTitle(a.animeTitle) === target) ??
      list.find(
        (a) =>
          normalTitle(a.animeTitle).includes(target) || target.includes(normalTitle(a.animeTitle))
      ) ??
      list[0]
    if (!best) return { ok: false, count: 0, comments: [], error: '弹幕库里没有这部' }

    const eps = await getJson<{ animes?: (AnimeHit & { episodes?: EpisodeHit[] })[] }>(
      `/api/v2/search/episodes?anime=${encodeURIComponent(normalTitle(best.animeTitle))}&episode=${epNo}`
    )
    /*
     * 同名条目常常好几个（电影版/续集/不同字幕组/不同站点），按站点归到一起：
     * 一集弹幕不到 MIN_COUNT 条就把其它站的同一集也拉过来合并，冷门片才有得看。
     * 只收「同一季」的候选：哥谭第一季的弹幕要是混进第二季、衍生剧，就全串了。
     */
    const base = best.animeTitle
    const cands: Cand[] = []
    for (const a of eps.animes ?? []) {
      if (!sameShow(a.animeTitle, base)) continue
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

    /*
     * 先等第一个有内容的源：热门片到这儿就够了，不用陪着慢站一起等。
     * 一集弹幕够厚（≥ MIN_COUNT）就直接用它，文案也干净，只写一个站。
     */
    const first = await firstMatching(tasks, (v) => v.list.length > 0)
    if (first && first.list.length >= MIN_COUNT) {
      const result: DanmakuResult = {
        ok: true,
        count: first.list.length,
        comments: first.list,
        episodeTitle: first.c.ep.episodeTitle,
        animeTitle: first.c.animeTitle,
        source: first.c.srcs[0],
        sources: first.c.srcs
      }
      cache.set(key, { at: Date.now(), result })
      return result
    }

    /* 太薄：把其它站的同一集也收进来，合并去重 */
    const all = (await Promise.all(tasks)).filter((v) => v.list.length)
    if (!all.length) {
      return { ok: false, count: 0, comments: [], error: `弹幕库里第 ${epNo} 集还没有人发弹幕` }
    }
    const comments = mergeComments(all.map((v) => v.list))
    const sources: string[] = []
    for (const v of all) {
      for (const s of v.c.srcs) if (!sources.includes(s)) sources.push(s)
    }

    const result: DanmakuResult = {
      ok: true,
      count: comments.length,
      comments,
      episodeTitle: all[0].c.ep.episodeTitle,
      animeTitle: all[0].c.animeTitle,
      source: sources[0],
      sources
    }
    cache.set(key, { at: Date.now(), result })
    return result
  } catch (err) {
    return {
      ok: false,
      count: 0,
      comments: [],
      error: `连不上弹幕服务（${danmakuBase()}）：${(err as Error).message}`
    }
  }
}
