import type { NasEntry } from '@shared/types'
import { normalizeNasUrl } from '@shared/nasUrl'
import { JsonFile } from './store'
import { httpJson, httpPostJson, httpRequestText } from './http'

export type NasType = 'jellyfin' | 'emby' | 'plex' | 'webdav'

export interface NasConfig {
  type: NasType
  url: string
  username: string
  password: string
  /** 可直接填 API Key / Token；Jellyfin/Emby 也可用账号密码自动换 token */
  token: string
}

const DEFAULT: NasConfig = { type: 'jellyfin', url: '', username: '', password: '', token: '' }
export const nasStore = new JsonFile<NasConfig>('nas.json', DEFAULT)

const tokenCache = new Map<string, { token: string; userId: string; apiKey: boolean }>()

export async function bootNas(): Promise<void> {
  await nasStore.load(DEFAULT)
  nasStore.set({ ...DEFAULT, ...nasStore.get() })
}

export function getNasConfig(): NasConfig {
  return nasStore.get()
}

export async function setNasConfig(patch: Partial<NasConfig>): Promise<NasConfig> {
  const next = { ...nasStore.get(), ...patch }
  nasStore.set(next)
  await nasStore.flush()
  tokenCache.clear()
  return next
}

function normBase(cfg: NasConfig): string {
  return normalizeNasUrl(cfg.url, cfg.type)
}

function b64(s: string): string {
  const bytes = new TextEncoder().encode(s)
  let raw = ''
  for (let i = 0; i < bytes.length; i++) raw += String.fromCharCode(bytes[i]!)
  return btoa(raw)
}

function basic(cfg: NasConfig): Record<string, string> {
  if (!cfg.username && !cfg.password) return {}
  return { Authorization: `Basic ${b64(`${cfg.username}:${cfg.password}`)}` }
}

function nasErrMsg(e: unknown, fallback = '连接失败'): string {
  const raw = String((e as Error)?.message ?? e ?? '').trim()
  if (!raw) return fallback
  if (/timeout|timed out/i.test(raw)) return '连接超时：请检查 NAS 地址、端口和网络'
  if (/failed to connect|connection refused|ECONNREFUSED/i.test(raw)) return '连不上 NAS：连接被拒绝，请检查地址和端口'
  if (/unable to resolve host|unknown host|no address associated/i.test(raw)) return '找不到 NAS 主机：请检查服务器地址'
  if (/CLEARTEXT/i.test(raw)) return '系统阻止了明文 HTTP 连接，请检查网络配置或改用 HTTPS'
  return raw
}

interface DavRoot {
  origin: string
  basePath: string
  rootUrl: string
}

function davRoot(cfg: NasConfig): DavRoot {
  const u = new URL(normBase(cfg) + '/')
  const rawPath = u.pathname.replace(/\/+$/, '')
  let basePath = rawPath
  try {
    basePath = decodeURIComponent(rawPath)
  } catch {
    /* keep raw */
  }
  return { origin: u.origin, basePath, rootUrl: `${u.origin}${rawPath}/` }
}

/** 把组件传入的 path 统一成相对 WebDAV 根目录的未编码路径（兼容旧的 /basePath/xxx 写法） */
function davRelPath(path: string, basePath: string): string {
  let raw = String(path || '').trim()
  if (!raw) return ''
  if (/^https?:\/\//i.test(raw)) {
    try {
      raw = new URL(raw).pathname
    } catch {
      /* ignore */
    }
  }
  try {
    raw = decodeURIComponent(raw)
  } catch {
    /* ignore */
  }
  raw = raw.replace(/^\/+|\/+$/g, '')
  const bp = basePath.replace(/^\/+|\/+$/g, '')
  if (bp) {
    if (raw === bp) return ''
    if (raw.startsWith(`${bp}/`)) raw = raw.slice(bp.length + 1)
  }
  return raw
}

function davEncodePath(rel: string): string {
  return rel
    .split('/')
    .filter(Boolean)
    .map((s) => encodeURIComponent(s))
    .join('/')
}

function davUrl(cfg: NasConfig, path: string, dir = false): string {
  const { basePath, rootUrl } = davRoot(cfg)
  const rel = davRelPath(path, basePath)
  let url = rel ? `${rootUrl}${davEncodePath(rel)}` : rootUrl
  if (dir && !url.endsWith('/')) url += '/'
  return url
}

function davStatusError(status: number): Error {
  if (status === 401) return new Error('WebDAV 账号或密码不对')
  if (status === 403) return new Error('WebDAV 拒绝访问（HTTP 403），请检查账号权限')
  if (status === 404) return new Error('WebDAV 路径不存在（HTTP 404），请检查服务器地址')
  if (status === 405) return new Error('该地址不支持 WebDAV（HTTP 405）')
  return new Error(`WebDAV 请求失败（HTTP ${status}）`)
}

async function ensureJellyfin(cfg: NasConfig): Promise<{ token: string; userId: string; apiKey: boolean }> {
  const base = normBase(cfg)
  const key = `${base}|${cfg.username}|${cfg.token}`
  const hit = tokenCache.get(key)
  if (hit) return hit
  const given = cfg.token.trim()
  if (given) {
    // 既可能是 API Key，也可能是登录后的 AccessToken；先试 /Users 拿用户 id
    try {
      const users = await httpJson<any[]>(`${base}/Users`, {
        headers: { 'X-Emby-Token': given, Accept: 'application/json' },
        timeout: 12000
      })
      const uid = Array.isArray(users) ? String(users[0]?.Id ?? '') : ''
      if (uid) {
        const out = { token: given, userId: uid, apiKey: true }
        tokenCache.set(key, out)
        return out
      }
    } catch {
      /* 可能不是 API Key，继续走账号密码 */
    }
  }
  if (cfg.username && cfg.password) {
    const authHeader = `MediaBrowser Client="MovieSMX", Device="Android", DeviceId="moviesmx-unified", Version="1.0"${given ? `, Token="${given}"` : ''}`
    const res = await httpPostJson<any>(
      `${base}/Users/AuthenticateByName`,
      { Username: cfg.username, Pw: cfg.password },
      {
        timeout: 15000,
        headers: { 'X-Emby-Authorization': authHeader, Accept: 'application/json' }
      }
    )
    const token = String(res?.AccessToken ?? '')
    const userId = String(res?.User?.Id ?? '')
    if (!token || !userId) throw new Error('登录失败：没有拿到 AccessToken')
    const out = { token, userId, apiKey: false }
    tokenCache.set(key, out)
    return out
  }
  throw new Error('请填写 API Key（或账号密码）')
}

async function testNas(cfg: NasConfig): Promise<{ ok: boolean; message: string }> {
  const base = normBase(cfg)
  if (!base) return { ok: false, message: '请先填写服务器地址' }
  try {
    if (cfg.type === 'jellyfin' || cfg.type === 'emby') {
      const info = await ensureJellyfin(cfg)
      const name = cfg.type === 'jellyfin' ? 'Jellyfin' : 'Emby'
      return { ok: true, message: `连接成功：${name} 用户 ${info.userId}` }
    }
    if (cfg.type === 'plex') {
      const token = cfg.token.trim()
      if (!token) return { ok: false, message: '请填写 Plex Token' }
      const r = await httpRequestText(`${base}/library/sections?X-Plex-Token=${encodeURIComponent(token)}`, 'GET', {
        timeout: 12000,
        headers: { Accept: 'application/xml' }
      })
      if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`)
      const doc = new DOMParser().parseFromString(r.text, 'text/xml')
      return { ok: true, message: `连接成功：${doc.querySelectorAll('Directory').length} 个媒体库` }
    }
    // WebDAV
    const r = await httpRequestText(davUrl(cfg, '', true), 'PROPFIND', {
      timeout: 12000,
      headers: {
        Depth: '1',
        'Content-Type': 'application/xml; charset=utf-8',
        Accept: 'application/xml,text/xml,*/*',
        ...basic(cfg)
      },
      body: `<?xml version="1.0" encoding="utf-8"?><propfind xmlns="DAV:"><prop><resourcetype/></prop></propfind>`
    })
    if (r.status < 200 || r.status >= 300) throw davStatusError(r.status)
    return { ok: true, message: 'WebDAV 连接成功' }
  } catch (e) {
    return { ok: false, message: nasErrMsg(e) }
  }
}

async function listJellyfin(cfg: NasConfig, parentId: string): Promise<NasEntry[]> {
  const info = await ensureJellyfin(cfg)
  const base = normBase(cfg)
  const q = new URLSearchParams({
    ParentId: parentId,
    Recursive: 'false',
    IncludeItemTypes: 'Movie,Series,Season,Episode,BoxSet,Folder',
    Fields: 'ProductionYear',
    SortBy: 'SortName',
    SortOrder: 'Ascending'
  })
  if (!parentId) q.delete('ParentId')
  const data = await httpJson<any>(
    `${base}/Users/${encodeURIComponent(info.userId)}/Items?${q.toString()}`,
    {
      timeout: 15000,
      headers: { 'X-Emby-Token': info.token, Accept: 'application/json' }
    }
  )
  const arr: any[] = Array.isArray(data?.Items) ? data.Items : []
  return arr.map((it) => {
    const type = String(it?.Type || '')
    const playable = (type === 'Movie' || type === 'Episode') && it?.Id
    const id = String(it?.Id || '')
    const entry: NasEntry = {
      name: String(it?.Name || '未命名'),
      path: id,
      isDir: !playable
    }
    if (playable) {
      entry.playUrl = `${base}/Videos/${encodeURIComponent(id)}/stream?static=true&api_key=${encodeURIComponent(info.token)}`
      entry.size = Number(it?.Size ?? 0) || undefined
    }
    return entry
  })
}

function xmlEntries(xml: string): Element[] {
  try {
    const doc = new DOMParser().parseFromString(xml, 'text/xml')
    return Array.from(doc.getElementsByTagName('*'))
  } catch {
    return []
  }
}


async function listPlex(cfg: NasConfig, path: string): Promise<NasEntry[]> {
  const base = normBase(cfg)
  const token = cfg.token.trim()
  if (!token) throw new Error('请填写 Plex Token')
  const q = `X-Plex-Token=${encodeURIComponent(token)}`
  if (!path) {
    const r = await httpRequestText(`${base}/library/sections?${q}`, 'GET', { timeout: 12000 })
    if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`)
    const els = xmlEntries(r.text).filter((e) => (e.localName || e.tagName) === 'Directory')
    return els.map((e) => ({
      name: String(e.getAttribute('title') || '媒体库'),
      path: `sec:${e.getAttribute('key') || ''}`,
      isDir: true
    }))
  }
  if (path.startsWith('sec:')) {
    const key = path.slice(4)
    const r = await httpRequestText(`${base}/library/sections/${encodeURIComponent(key)}/all?${q}`, 'GET', { timeout: 15000 })
    if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`)
    return plexListFromEls(xmlEntries(r.text))
  }
  if (path.startsWith('kids:')) {
    const id = path.slice(5)
    const r = await httpRequestText(`${base}/library/metadata/${encodeURIComponent(id)}/children?${q}`, 'GET', { timeout: 15000 })
    if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`)
    return plexListFromEls(xmlEntries(r.text), id)
  }
  if (path.startsWith('item:')) {
    const id = path.slice(5)
    const r = await httpRequestText(`${base}/library/metadata/${encodeURIComponent(id)}?${q}`, 'GET', { timeout: 15000 })
    if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`)
    const parts = xmlEntries(r.text).filter((e) => (e.localName || e.tagName) === 'Part')
    const title = xmlEntries(r.text).find((e) => ['Video', 'Directory'].includes(e.localName || e.tagName))?.getAttribute('title') || '播放'
    return parts
      .map((p, i) => {
        const pk = p.getAttribute('key') || ''
        if (!pk) return null
        return {
          name: parts.length > 1 ? `${title} · 播放源 ${i + 1}` : title,
          path: '',
          isDir: false,
          size: Number(p.getAttribute('size') ?? 0) || undefined,
          playUrl: `${base}${pk}?download=1&${q}`
        } as NasEntry
      })
      .filter(Boolean) as NasEntry[]
  }
  return []
}

function plexListFromEls(els: Element[], parentId = ''): NasEntry[] {
  const seen = new Set<string>()
  const out: NasEntry[] = []
  for (const e of els) {
    const tag = e.localName || e.tagName
    if (tag !== 'Video' && tag !== 'Directory') continue
    const type = String(e.getAttribute('type') || '')
    const rk = String(e.getAttribute('ratingKey') || '')
    if (!rk || seen.has(rk)) continue
    seen.add(rk)
    const playable = tag === 'Video' && (type === 'movie' || type === 'episode')
    const leaf = tag === 'Directory' && type === 'movie'
    void parentId
    out.push({
      name: String(e.getAttribute('title') || '未命名'),
      path: playable || leaf ? `item:${rk}` : `kids:${rk}`,
      isDir: !(playable || leaf)
    })
  }
  return out
}

async function listWebdav(cfg: NasConfig, path: string): Promise<NasEntry[]> {
  const { basePath, rootUrl } = davRoot(cfg)
  const url = davUrl(cfg, path, true)
  const r = await httpRequestText(url, 'PROPFIND', {
    timeout: 15000,
    headers: {
      Depth: '1',
      'Content-Type': 'application/xml; charset=utf-8',
      Accept: 'application/xml,text/xml,*/*',
      ...basic(cfg)
    },
    body: `<?xml version="1.0" encoding="utf-8"?><propfind xmlns="DAV:"><prop><displayname/><resourcetype/><getcontentlength/><getcontenttype/></prop></propfind>`
  })
  if (r.status < 200 || r.status >= 300) throw davStatusError(r.status)
  const doc = new DOMParser().parseFromString(r.text, 'text/xml')
  const resps = Array.from(doc.getElementsByTagName('*')).filter((e) => (e.localName || e.tagName) === 'response')
  const bp = basePath.replace(/^\/+|\/+$/g, '')
  const curRel = davRelPath(path, basePath)
  const out: NasEntry[] = []
  for (const el of resps) {
    const kids = Array.from(el.getElementsByTagName('*'))
    const hrefEl = kids.find((e) => (e.localName || e.tagName) === 'href')
    const href = hrefEl?.textContent?.trim() || ''
    if (!href) continue
    let rel = ''
    try {
      rel = decodeURIComponent(new URL(href, rootUrl).pathname)
    } catch {
      rel = href
    }
    rel = rel.replace(/^\/+|\/+$/g, '')
    if (bp) {
      if (rel === bp) continue
      if (rel.startsWith(`${bp}/`)) rel = rel.slice(bp.length + 1)
    }
    const finalPath = rel
    // 跳过当前目录自身（WebDAV Depth:1 会把请求目录也返回一条）
    if (!finalPath || finalPath === curRel) continue
    const isDir = kids.some((e) => (e.localName || e.tagName) === 'collection')
    const nameEl = kids.find((e) => (e.localName || e.tagName) === 'displayname')
    const name = nameEl?.textContent?.trim() || finalPath.split('/').pop() || '未命名'
    const sizeEl = kids.find((e) => (e.localName || e.tagName) === 'getcontentlength')
    const size = Number(sizeEl?.textContent || 0) || undefined
    const playable = !isDir && /\.(mp4|mkv|webm|m3u8|mov|avi|flv|ts)$/i.test(name)
    let playUrl: string | undefined
    if (playable) {
      try {
        const u = new URL(davUrl(cfg, finalPath, false))
        if (cfg.username || cfg.password) {
          u.username = cfg.username
          u.password = cfg.password
        }
        playUrl = u.toString()
      } catch {
        playUrl = davUrl(cfg, finalPath, false)
      }
    }
    out.push({ name: name || '未命名', path: davEncodePath(finalPath), isDir, size, playUrl })
  }
  return out
}

export function nasList(cfg: NasConfig, path: string): Promise<NasEntry[]> {
  if (cfg.type === 'jellyfin' || cfg.type === 'emby') return listJellyfin(cfg, path)
  if (cfg.type === 'plex') return listPlex(cfg, path)
  return listWebdav(cfg, path)
}

export { testNas }