import { Capacitor, registerPlugin } from '@capacitor/core'
import type { Episode, PlayLine, Site, Vod, VodDetail } from '@shared/types'
import { fetchText, normalizePicUrl, parsePlayUrl, toVod, type RawVod } from './cms'
import { httpBytes, httpPostJson, httpText } from './http'
import { loadSubRaw } from './subtext'
import { isBlockedCatPawSite } from './catPawPolicy'
import { callPythonSpider } from './pythonRuntime'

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

export async function callRuntime<T>(route: string, body: unknown, timeout = 36000): Promise<T> {
  await waitRuntime()
  const res = await httpPostJson<{ ok: boolean; data?: T; error?: string }>(`${RUNTIME_BASE}/${route}`, body, {
    timeout
  })
  if (!res || !res.ok) throw new Error(res?.error || '脚本运行时调用失败')
  return res.data as T
}

/* ----------------------------------------------------------- Java Spider */

interface SpiderHostApi {
  status(): Promise<{ ok: boolean; path?: string; version?: string; error?: string }>
  start(o: { id: string; signature: string; configJson: string }): Promise<{ port: number }>
}

const SpiderHost = registerPlugin<SpiderHostApi>('SpiderHost')
const isNative = Capacitor.isNativePlatform()

export interface JavaRuntimeStatus {
  ok: boolean
  path?: string
  version?: string
  error?: string
}

export async function javaSpiderStatus(): Promise<JavaRuntimeStatus> {
  if (!isNative) return { ok: false, error: 'Java Spider 仅在安卓端内置运行' }
  try {
    const r = await SpiderHost.status()
    return r && typeof r === 'object' ? r : { ok: false, error: 'Java Spider 运行时没有响应' }
  } catch (err) {
    return { ok: false, error: (err as Error).message || '当前客户端缺少 Java Spider 运行时组件' }
  }
}

interface SpiderRuntimeEntry {
  signature: string
  port: number
  sites: { key?: string; name?: string; api?: string }[]
  ready: Promise<SpiderRuntimeEntry>
}

const spiderEntries = new Map<string, SpiderRuntimeEntry>()

function spiderCfgOf(site: Site): { id: string; signature: string; config: { spider: string; sites: Record<string, unknown>[] }; key: string } {
  const key = String(site.runtimeKey || site.api.replace(/^csp_/i, '') || site.id).trim()
  const item: Record<string, unknown> = { key, name: site.name || key, api: site.api, type: 3 }
  if (site.ext) {
    try {
      item.ext = JSON.parse(site.ext)
    } catch {
      item.ext = site.ext
    }
  }
  if (site.jar) item.jar = site.jar
  const config = { spider: site.spider || site.jar || '', sites: [item] }
  const id = hashText(`${site.configUrl || ''}|${site.spider || site.jar || site.id}`)
  const signature = hashText(JSON.stringify(config))
  return { id, signature, config, key }
}

function localJson(port: number, route: string, body?: unknown, timeout = 20000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const url = `http://127.0.0.1:${port}${route}`
    ;(async () => {
      try {
        const text = body === undefined
          ? await httpText(url, { timeout, retries: 0 })
          : JSON.stringify(await httpPostJson<unknown>(url, body, { timeout, retries: 0 }))
        let result: Record<string, unknown>
        try {
          result = JSON.parse(text) as Record<string, unknown>
        } catch {
          reject(new Error('Java Spider 返回的不是 JSON'))
          return
        }
        if (result.code === -1 || result.code === '-1') {
          reject(new Error(String(result.msg || result.message || 'Java Spider 接口返回失败')))
          return
        }
        resolve(result)
      } catch (err) {
        reject(err)
      }
    })()
  })
}

async function ensureSpiderEntry(site: Site): Promise<{ entry: SpiderRuntimeEntry; key: string }> {
  const cfg = spiderCfgOf(site)
  const existing = spiderEntries.get(cfg.id)
  if (existing && existing.signature === cfg.signature) {
    if (existing.port > 0) return { entry: existing, key: cfg.key }
    // 同一份配置正在启动中：复用这一次启动，避免并发请求重复拉起多个 ApiServer 互相抢同一数据目录
    const entry = await existing.ready
    return { entry, key: cfg.key }
  }
  const created: SpiderRuntimeEntry = {
    signature: cfg.signature,
    port: 0,
    sites: [],
    ready: Promise.resolve(null as unknown as SpiderRuntimeEntry)
  }
  const start = (async (): Promise<SpiderRuntimeEntry> => {
    const status = await javaSpiderStatus()
    if (!status.ok) throw new Error(status.error || 'Java Spider 运行时未就绪')
    const started = await SpiderHost.start({
      id: cfg.id,
      signature: cfg.signature,
      configJson: JSON.stringify(cfg.config)
    })
    const port = Number(started?.port || 0)
    if (!port) throw new Error('Java Spider 没有返回监听端口')
    created.port = port
    const until = Date.now() + 60000
    while (Date.now() < until) {
      try {
        const health = await localJson(port, '/api/health', undefined, 1800)
        if (health.ok === true) {
          try {
            const res = await localJson(port, '/api/sites?includePending=1', undefined, 5000)
            const list = Array.isArray(res) ? res : (res.sites as unknown[] | undefined) || []
            created.sites = list as { key?: string; name?: string; api?: string }[]
          } catch {
            /* 有些版本没有 sites 列表接口，按 runtimeKey 直接调用 */
          }
          return created
        }
      } catch {
        /* 首次加载 jar 较慢，继续等 */
      }
      await new Promise((r) => setTimeout(r, 400))
    }
    spiderEntries.delete(cfg.id)
    throw new Error('Java Spider 初始化超时，请稍后重试')
  })()
  created.ready = start
  spiderEntries.set(cfg.id, created)
  try {
    const entry = await start
    return { entry, key: cfg.key }
  } catch (err) {
    spiderEntries.delete(cfg.id)
    throw err
  }
}

export async function spiderRequest(
  site: Site,
  action: 'home' | 'category' | 'search' | 'detail' | 'play',
  body: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  if (site.kind !== 'jar') throw new Error('不是 Java Spider 站点')
  const { entry, key: cfgKey } = await ensureSpiderEntry(site)
  const runtimeSite =
    entry.sites.find((s) => s.key === cfgKey) ||
    entry.sites.find((s) => s.api === site.api && s.name === site.name) ||
    entry.sites.find((s) => s.api === site.api)
  const key = runtimeSite?.key || cfgKey || site.api.replace(/^csp_/i, '')
  const result = await localJson(entry.port, `/api/${encodeURIComponent(key)}/${action}`, body, action === 'search' ? 20000 : 30000)
  if (result.code !== undefined && result.code !== null && result.code !== '' && result.code !== 1 && result.code !== 0) {
    const msg = result.msg || result.message
    if (msg && String(msg).trim()) throw new Error(String(msg))
  }
  return result
}

export function spiderRuntimeSummary(): { entries: number; ports: number[] } {
  return {
    entries: spiderEntries.size,
    ports: [...spiderEntries.values()].map((e) => e.port).filter(Boolean)
  }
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
    const site = {
      id: `cat_${id}_${hashText(idPart)}`,
      name: (s.name || key || '猫源站点').trim(),
      api: `catpaw://${id}${path}`,
      kind: 'catpaw' as const,
      syncedAt: stamp
    }
    out.push({ ...site, enabled: !isBlockedCatPawSite(site) })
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
  if (site.kind === 'python') {
    const data = await callPythonSpider(site, 'home', { filter: false })
    return normalizeClasses(data)
  }
  if (site.kind === 'jar') {
    const data = await spiderRequest(site, 'home', {})
    return normalizeClasses(data)
  }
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
  if (site.kind === 'python') {
    const data = typeId
      ? await callPythonSpider(site, 'category', { tid: typeId, pg: String(pg), filter: false, extend: '' })
      : await callPythonSpider(site, 'home', { filter: false })
    return normalizeList(data, site)
  }
  if (site.kind === 'jar') {
    const data = typeId
      ? await spiderRequest(site, 'category', { id: typeId, page: pg, filters: {} })
      : await spiderRequest(site, 'home', {})
    return normalizeList(data, site)
  }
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
  if (site.kind === 'python') {
    const data = await callPythonSpider(site, 'search', { wd, quick: true, pg: '1' })
    return normalizeList(data, site)
  }
  if (site.kind === 'jar') {
    const data = await spiderRequest(site, 'search', { wd, pg: '1', quick: false })
    return normalizeList(data, site)
  }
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
  let data: unknown
  if (site.kind === 'python') {
    data = await callPythonSpider(site, 'detail', { id: vodId })
  } else if (site.kind === 'jar') {
    data = await spiderRequest(site, 'detail', { id: vodId })
  } else if (site.kind === 'catpaw') {
    const { id, path: p } = parseCatPawApi(site.api)
    const port = await ensureCatPawPort(id)
    data = await localJsonUrl(`http://127.0.0.1:${port}${p}/detail`, { id: vodId }, 15000)
  } else {
    data = await callJs(site, 'detail', { id: vodId })
  }
  const detail = normalizeDetail(data, site)
  // 有的脚本（如 4K 聚合 Python 源）详情返回的 vod_id 会剥掉内部前缀（k4:88022 → 88022），
  // 详情/播放后续仍要用列表里的原始 ID 调 detailContent/playerContent，这里必须保留请求 ID。
  if (detail && vodId) detail.vodId = vodId
  return detail
}

export interface RuntimePlayInfo {
  url: string
  parse: number
  headers?: Record<string, string>
  kind: Site['kind']
}

function parseHeaderMap(raw: unknown): Record<string, string> | undefined {
  let obj: unknown = raw
  if (typeof raw === 'string') {
    const text = raw.trim()
    if (!text) return undefined
    if (!text.startsWith('{')) return undefined
    try {
      obj = JSON.parse(text)
    } catch {
      return undefined
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = k.trim()
    if (!key || v === undefined || v === null) continue
    const val = String(v).replace(/[\r\n]+/g, ' ').trim()
    if (val) out[key] = val
  }
  return Object.keys(out).length ? out : undefined
}

function playInfoFromRaw(site: Site, data: unknown): RuntimePlayInfo {
  const d =
    data && typeof data === 'object'
      ? (data as {
          url?: unknown
          data?: unknown
          playUrl?: unknown
          parse?: unknown
          header?: unknown
          headers?: unknown
        })
      : null
  const url = typeof data === 'string' ? data : String(d?.url || d?.playUrl || d?.data || '').trim()
  if (!url) throw new Error('Python 片源没有返回播放地址')
  const parseRaw = d?.parse
  const parse = parseRaw === undefined || parseRaw === null || parseRaw === '' ? 0 : Number(parseRaw) || 0
  const h1 = parseHeaderMap(d?.header)
  const h2 = parseHeaderMap(d?.headers)
  const headers = h1 || h2 ? { ...(h1 ?? {}), ...(h2 ?? {}) } : undefined
  return { url, parse, headers, kind: site.kind }
}

export async function runtimePlay(site: Site, flag: string, id: string): Promise<RuntimePlayInfo> {
  if (site.kind === 'python') {
    const data = await callPythonSpider(site, 'play', { flag, id, flags: '' })
    return playInfoFromRaw(site, data)
  }
  let data: unknown
  if (site.kind === 'jar') {
    data = await spiderRequest(site, 'play', { flag, id })
  } else if (site.kind === 'catpaw') {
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
  return { url, parse: 0, kind: site.kind }
}
