import type {
  DoubanCardRef,
  DoubanCardStatusResult,
  DoubanInterest,
  DoubanInterestPage,
  DoubanStatus,
  DoubanStatusResult
} from '@shared/types'
import { titleKey } from '@shared/metakey'
import { JsonFile } from './store'
import { getSettings, setSettings, settingsStore } from './stores'
import { doubanCookieRefresh, doubanCookieSync } from './shell'
import { httpRequestText, UA } from './http'
import { metaDetail } from './meta'

/**
 * 豆瓣「想看 / 在看 / 看过」：
 * - 列表走手机版 rexxar 接口，带登录 Cookie 返回干净的 JSON；
 * - 写状态走网页版 /j/subject/{id}/interest（需要 ck），取消标记走 /subject/{id}/remove；
 * - 所有请求只用用户在软件里登录后存下来的本机 Cookie，只发往 douban.com。
 *
 * 安卓端所有网络请求都走 CapacitorHttp（见 http.ts），逻辑与桌面版 douban-user.ts 保持一致。
 */

const TTL = 30 * 60_000
/** 服务端一次最多回 50 条，多的一页页接着要 */
const PAGE = 50
/** 上限 2000 部，够用又不至于把人家的接口敲穿 */
const MAX_PAGES = 40
/** 并发拉取的分页数：一页页串着等太慢，一次最多同时跑 4 页 */
const CONCURRENCY = 4
const TIMEOUT = 15000

type StatusValue = DoubanStatus | 'none'

class DoubanAuthError extends Error {}

interface Cached {
  /** 豆瓣那条标记的状态：done / mark / doing */
  st: DoubanStatus
  it: DoubanInterest
  /** 标记记录自己的 id，网页版删除时当 sid 兜底用 */
  interestId?: string
}

interface Cache {
  at: number
  uid: string
  total: number
  all: Cached[]
}

interface CurrentInterest {
  status: StatusValue
  id?: string
  rating: number
  comment: string
  tags: string[]
  private: boolean
}

const EMPTY_CACHE: Cache = { at: 0, uid: '', total: 0, all: [] }
const store = new JsonFile<Cache>('douban-user.json', EMPTY_CACHE)
let loadPromise: Promise<Cache> | null = null
let allInflight: Promise<{ total: number; rows: Cached[] }> | null = null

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

/**
 * 安卓端 CapacitorHttp 接入了全局 CookieHandler（底层读 WebView 的 CookieStore），
 * 手动传的 Cookie 头会被它盖掉；所以每次用设置里的 Cookie 前先同步进 WebView。
 */
let syncedCookie = ''
async function syncCookieToWeb(c: string): Promise<void> {
  const v = String(c || '').trim()
  if (!v || v === syncedCookie) return
  await doubanCookieSync(v)
  syncedCookie = v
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

function cookieVal(c: string, name: string): string {
  const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`, 'i').exec(c)
  return m ? m[1].trim().replace(/^"|"$/g, '') : ''
}

function normStatus(raw: string | undefined | null): DoubanStatus {
  const s = String(raw ?? '').toLowerCase()
  if (s === 'doing' || s === 'do') return 'doing'
  if (s === 'mark' || s === 'wish') return 'mark'
  return 'done'
}

function webStatusOf(status: DoubanStatus): 'wish' | 'do' | 'collect' {
  if (status === 'mark') return 'wish'
  if (status === 'doing') return 'do'
  return 'collect'
}

function statusFromWeb(raw: string | undefined | null): StatusValue {
  const s = String(raw ?? '').toLowerCase()
  if (!s) return 'none'
  if (s === 'wish' || s === 'mark') return 'mark'
  if (s === 'do' || s === 'doing') return 'doing'
  return 'done'
}

function isAuthBody(j: unknown): boolean {
  const o = j as { code?: number; msg?: string } | null
  return o?.code === 1000 || o?.msg === 'need_permission'
}

function parseJson(raw: string): any {
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

interface SimpleRes {
  status: number
  text: string
  headers: Record<string, string>
}

function req(
  url: string,
  opts: { method?: string; headers?: Record<string, string>; body?: string; timeout?: number } = {}
): Promise<SimpleRes> {
  return httpRequestText(url, opts.method ?? 'GET', {
    timeout: opts.timeout ?? TIMEOUT,
    headers: opts.headers,
    body: opts.body
  })
}

interface RawInterest {
  id?: string | number
  status?: string
  create_time?: string
  comment?: string
  tags?: string[]
  private?: boolean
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
    const st = normStatus(it.status)
    rows.push({
      st,
      interestId: it.id !== undefined ? String(it.id) : undefined,
      it: {
        id: String(s.id ?? ''),
        title: s.title,
        year: String(s.year ?? ''),
        pic: s.pic?.large || s.pic?.normal || '',
        rating: Number(s.rating?.value ?? 0) || 0,
        myRating: Number(it.rating?.value ?? 0) || 0,
        url: s.url || (s.id ? `https://movie.douban.com/subject/${s.id}/` : ''),
        status: st,
        createTime: it.create_time
      }
    })
  }
  const total = Number(o.total ?? rows.length) || rows.length
  return { total: Math.max(total, rows.length), rows, valid: true }
}

async function fetchPage(c: string, uid: string, start: number): Promise<ParsedPage> {
  await syncCookieToWeb(c)
  const url =
    `https://m.douban.com/rexxar/api/v2/user/${uid}/interests` +
    `?type=movie&count=${PAGE}&start=${start}&ck=&for_mobile=1`
  const r = await req(url, {
    headers: {
      'User-Agent': UA,
      Referer: `https://m.douban.com/people/${uid}/`,
      Accept: 'application/json, text/plain, */*',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      Cookie: c
    }
  })
  if (r.status === 401 || r.status === 403) throw new DoubanAuthError('豆瓣登录已过期，请重新登录一次')
  if (r.status < 200 || r.status >= 300) throw new Error(`豆瓣接口 HTTP ${r.status}`)
  const json = parseJson(r.text)
  if (isAuthBody(json)) throw new DoubanAuthError('豆瓣登录已过期，请重新登录一次')
  if (!json || !Array.isArray(json.interests)) {
    throw new Error('豆瓣返回的不是合法 JSON，可能被拦截了')
  }
  return parse(json)
}

/** 先把第一页拿到手，再按 total 并发把剩下的页拉齐 */
async function fetchAll(c: string, uid: string): Promise<{ total: number; rows: Cached[]; valid: boolean }> {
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

async function getAll(force = false): Promise<{ total: number; rows: Cached[] }> {
  const c = cookie()
  if (!c) throw new DoubanAuthError('还没登录豆瓣')
  const uid = uidOf(c)
  if (!uid) throw new DoubanAuthError('Cookie 里没有账号信息，重新登录一次')
  const db = await loadCache()
  const fresh = db.uid === uid && Date.now() - db.at < TTL && db.all.length >= db.total
  if (!force && fresh) return { total: db.total, rows: db.all }
  if (allInflight) return allInflight
  allInflight = fetchAll(c, uid)
    .then((r) => {
      const next = { at: Date.now(), uid, total: r.total, all: r.rows }
      saveCache(next)
      return { total: r.total, rows: r.rows }
    })
    .finally(() => {
      allInflight = null
    })
  return allInflight
}

function bucket(rows: Cached[], status: DoubanStatus): DoubanInterest[] {
  return rows.filter((x) => x.st === status).map((x) => ({ ...x.it, status }))
}

export async function doubanInterests(
  status: DoubanStatus | 'wish',
  force = false
): Promise<DoubanInterestPage> {
  const c = cookie()
  if (!c) return { ok: false, total: 0, items: [], error: '还没登录豆瓣', needLogin: true }
  const uid = uidOf(c)
  if (!uid) {
    return { ok: false, total: 0, items: [], error: 'Cookie 里没有账号信息，重新登录一次', needLogin: true }
  }
  const wanted: DoubanStatus = status === 'wish' ? 'mark' : status
  const db = await loadCache()
  const sameUser = db.uid === uid && db.all.length > 0
  try {
    const r = await getAll(force)
    const items = bucket(r.rows, wanted)
    return { ok: true, total: items.length, items }
  } catch (e) {
    // 拉不动就退回旧缓存，总比空页面强；但登录过期要明确告诉用户
    if (sameUser && !(e instanceof DoubanAuthError)) {
      const items = bucket(db.all, wanted)
      return { ok: true, total: items.length, items }
    }
    return {
      ok: false,
      total: 0,
      items: [],
      error: e instanceof Error ? e.message : '拉取豆瓣片单失败',
      needLogin: e instanceof DoubanAuthError
    }
  }
}

function shortYear(y?: string): string {
  return String(y ?? '').trim().slice(0, 4)
}

function sameYear(a: string, b: string): boolean {
  return !a || !b || a === b
}

function pickInterestRow(rows: Cached[], ref: DoubanCardRef, id?: string): Cached | undefined {
  if (id) return rows.find((x) => x.it.id === id)
  const t = titleKey(ref.name || '')
  if (!t) return undefined
  const y = shortYear(ref.year)
  const sameTitle = rows.filter((x) => titleKey(x.it.title) === t)
  return sameTitle.find((x) => sameYear(shortYear(x.it.year), y))
}

function validDoubanId(raw?: string): string {
  const id = String(raw ?? '').trim()
  return /^\d+$/.test(id) ? id : ''
}

function authState(): { ok: true; cookie: string; uid: string } | { ok: false; error: string } {
  const c = cookie()
  if (!c) return { ok: false, error: '还没登录豆瓣' }
  const uid = uidOf(c)
  if (!uid) return { ok: false, error: 'Cookie 里没有账号信息，重新登录一次' }
  return { ok: true, cookie: c, uid }
}

interface RowLookup {
  rows: Cached[]
  error?: string
  needLogin?: boolean
}

/** 读取全部豆瓣片单；网络失败但有同账号本地缓存时退回缓存 */
async function rowsForCard(uid: string): Promise<RowLookup> {
  try {
    const r = await getAll(false)
    return { rows: r.rows }
  } catch (e) {
    const db = await loadCache()
    if (db.all.length && db.uid === uid && !(e instanceof DoubanAuthError)) return { rows: db.all }
    return {
      rows: [],
      error: e instanceof Error ? e.message : '读取豆瓣状态失败',
      needLogin: e instanceof DoubanAuthError
    }
  }
}

/** 查当前用户对某条豆瓣条目的标记状态 */
export async function doubanStatusOf(id: string): Promise<DoubanStatusResult> {
  const sid = String(id || '').trim()
  if (!/^\d+$/.test(sid)) return { ok: false, status: 'none', error: '豆瓣条目 ID 无效' }
  const auth = authState()
  if (!auth.ok) return { ok: false, status: 'none', error: auth.error, needLogin: true }
  try {
    const { rows } = await getAll(false)
    const hit = rows.find((x) => x.it.id === sid)
    return { ok: true, status: hit ? hit.st : 'none' }
  } catch (e) {
    return {
      ok: false,
      status: 'none',
      error: e instanceof Error ? e.message : '读取豆瓣状态失败',
      needLogin: e instanceof DoubanAuthError
    }
  }
}

/**
 * 卡片长按菜单打开时调用：只读缓存/片单，不主动搜豆瓣，避免菜单转圈。
 * 返回片单里已有的状态和解析到的条目 ID；不在片单里就是 none。
 */
export async function doubanCardStatus(ref: DoubanCardRef): Promise<DoubanCardStatusResult> {
  const name = String(ref?.name ?? '').trim()
  if (!name) return { ok: false, status: 'none', error: '片名为空' }
  const auth = authState()
  if (!auth.ok) return { ok: false, status: 'none', error: auth.error, needLogin: true }
  const { rows, error, needLogin } = await rowsForCard(auth.uid)
  if (error) return { ok: false, status: 'none', error, needLogin }
  const explicit = validDoubanId(ref.doubanId)
  const hit = pickInterestRow(rows, ref, explicit)
  return { ok: true, status: hit?.st ?? 'none', id: hit?.it.id || explicit || undefined }
}

/**
 * 卡片长按写回豆瓣状态。片单里没有、卡片也没带豆瓣 ID 时，
 * 才去搜一次豆瓣补齐 ID，再走 setDoubanStatus 写回。
 */
export async function doubanCardMark(
  ref: DoubanCardRef,
  status: StatusValue
): Promise<DoubanCardStatusResult> {
  const name = String(ref?.name ?? '').trim()
  if (!name) return { ok: false, status: 'none', error: '片名为空' }
  if (status !== 'doing' && status !== 'mark' && status !== 'done' && status !== 'none') {
    return { ok: false, status: 'none', error: '豆瓣状态无效' }
  }
  const auth = authState()
  if (!auth.ok) return { ok: false, status: 'none', error: auth.error, needLogin: true }
  const { rows, error, needLogin } = await rowsForCard(auth.uid)
  if (error) return { ok: false, status: 'none', error, needLogin }

  let id = validDoubanId(ref.doubanId)
  let hit = pickInterestRow(rows, ref, id)
  if (!id) id = validDoubanId(hit?.it.id)
  if (!id && status !== 'none') {
    try {
      const m = await metaDetail(name, shortYear(ref.year))
      id = validDoubanId(m?.douban?.id)
      if (id) hit = rows.find((x) => x.it.id === id)
    } catch {
      /* 搜不到就下面统一报错 */
    }
  }
  if (!id) {
    if (status === 'none') return { ok: true, status: 'none' }
    return { ok: false, status: 'none', error: '没找到对应的豆瓣条目，暂时标不上' }
  }
  const res = await setDoubanStatus(id, status)
  return { ...res, id }
}

/* ------------------------------------------------------------ 写回豆瓣 */

/**
 * 借 App 内 WebView 现有登录态刷新一次 Cookie。
 * 网页登录窗口只管账号页，拿到的 Cookie 没有 ck（豆瓣电影页 JS 才写）；
 * 写标记时网页接口要求 Cookie 和表单里的 ck 都必须是真的那个值，伪造会被 403。
 * WebView 还能打开电影页就说明登录仍有效；打不开/超时说明登录已失效，需要重新登录。
 */
async function refreshSavedCookie(): Promise<string> {
  const r = await doubanCookieRefresh()
  const c = String(r?.cookie ?? '').trim()
  if (!r?.ok || !c || !uidOf(c)) {
    throw new DoubanAuthError(r?.error || '豆瓣登录已失效，请重新登录一次')
  }
  await doubanCookieSync(c)
  syncedCookie = c
  setSettings({ doubanCookie: c })
  void settingsStore.flush()
  return c
}

async function ensureCk(sourceCookie: string): Promise<{ ck: string; cookie: string; refreshed: boolean }> {
  let c = sourceCookie
  let refreshed = false
  await syncCookieToWeb(c)
  let ck = cookieVal(c, 'ck')
  if (!ck) {
    c = await refreshSavedCookie()
    refreshed = true
    ck = cookieVal(c, 'ck')
  }
  if (!ck) throw new DoubanAuthError('豆瓣登录信息缺少校验串，请重新登录一次豆瓣')
  return { ck, cookie: c, refreshed }
}

function parseHtmlNumber(html: string, id: string): number | undefined {
  const esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const a = new RegExp(`id=["']${esc}["'][^>]*value=["'](\\d+)["']`, 'i').exec(html)
  const b = new RegExp(`value=["'](\\d+)["'][^>]*id=["']${esc}["']`, 'i').exec(html)
  const v = a?.[1] ?? b?.[1]
  return v === undefined ? undefined : Number(v)
}

function parseHtmlChecked(html: string, id: string): boolean | undefined {
  const esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const tag = new RegExp(`<input[^>]*id=["']${esc}["'][^>]*>`, 'i').exec(html)?.[0]
  if (!tag) return undefined
  return /\bchecked\b/i.test(tag)
}

/** 读取豆瓣当前标记（优先移动端 JSON，失败时退回网页版快照） */
async function fetchCurrent(c: string, id: string): Promise<CurrentInterest | null> {
  // 部分账号下移动端 interest 接口会返回 need_permission（即便已登录），
  // 所以移动端失败/鉴权失败时不直接判定掉登录，继续走网页版兜底。
  try {
    const r = await req(`https://m.douban.com/rexxar/api/v2/movie/${id}/interest`, {
      headers: {
        'User-Agent': UA,
        Referer: `https://m.douban.com/movie/subject/${id}/`,
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        Cookie: c
      },
      timeout: 12000
    })
    if (r.status >= 200 && r.status < 300) {
      const j = parseJson(r.text) as (RawInterest & { code?: number; msg?: string }) | null
      if (j && !isAuthBody(j)) {
        if (!j.status) return { status: 'none', rating: 0, comment: '', tags: [], private: false }
        const rawTags = Array.isArray(j.tags) ? j.tags : []
        return {
          status: normStatus(j.status),
          id: j.id !== undefined ? String(j.id) : undefined,
          rating: Number(j.rating && typeof j.rating === 'object' ? j.rating.value : j.rating ?? 0) || 0,
          comment: String(j.comment ?? ''),
          tags: rawTags.map(String),
          private: Boolean(j.private)
        }
      }
    }
  } catch {
    /* 移动端接口抖动/拒绝时用网页版快照兜底 */
  }

  const r = await req(`https://movie.douban.com/j/subject/${id}/interest`, {
    headers: {
      'User-Agent': UA,
      Referer: `https://movie.douban.com/subject/${id}/`,
      Accept: 'application/json, text/javascript, */*; q=0.01',
      'X-Requested-With': 'XMLHttpRequest',
      Cookie: c
    },
    timeout: 12000
  })
  if (r.status < 200 || r.status >= 300) return null
  const j = parseJson(r.text) as {
    interest_status?: string
    html?: string
    tags?: string[]
    my_tags?: string[]
    code?: number
    msg?: string
  } | null
  // 网页接口被风控（返回 HTML 验证页 / 非 JSON）时当作拿不到当前状态，不判定为登录过期
  if (!j || isAuthBody(j)) return null
  const st = statusFromWeb(j.interest_status)
  const html = String(j.html ?? '')
  return {
    status: st,
    rating: parseHtmlNumber(html, 'n_rating') ?? 0,
    comment: '',
    tags: Array.isArray(j.my_tags)
      ? j.my_tags.map(String)
      : Array.isArray(j.tags)
        ? j.tags.map(String)
        : [],
    private: parseHtmlChecked(html, 'inp-private') ?? false
  }
}

async function postWebStatus(
  c: string,
  ck: string,
  id: string,
  status: DoubanStatus,
  cur: CurrentInterest | null
): Promise<{ ok: boolean; error?: string }> {
  const params = new URLSearchParams({
    ck,
    comment: cur?.comment ?? '',
    foldcollect: 'F',
    interest: webStatusOf(status),
    rating: cur?.rating ? String(cur.rating) : '',
    tags: (cur?.tags ?? []).join(' ')
  })
  if (cur?.private) params.set('private', 'on')
  const r = await req(`https://movie.douban.com/j/subject/${id}/interest`, {
    method: 'POST',
    headers: {
      'User-Agent': UA,
      Referer: `https://movie.douban.com/subject/${id}/`,
      Origin: 'https://movie.douban.com',
      Accept: 'application/json, text/javascript, */*; q=0.01',
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest',
      Cookie: c
    },
    body: params.toString()
  })
  const data = parseJson(r.text) as { r?: unknown; msg?: string; code?: number } | null
  if (r.status >= 200 && r.status < 300 && data && data.r === 0) return { ok: true }
  const title = !data ? /<title[^>]*>([^<]{0,60})<\/title>/i.exec(r.text || '')?.[1]?.trim() : ''
  const rejected = data !== null && data.r === false
  return {
    ok: false,
    error:
      data?.msg ||
      (r.status >= 200 && r.status < 300
        ? isAuthBody(data)
          ? '豆瓣登录过期了，重新登录一次'
          : rejected
            ? status === 'doing'
              ? '豆瓣没有接受「在看」（电影不支持在看，剧集/综艺才可以）'
              : '豆瓣没有接受这次标记，请稍后再试'
            : title
              ? `被拦到「${title}」`
              : '豆瓣没有返回确认'
        : `HTTP ${r.status}`)
  }
}

async function postMobileStatus(
  c: string,
  id: string,
  status: DoubanStatus,
  cur: CurrentInterest | null
): Promise<{ ok: boolean; error?: string }> {
  const r = await req(`https://m.douban.com/rexxar/api/v2/movie/${id}/interest`, {
    method: 'POST',
    headers: {
      'User-Agent': UA,
      Referer: `https://m.douban.com/movie/subject/${id}/`,
      Origin: 'https://m.douban.com',
      Accept: 'application/json, text/plain, */*',
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
      Cookie: c
    },
    body: JSON.stringify({
      status,
      rating: cur?.rating || 0,
      comment: cur?.comment || '',
      tags: cur?.tags || [],
      privacy: cur?.private ?? false
    })
  })
  const data = parseJson(r.text) as { r?: unknown; msg?: string; code?: number; status?: string } | null
  if (r.status >= 200 && r.status < 300 && data && data.r !== false && !data.msg) return { ok: true }
  return {
    ok: false,
    error:
      data?.msg ||
      (r.status >= 200 && r.status < 300
        ? isAuthBody(data)
          ? '豆瓣登录过期了，重新登录一次'
          : '豆瓣没有返回确认'
        : `HTTP ${r.status}`)
  }
}

async function removeWeb(c: string, ck: string, id: string): Promise<{ ok: boolean; error?: string }> {
  const r = await req(`https://movie.douban.com/subject/${id}/remove`, {
    method: 'POST',
    headers: {
      'User-Agent': UA,
      Referer: `https://movie.douban.com/subject/${id}/`,
      Origin: 'https://movie.douban.com',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Cookie: c
    },
    body: new URLSearchParams({ ck }).toString()
  })
  if (r.status < 200 || r.status >= 300) return { ok: false, error: `HTTP ${r.status}` }
  return { ok: true }
}

async function removeMobile(c: string, ck: string, id: string): Promise<{ ok: boolean; error?: string }> {
  const r = await req(
    `https://m.douban.com/rexxar/api/v2/movie/${id}/interest?ck=${encodeURIComponent(ck)}`,
    {
      method: 'DELETE',
      headers: {
        'User-Agent': UA,
        Referer: `https://m.douban.com/movie/subject/${id}/`,
        Accept: 'application/json, text/plain, */*',
        Cookie: c
      }
    }
  )
  if (r.status < 200 || r.status >= 300) return { ok: false, error: `HTTP ${r.status}` }
  const j = parseJson(r.text) as { msg?: string; code?: number } | null
  if (j) {
    if (j.msg) return { ok: false, error: j.msg }
    if (isAuthBody(j)) return { ok: false, error: '豆瓣登录过期了，重新登录一次' }
  }
  return { ok: true }
}

async function applyLocalCache(id: string, status: StatusValue): Promise<void> {
  const db = await loadCache()
  if (!db.uid) return
  if (status === 'none') {
    const before = db.all.length
    const all = db.all.filter((x) => x.it.id !== id)
    saveCache({
      ...db,
      at: 0,
      total: before === all.length ? db.total : Math.max(0, db.total - 1),
      all
    })
    return
  }
  let hit = false
  const all = db.all.map((x) => {
    if (x.it.id !== id) return x
    hit = true
    return { ...x, st: status, it: { ...x.it, status } }
  })
  // 新标的条目标题/海报还不在本地缓存里，把缓存标记过期，下次进豆瓣页自然重拉
  saveCache({ ...db, at: hit ? db.at : 0, all })
}

export async function setDoubanStatus(id: string, status: StatusValue): Promise<DoubanStatusResult> {
  const sid = String(id || '').trim()
  if (!/^\d+$/.test(sid)) return { ok: false, status: 'none', error: '豆瓣条目 ID 无效' }
  if (status !== 'doing' && status !== 'mark' && status !== 'done' && status !== 'none') {
    return { ok: false, status: 'none', error: '豆瓣状态无效' }
  }
  const base = cookie()
  if (!base) return { ok: false, status: 'none', error: '还没登录豆瓣', needLogin: true }
  if (!uidOf(base)) {
    return { ok: false, status: 'none', error: 'Cookie 里没有账号信息，重新登录一次', needLogin: true }
  }
  try {
    const ready = await ensureCk(base)
    let ck = ready.ck
    let c = ready.cookie
    let cur: CurrentInterest | null = null
    try {
      cur = await fetchCurrent(c, sid)
    } catch (e) {
      console.warn('[douban] fetchCurrent failed:', sid, e instanceof Error ? e.message : e)
    }
    if (!cur && !ready.refreshed) {
      // 网页接口读不到当前状态（多半是存的 Cookie 过期了）：借 WebView 现有登录态刷新一次再试
      c = await refreshSavedCookie()
      ck = cookieVal(c, 'ck')
      if (!ck) throw new DoubanAuthError('豆瓣登录信息缺少校验串，请重新登录一次豆瓣')
      try {
        cur = await fetchCurrent(c, sid)
      } catch (e) {
        console.warn('[douban] fetchCurrent retry failed:', sid, e instanceof Error ? e.message : e)
      }
    }
    const current = cur?.status ?? 'none'

    if (status === 'none') {
      if (current === 'none') return { ok: true, status: 'none' }
      let lastErr = ''
      try {
        const r = await removeWeb(c, ck, sid)
        if (!r.ok) lastErr = r.error || lastErr
      } catch (e) {
        if (e instanceof DoubanAuthError) throw e
        lastErr = e instanceof Error ? e.message : lastErr
      }
      let after = await fetchCurrent(c, sid).catch(() => null)
      if (after && after.status !== 'none') {
        try {
          const r2 = await removeMobile(c, ck, sid)
          if (!r2.ok) lastErr = r2.error || lastErr
        } catch (e) {
          lastErr = e instanceof Error ? e.message : lastErr
        }
        after = await fetchCurrent(c, sid).catch(() => null)
      }
      if (after && after.status !== 'none') {
        return { ok: false, status: after.status, error: lastErr || '豆瓣没有确认取消标记' }
      }
      await applyLocalCache(sid, 'none')
      return { ok: true, status: 'none' }
    }

    let posted = false
    const errs: string[] = []
    try {
      const r = await postWebStatus(c, ck, sid, status, cur)
      posted = r.ok
      if (!r.ok) errs.push(`网页 ${r.error || '未确认'}`)
    } catch (e) {
      errs.push(`网页 ${e instanceof Error ? e.message : '失败'}`)
    }
    if (!posted) {
      try {
        const r2 = await postMobileStatus(c, sid, status, cur)
        posted = r2.ok
        if (!r2.ok) errs.push(`移动端 ${r2.error || '未确认'}`)
      } catch (e) {
        errs.push(`移动端 ${e instanceof Error ? e.message : '失败'}`)
      }
    }
    if (!posted) {
      // 网络抖动时豆瓣可能其实已经保存，回读一次确认
      const after = await fetchCurrent(c, sid).catch(() => null)
      if (after?.status === status) posted = true
    }
    if (!posted) {
      const meaningful = errs.filter((x) => !/need_permission/i.test(x))
      return {
        ok: false,
        status: current === 'none' ? 'none' : current,
        error: (meaningful.length ? meaningful : errs).join('；') || '同步豆瓣失败'
      }
    }
    await applyLocalCache(sid, status)
    return { ok: true, status }
  } catch (e) {
    const msg = e instanceof Error ? e.message : '同步豆瓣失败'
    console.warn('[douban] setDoubanStatus failed:', sid, status, msg)
    return {
      ok: false,
      status: 'none',
      error: msg,
      needLogin: e instanceof DoubanAuthError
    }
  }
}

export function resetDoubanUserCache(): void {
  loadPromise = null
  allInflight = null
  store.set({ ...EMPTY_CACHE })
  void store.flush()
}