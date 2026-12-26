import type { Episode, PlayLine, Site, Vod, VodDetail } from '@shared/types'
import { fetchText, normalizePicUrl, parsePlayUrl, toVod, type RawVod } from './cms'
import { httpBytes, httpPostJson, httpText } from './http'
import { loadSubRaw } from './subtext'

/**
 * 安卓脚本片源运行时：
 * - 用户 JS 脚本（DRPY / CatVod / Spider / XBPQ）与猫源服务包统一交给内置 Node 运行时执行
 * - 控制接口绑定 127.0.0.1:9422（与内置弹幕 9421 分开），不走 child_process / Electron IPC
 * - 下载脚本 / 猫源包与猫源接口请求仍走原生 HTTP（CapacitorHttp）
 */

const RUNTIME_BASE = 'http://127.0.0.1:9422'

function hashText(s: string): string {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

/** 与 PC 端 catPawEntryId 对齐的 16 位 sha1，用来给猫源目录 / 站点 id 命名 */
async function sha1Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text)
  if (!globalThis.crypto?.subtle) return hashText(text)
  const buf = await crypto.subtle.digest('SHA-1', bytes)
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export async function catPawEntryId(entryUrl: string): Promise<string> {
  return (await sha1Hex(entryUrl.trim())).slice(0, 16)
}

let runtimeReady: Promise<void> | null = null

async function waitRuntime(): Promise<void> {
  if (runtimeReady) return runtimeReady
  runtimeReady = (async () => {
    for (let i = 0; i < 30; i++) {
      try {
        const r = await httpText(`${RUNTIME_BASE}/ping`, { timeout: 1200, retries: 0 })
        if (r.includes('true')) return
      } catch {
        /* 还在启动 */
      }
      await new Promise((r) => setTimeout(r, 500))
    }
    runtimeReady = null
    throw new Error('内置脚本运行时还没就绪，请稍后再试（如持续失败可尝试重启 App）')
  })()
  return runtimeReady
}

async function callRuntime<T>(route: string, body: unknown, timeout = 36000): Promise<T> {
  await waitRuntime()
  const res = await httpPostJson<{ ok: boolean; data?: T; error?: string }>(`${RUNTIME_BASE}/${route}`, body, {
    timeout
  })
  if (!res || !res.ok) throw new Error(res?.error || '脚本运行时调用失败')
  return res.data as T
}

/* ----------------------------------------------------------- CatPaw 服务包 */

const catPawPorts = new Map<string, number>()
/** 同一猫源同时只拉起一次：首页/搜索会在同一时刻并发打过来几十个请求，不合并就会重复 install 把 Node 内存撑爆 */
const catPawPortJobs = new Map<string, Promise<number>>()

async function readBytesMaybe(url: string, timeout = 15000): Promise<Uint8Array | null> {
  try {
    return await httpBytes(url, { timeout, retries: 0 })
  } catch {
    return null
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let out = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(out)
}

async function readMaybe(url: string, timeout = 15000): Promise<string | null> {
  try {
    return await httpText(url, { timeout, retries: 0 })
  } catch {
    return null
  }
}

/** 安装猫源服务包（.js.md5 标准入口或直接填打包好的 index.js），返回目录 id */
export async function prepareCatPawBundle(entryUrl: string): Promise<{ id: string } | null> {
  const clean = entryUrl.trim()
  if (!/^https?:\/\//i.test(clean)) return null
  const id = await catPawEntryId(clean)
  const isMd5 = /\.js\.md5(?:[?#]|$)/i.test(clean)
  if (isMd5) {
    const baseUrl = clean.replace(/\.md5(?=[?#]|$)/i, '')
    const md5Raw = await readMaybe(clean, 20000)
    const md5Text = (md5Raw || '').trim().split(/\s+/)[0]?.toLowerCase() || ''
    if (!/^[a-f0-9]{32}$/.test(md5Text)) throw new Error('猫源入口校验文件不是有效的 MD5')
    // 基于原始字节下载并校验 MD5，避免响应未声明 charset 时文本解码改变内容
    const codeBytes = await readBytesMaybe(baseUrl, 30000)
    if (codeBytes == null) throw new Error('猫源主文件下载失败')
    const cfgUrl = baseUrl.replace(/index\.js(?=[?#]|$)/i, 'index.config.js')
    const cfgMd5Url = clean.replace(/index\.js\.md5(?=[?#]|$)/i, 'index.config.js.md5')
    let configBase64: string | undefined
    let configExpectedMd5: string | undefined
    const cfgMd5Text = ((await readMaybe(cfgMd5Url, 15000)) || '').trim().split(/\s+/)[0]?.toLowerCase() || ''
    const cfgBytes = await readBytesMaybe(cfgUrl, 15000)
    if (cfgBytes != null) {
      configBase64 = bytesToBase64(cfgBytes)
      if (/^[a-f0-9]{32}$/.test(cfgMd5Text)) configExpectedMd5 = cfgMd5Text
    }
    const r = await callRuntime<{ port: number }>('catpaw/install', {
      id,
      codeBase64: bytesToBase64(codeBytes),
      expectedMd5: md5Text,
      configBase64,
      configExpectedMd5
    })
    catPawPorts.set(id, r.port)
    return { id }
  }
  if (!/\.m?js(?:[?#]|$)/i.test(clean)) return null
  const code = await readMaybe(clean, 30000)
  if (code == null) return null
  if (!code.includes('catServerFactory') && !code.includes('websiteBundle')) return null
  const cfgUrl = clean.replace(/index\.m?js(?=[?#]|$)/i, 'index.config.js')
  const configCode = (await readMaybe(cfgUrl, 15000)) ?? undefined
  const r = await callRuntime<{ port: number }>('catpaw/install', { id, code, configCode })
  catPawPorts.set(id, r.port)
  return { id }
}

async function ensureCatPawPort(id: string): Promise<number> {
  const had = catPawPorts.get(id)
  if (had) return had
  const pending = catPawPortJobs.get(id)
  if (pending) return pending
  // App 重启后 Node 运行时里没有服务：从持久化目录重新拉起已安装的猫源包
  const job = callRuntime<{ port: number }>('catpaw/ensure', { id }, 25000)
    .then((r) => {
      catPawPorts.set(id, r.port)
      return r.port
    })
    .finally(() => {
      if (catPawPortJobs.get(id) === job) catPawPortJobs.delete(id)
    })
  catPawPortJobs.set(id, job)
  return job
}

async function localJsonUrl(url: string, body?: unknown, timeout = 15000): Promise<unknown> {
  if (body === undefined) {
    const text = await httpText(url, { timeout, retries: 0 })
    try {
      return JSON.parse(text)
    } catch {
      throw new Error('猫源返回的不是有效 JSON')
    }
  }
  const r = await httpPostJson<unknown>(url, body, { timeout })
  return r
}

/** 读取猫源 /config 里的视频站点清单，展开成 MovieSMX 站点 */
export async function catPawSites(entryUrl: string): Promise<Site[]> {
  const id = await catPawEntryId(entryUrl)
  const port = await ensureCatPawPort(id)
  const base = `http://127.0.0.1:${port}`
  const cfg = (await localJsonUrl(`${base}/config`, undefined, 15000)) as {
    video?: { sites?: { key?: string; name?: string; type?: number | string; api?: string; ext?: unknown }[] }
  }
  const rawSites = cfg?.video?.sites ?? []
  const stamp = Date.now()
  const out: Site[] = []
  for (const s of rawSites) {
    const apiPath = String(s.api ?? '').trim()
    const key = String(s.key ?? '').trim()
    if (!apiPath) continue
    if (key === 'nodejs_baseset' || String(s.name ?? '').trim() === '配置') continue
    if (/^\/(?:emby|alist-video)\//i.test(apiPath)) continue
    if (!/^https?:\/\//i.test(apiPath) && !apiPath.startsWith('/')) continue
    const path = apiPath.startsWith('/') ? apiPath : `/${apiPath}`
    const idPart = key || path
    out.push({
      id: `cat_${id}_${hashText(idPart)}`,
      name: (s.name || key || '猫源站点').trim(),
      api: `catpaw://${id}${path}`,
      kind: 'catpaw',
      enabled: true,
      syncedAt: stamp
    })
  }
  return out
}

/** 打开猫源自带配置页（系统浏览器 / Custom Tabs） */
export async function catPawWebsiteUrl(entryUrl: string): Promise<string> {
  const id = await catPawEntryId(entryUrl)
  const port = await ensureCatPawPort(id)
  return `http://127.0.0.1:${port}/website`
}

function parseCatPawApi(api: string): { id: string; path: string } {
  const m = /^catpaw:\/\/([a-z0-9]+)(\/.*)?$/i.exec(api.trim())
  if (!m) throw new Error('猫源站点地址无效')
  return { id: m[1], path: m[2] || '/' }
}

/* ------------------------------------------------------------- JS 脚本源 */

const jsMem = new Map<string, string>()

function jsCacheKey(api: string): string {
  return `moviesmx.jscache.${hashText(api)}`
}

export function clearJsCache(api?: string): void {
  if (api) {
    jsMem.delete(api)
    try {
      localStorage.removeItem(jsCacheKey(api))
    } catch {
      /* ignore */
    }
    return
  }
  jsMem.clear()
}

async function ensureJsCode(site: Site): Promise<{ code: string; sourceUrl: string }> {
  const api = site.api.trim()
  if (jsMem.has(api)) return { code: jsMem.get(api) as string, sourceUrl: api }
  try {
    const cached = localStorage.getItem(jsCacheKey(api))
    if (cached && cached.length > 20) {
      jsMem.set(api, cached)
      return { code: cached, sourceUrl: api }
    }
  } catch {
    /* ignore */
  }
  if (!/^https?:\/\//i.test(api) && !/^content:\/\//i.test(api)) {
    throw new Error('JS 片源地址不是有效的网址或本地文件')
  }
  const code = await loadSubRaw(api, 20000)
  if (!code.trim()) throw new Error('这个 JS 文件是空的')
  jsMem.set(api, code)
  try {
    if (code.length < 600_000) localStorage.setItem(jsCacheKey(api), code)
  } catch {
    /* 超出 localStorage 配额时只保留内存缓存 */
  }
  return { code, sourceUrl: api }
}

async function callJs(site: Site, action: string, params: Record<string, unknown>): Promise<unknown> {
  let code = ''
  let ext = site.ext
  const sourceUrl = site.api
  if (site.kind === 'xbpq' && ext && /^https?:\/\//i.test(ext)) {
    const text = await fetchText(ext, undefined, 15000)
    try {
      ext = JSON.stringify(JSON.parse(text))
    } catch {
      throw new Error('XBPQ 规则地址返回的不是有效 JSON')
    }
  }
  if (site.kind !== 'xbpq') {
    const got = await ensureJsCode(site)
    code = got.code
  }
  return callRuntime('js/run', { code, sourceUrl, cacheKey: `${site.id}|${sourceUrl}`, ext: ext ?? '', action, params }, 38000)
}

/* --------------------------------------------------------------- 结果归一 */

const DIRECT_URL = /^(?:https?:)?\/\//i

function rawItemToRawVod(it: Record<string, unknown>): RawVod {
  const pick = (...keys: string[]): unknown => {
    for (const k of keys) if (it[k] !== undefined && it[k] !== null && it[k] !== '') return it[k]
    return undefined
  }
  return {
    vod_id: String(pick('vod_id', 'id', 'vodId') ?? ''),
    vod_name: String(pick('vod_name', 'name', 'title', 'vodName') ?? ''),
    vod_pic: String(pick('vod_pic', 'pic', 'cover', 'img', 'vodPic') ?? ''),
    vod_remarks: String(pick('vod_remarks', 'remarks', 'note', 'remark') ?? ''),
    vod_year: String(pick('vod_year', 'year') ?? ''),
    vod_area: String(pick('vod_area', 'area') ?? ''),
    vod_lang: String(pick('vod_lang', 'lang') ?? ''),
    vod_actor: String(pick('vod_actor', 'actor') ?? ''),
    vod_director: String(pick('vod_director', 'director') ?? ''),
    vod_content: String(pick('vod_content', 'content', 'desc') ?? ''),
    vod_score: String(pick('vod_score', 'score') ?? ''),
    type_name: String(pick('type_name', 'typeName') ?? ''),
    vod_play_from: String(pick('vod_play_from', 'playFrom') ?? ''),
    vod_play_url: String(pick('vod_play_url', 'playUrl') ?? '')
  }
}

function normalizeList(data: unknown, site: Site): Vod[] {
  const d = data as { list?: unknown; data?: unknown } | unknown[] | null
  const arr = Array.isArray(d) ? d : Array.isArray(d?.list) ? d.list : Array.isArray(d?.data) ? d.data : []
  const out: Vod[] = []
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue
    const raw = rawItemToRawVod(item as Record<string, unknown>)
    if (!raw.vod_name || !raw.vod_id) continue
    const v = toVod(raw, site.id, site.name)
    if (v.pic) v.pic = normalizePicUrl(v.pic) || v.pic
    out.push(v)
  }
  return out
}

function normalizeClasses(data: unknown): { id: string; pid: string; name: string }[] {
  const d = data as { class?: unknown; classes?: unknown } | null
  const arr = Array.isArray(d) ? d : Array.isArray(d?.class) ? d.class : Array.isArray(d?.classes) ? d.classes : []
  const out: { id: string; pid: string; name: string }[] = []
  for (const c of arr) {
    if (!c || typeof c !== 'object') continue
    const o = c as Record<string, unknown>
    const id = String(o.type_id ?? o.id ?? '').trim()
    const name = String(o.type_name ?? o.name ?? '').trim()
    if (id && name) out.push({ id, pid: String(o.type_pid ?? '0'), name })
  }
  return out
}

function looksPlayableUrl(u: string): boolean {
  return DIRECT_URL.test(u) || /^(?:magnet|ed2k|thunder|ftp):/i.test(u)
}

function episodeUrl(siteId: string, flag: string, rawUrl: string): string {
  const url = rawUrl.trim()
  if (looksPlayableUrl(url)) {
    if (url.startsWith('//')) return `https:${url}`
    return url
  }
  return `mxplay://play?site=${encodeURIComponent(siteId)}&flag=${encodeURIComponent(flag)}&id=${encodeURIComponent(url)}`
}

function linesFromRaw(raw: Record<string, unknown>, siteId: string): PlayLine[] {
  const from = String(raw.vod_play_from ?? raw.playFrom ?? '')
  const playUrl = String(raw.vod_play_url ?? raw.playUrl ?? '')
  const lines = parsePlayUrl(from, playUrl)
  return lines.map((line) => ({
    name: line.name,
    episodes: line.episodes.map((ep: Episode) => ({
      name: ep.name,
      url: episodeUrl(siteId, line.name, ep.url)
    }))
  }))
}

function normalizeDetail(data: unknown, site: Site): VodDetail | null {
  const d = data as { list?: unknown } | unknown[] | null
  const first = Array.isArray(d) ? d[0] : Array.isArray(d?.list) ? d.list[0] : null
  if (!first || typeof first !== 'object') return null
  const rawObj = first as Record<string, unknown>
  const raw = rawItemToRawVod(rawObj)
  if (!raw.vod_name) raw.vod_name = String(rawObj.name ?? '')
  if (!raw.vod_id) raw.vod_id = String(rawObj.id ?? '')
  const base = toVod(raw, site.id, site.name)
  if (base.pic) base.pic = normalizePicUrl(base.pic) || base.pic
  return { ...base, lines: linesFromRaw(rawObj, site.id) }
}

/* ------------------------------------------------------------- 对外接口 */

export async function runtimeClasses(site: Site): Promise<{ id: string; pid: string; name: string }[]> {
  if (site.kind === 'catpaw') {
    const { id, path: p } = parseCatPawApi(site.api)
    const port = await ensureCatPawPort(id)
    const data = await localJsonUrl(`http://127.0.0.1:${port}${p}/home`, { filter: false }, 15000)
    return normalizeClasses(data)
  }
  const data = await callJs(site, 'home', { filter: false })
  return normalizeClasses(data)
}

export async function runtimeList(site: Site, pg: number, typeId?: string, timeout = 15000): Promise<Vod[]> {
  if (site.kind === 'catpaw') {
    const { id, path: p } = parseCatPawApi(site.api)
    const port = await ensureCatPawPort(id)
    const data = typeId
      ? await localJsonUrl(`http://127.0.0.1:${port}${p}/category`, { id: typeId, page: pg, filter: false }, timeout)
      : await localJsonUrl(`http://127.0.0.1:${port}${p}/home`, { filter: false }, timeout)
    return normalizeList(data, site)
  }
  const data = typeId
    ? await callJs(site, 'category', { tid: typeId, pg, filter: false, extend: '' })
    : await callJs(site, 'home', { filter: false })
  return normalizeList(data, site)
}

export async function runtimeSearch(site: Site, wd: string, timeout = 12000): Promise<Vod[]> {
  if (site.kind === 'catpaw') {
    const { id, path: p } = parseCatPawApi(site.api)
    const port = await ensureCatPawPort(id)
    const data = await localJsonUrl(`http://127.0.0.1:${port}${p}/search`, { wd, page: 1, quick: true }, timeout)
    return normalizeList(data, site)
  }
  const data = await callJs(site, 'search', { wd, quick: true, pg: 1 })
  return normalizeList(data, site)
}

export async function runtimeDetail(site: Site, vodId: string): Promise<VodDetail | null> {
  if (site.kind === 'catpaw') {
    const { id, path: p } = parseCatPawApi(site.api)
    const port = await ensureCatPawPort(id)
    const data = await localJsonUrl(`http://127.0.0.1:${port}${p}/detail`, { id: vodId }, 15000)
    return normalizeDetail(data, site)
  }
  const data = await callJs(site, 'detail', { id: vodId })
  return normalizeDetail(data, site)
}

export async function runtimePlay(site: Site, flag: string, id: string): Promise<string> {
  let data: unknown
  if (site.kind === 'catpaw') {
    const parsed = parseCatPawApi(site.api)
    const port = await ensureCatPawPort(parsed.id)
    data = await localJsonUrl(
      `http://127.0.0.1:${port}${parsed.path}/play`,
      { id, flag: /^\d+$/.test(flag) ? Number(flag) : flag },
      15000
    )
  } else {
    data = await callJs(site, 'play', { flag, id, flags: [] })
  }
  const d = data as { url?: string; data?: string } | string | null
  const url = typeof d === 'string' ? d : d?.url || d?.data || ''
  if (!url) throw new Error('片源没有返回播放地址')
  return url
}
