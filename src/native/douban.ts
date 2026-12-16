import { Capacitor, CapacitorHttp } from '@capacitor/core'
import type { DoubanInterest, DoubanInterestPage } from '@shared/types'
import { JsonFile } from './store'
import { getSettings } from './stores'
import { UA } from './http'

/**
 * 豆瓣「看过 / 想看」：网页版 /people/{uid}/collect、/wish 有滑块验证码，抓不动；
 * 移动端 rexxar 接口带登录 Cookie 是能通的，返回干净的 JSON。
 *
 * 注意：这个接口的 status 参数是摆设——传 wish 也照样把整份片单返回给你，
 * 所以只能拉全量，再按每条自己的 status 字段分栏（done=看过，mark=想看）。
 * 所以两栏共用同一份缓存，第一次拉完之后另一栏是内存里秒出。
 */

const TTL = 30 * 60_000
/** 服务端一次最多回 50 条，多的一页页接着要 */
const PAGE = 50
/** 上限 2000 部，够用又不至于把人家的接口敲穿 */
const MAX_PAGES = 40
/** 并发拉取的分页数：一页页串着等太慢，一次最多同时跑 4 页 */
const CONCURRENCY = 4
const TIMEOUT = 15000

interface Cached {
  /** 豆瓣那条标记的状态：done / mark / doing */
  st: string
  it: DoubanInterest
}

interface Cache {
  at: number
  uid: string
  total: number
  all: Cached[]
}

const EMPTY_CACHE: Cache = { at: 0, uid: '', total: 0, all: [] }
const store = new JsonFile<Cache>('douban-user.json', EMPTY_CACHE)
let loadPromise: Promise<Cache> | null = null

async function loadCache(): Promise<Cache> {
  if (!loadPromise) {
    loadPromise = store.load(EMPTY_CACHE).then((v) => (Array.isArray(v?.all) ? v : { ...EMPTY_CACHE }))
  }
  return loadPromise
}

function saveCache(next: Cache): void {
  store.set(next)
  // 片单比较大，尽早落盘，别等用户刚拉完就杀后台丢缓存
  void store.flush()
}

/** 设置里的 Cookie（用户点「登录豆瓣」自动存进来的那串） */
function cookie(): string {
  return String(getSettings().doubanCookie ?? '').trim()
}

/** dbcl2="133196290:Q08UoAHkP94" / dbcl2=133196290:xxx / URL 编码后的形态，里面就是 uid */
function uidOf(c: string): string {
  const raw = c.trim()
  let decoded = raw
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    /* 保持原样 */
  }
  for (const text of [raw, decoded]) {
    const m = /dbcl2\s*=\s*"?(\d+)\s*(?::|%3A)/i.exec(text) ?? /dbcl2\s*=\s*(\d+)/i.exec(text)
    if (m) return m[1] as string
  }
  return ''
}

interface RawInterest {
  status?: string
  create_time?: string
  rating?: { value?: number } | null
  subject?: {
    id?: string | number
    title?: string
    year?: string
    pic?: { normal?: string; large?: string }
    rating?: { value?: number } | null
    url?: string
  }
}

interface ParsedPage {
  total: number
  rows: Cached[]
  valid: boolean
}

function parse(json: unknown): ParsedPage {
  const o = json as { total?: number; interests?: RawInterest[] } | null
  if (!o || !Array.isArray(o.interests)) return { total: 0, rows: [], valid: false }
  const arr = o.interests
  const rows: Cached[] = []
  for (const it of arr) {
    const s = it.subject
    if (!s?.title) continue
    rows.push({
      st: String(it.status ?? 'done'),
      it: {
        id: String(s.id ?? ''),
        title: s.title,
        year: String(s.year ?? ''),
        pic: s.pic?.large || s.pic?.normal || '',
        rating: Number(s.rating?.value ?? 0) || 0,
        myRating: Number(it.rating?.value ?? 0) || 0,
        url: s.url || (s.id ? `https://movie.douban.com/subject/${s.id}/` : ''),
        createTime: it.create_time
      }
    })
  }
  const total = Number(o.total ?? rows.length) || rows.length
  return { total: Math.max(total, rows.length), rows, valid: true }
}

/** 登录已过期 / Cookie 无效（401 / 403），外层据此给明确提示 */
class AuthExpiredError extends Error {
  constructor() {
    super('豆瓣登录已过期，请重新登录一次')
    this.name = 'AuthExpiredError'
  }
}

async function fetchPage(c: string, uid: string, start: number): Promise<ParsedPage> {
  const url =
    `https://m.douban.com/rexxar/api/v2/user/${uid}/interests` +
    `?type=movie&count=${PAGE}&start=${start}&ck=&for_mobile=1`
  const headers: Record<string, string> = {
    'User-Agent': UA,
    Referer: `https://m.douban.com/people/${uid}/`,
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    Cookie: c
  }

  let status = 0
  let raw: unknown = ''

  if (Capacitor.isNativePlatform()) {
    // 直接走 CapacitorHttp，能拿到真实状态码区分「过期」和「网络错误」
    const res = await CapacitorHttp.request({
      url,
      method: 'GET',
      headers,
      responseType: 'text',
      connectTimeout: TIMEOUT,
      readTimeout: TIMEOUT
    })
    status = res.status
    raw = res.data
  } else {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), TIMEOUT)
    try {
      const res = await fetch(url, { headers, signal: ctl.signal })
      status = res.status
      raw = await res.text()
    } finally {
      clearTimeout(timer)
    }
  }

  if (status === 401 || status === 403) throw new AuthExpiredError()
  if (status < 200 || status >= 300) throw new Error(`豆瓣接口 HTTP ${status}`)

  let json: unknown = raw
  if (typeof raw === 'string') {
    try {
      json = JSON.parse(raw)
    } catch {
      throw new Error('豆瓣返回的不是合法 JSON，可能被拦截了')
    }
  }
  return parse(json)
}

/** 先把第一页拿到手，再按 total 并发把剩下的页拉齐 */
async function fetchAll(
  c: string,
  uid: string
): Promise<{ total: number; rows: Cached[]; valid: boolean }> {
  const first = await fetchPage(c, uid, 0)
  const rows = [...first.rows]
  let total = first.total
  if (!first.valid) return { total: 0, rows: [], valid: false }
  if (first.rows.length < PAGE || rows.length >= total) return { total, rows, valid: true }

  const pageCount = Math.min(Math.ceil(Math.min(total, PAGE * MAX_PAGES) / PAGE), MAX_PAGES)
  for (let p = 1; p < pageCount; p += CONCURRENCY) {
    const targets: number[] = []
    for (let k = p; k < Math.min(p + CONCURRENCY, pageCount); k++) targets.push(k)
    const settled = await Promise.allSettled(targets.map((n) => fetchPage(c, uid, n * PAGE)))
    let ok = 0
    let lastErr: unknown = null
    let stop = false
    for (const r of settled) {
      if (r.status === 'fulfilled') {
        ok += 1
        total = Math.max(total, r.value.total)
        if (r.value.rows.length) rows.push(...r.value.rows)
        else stop = true
      } else {
        lastErr = r.reason
      }
    }
    if (ok === 0 && lastErr) throw lastErr
    if (stop) break
  }
  return { total: Math.max(total, rows.length), rows, valid: true }
}

export async function doubanInterests(
  status: 'done' | 'wish',
  force = false
): Promise<DoubanInterestPage> {
  const c = cookie()
  if (!c) return { ok: false, total: 0, items: [], error: '还没登录豆瓣' }
  const uid = uidOf(c)
  if (!uid) return { ok: false, total: 0, items: [], error: 'Cookie 里没有账号信息，重新登录一次' }

  const bucket = (rows: Cached[], st: 'done' | 'wish'): DoubanInterest[] => {
    const pick = (x: Cached): boolean => (st === 'done' ? x.st === 'done' : x.st === 'mark' || x.st === 'wish')
    return rows.filter(pick).map((x) => x.it)
  }

  const db = await loadCache()
  const sameUser = db.uid === uid && db.all.length > 0
  const fresh = sameUser && db.all.length >= db.total && Date.now() - db.at < TTL
  if (!force && fresh) {
    const items = bucket(db.all, status)
    return { ok: true, total: items.length, items }
  }

  try {
    const r = await fetchAll(c, uid)
    if (!r.valid) {
      if (sameUser) {
        const items = bucket(db.all, status)
        return { ok: true, total: items.length, items }
      }
      return { ok: false, total: 0, items: [], error: '豆瓣没返回内容，可能登录过期了，重新登录一次试试' }
    }
    saveCache({ at: Date.now(), uid, total: r.total, all: r.rows })
    const items = bucket(r.rows, status)
    return { ok: true, total: items.length, items }
  } catch (e) {
    // 拉不动就退回旧缓存，总比空页面强；但登录过期要明确告诉用户
    if (e instanceof AuthExpiredError) {
      return { ok: false, total: 0, items: [], error: e.message }
    }
    if (sameUser) {
      const items = bucket(db.all, status)
      return { ok: true, total: items.length, items }
    }
    const msg = e instanceof Error ? e.message : '请求失败'
    const friendly = /abort|timeout|timed out|network|failed|Unable to resolve/i.test(msg)
      ? '拉取豆瓣片单超时了，检查一下网络后再点刷新'
      : msg
    return { ok: false, total: 0, items: [], error: friendly }
  }
}