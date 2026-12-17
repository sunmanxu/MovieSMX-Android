import type { NasEntry } from '@shared/types'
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

function normBase(url: string): string {
  return String(url || '').trim().replace(/\/+$/, '')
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

async function ensureJellyfin(cfg: NasConfig): Promise<{ token: string; userId: string; apiKey: boolean }> {
  const base = normBase(cfg.url)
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
  const base = normBase(cfg.url)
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
    const r = await httpRequestText(base + '/', 'PROPFIND', {
      timeout: 12000,
      headers: { Depth: '1', ...basic(cfg) },
      body: `<?xml version="1.0" encoding="utf-8"?><propfind xmlns="DAV:"><prop><resourcetype/></prop></propfind>`
    })
    if (r.status === 401 || r.status === 403) throw new Error('账号或密码不对')
    if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`)
    return { ok: true, message: 'WebDAV 连接成功' }
  } catch (e) {
    return { ok: false, message: (e as Error)?.message || '连接失败' }
  }
}

async function listJellyfin(cfg: NasConfig, parentId: string): Promise<NasEntry[]> {
  const info = await ensureJellyfin(cfg)
  const base = normBase(cfg.url)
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
  const base = normBase(cfg.url)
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
  const base = normBase(cfg.url)
  const url = base + (path ? (path.startsWith('/') ? path : `/${path}`) : '/')
  const r = await httpRequestText(url, 'PROPFIND', {
    timeout: 15000,
    headers: { Depth: '1', ...basic(cfg) },
    body: `<?xml version="1.0" encoding="utf-8"?><propfind xmlns="DAV:"><prop><displayname/><resourcetype/><getcontentlength/><getcontenttype/></prop></propfind>`
  })
  if (r.status === 401 || r.status === 403) throw new Error('WebDAV 账号或密码不对')
  if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`)
  const doc = new DOMParser().parseFromString(r.text, 'text/xml')
  const resps = Array.from(doc.getElementsByTagName('*')).filter((e) => (e.localName || e.tagName) === 'response')
  const basePath = new URL(base + '/').pathname.replace(/\/+$/, '')
  const out: NasEntry[] = []
  for (const el of resps) {
    const hrefEl = Array.from(el.getElementsByTagName('*')).find((e) => (e.localName || e.tagName) === 'href')
    const href = hrefEl?.textContent?.trim() || ''
    if (!href) continue
    let rel = ''
    try {
      rel = decodeURIComponent(new URL(href, base + '/').pathname)
    } catch {
      rel = href
    }
    if (rel.replace(/\/+$/, '') === basePath) continue
    const clean = rel.replace(/^\/+/, '').replace(/\/+$/, '')
    const isDir =
      Array.from(el.getElementsByTagName('*')).some((e) => (e.localName || e.tagName) === 'collection')
    const nameEl = Array.from(el.getElementsByTagName('*')).find((e) => (e.localName || e.tagName) === 'displayname')
    let name = nameEl?.textContent?.trim() || decodeURIComponent(clean.split('/').pop() || '')
    // 有的服务目录 href 不带尾斜杠
    const seg = clean.startsWith(basePath.replace(/^\/+/, '')) ? clean.slice(basePath.replace(/^\/+/, '').length) : clean
    const finalPath = seg ? `${basePath}/${seg}` : rel
    const sizeEl = Array.from(el.getElementsByTagName('*')).find((e) => (e.localName || e.tagName) === 'getcontentlength')
    const size = Number(sizeEl?.textContent || 0) || undefined
    const playable = !isDir && /\.(mp4|mkv|webm|m3u8|mov|avi|flv|ts)$/i.test(name)
    let playUrl: string | undefined
    if (playable) {
      try {
        const u = new URL(finalPath.replace(/^\/+/, ''), base + '/')
        if (cfg.username || cfg.password) {
          u.username = encodeURIComponent(cfg.username)
          u.password = encodeURIComponent(cfg.password)
        }
        playUrl = u.toString()
      } catch {
        playUrl = `${base}${finalPath}`
      }
    }
    out.push({ name: name || '未命名', path: finalPath, isDir, size, playUrl })
  }
  return out
}

export function nasList(cfg: NasConfig, path: string): Promise<NasEntry[]> {
  if (cfg.type === 'jellyfin' || cfg.type === 'emby') return listJellyfin(cfg, path)
  if (cfg.type === 'plex') return listPlex(cfg, path)
  return listWebdav(cfg, path)
}

export { testNas }