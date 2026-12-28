export type NasUrlType = 'jellyfin' | 'emby' | 'plex' | 'webdav'

export const NAS_DEFAULT_PORTS: Record<NasUrlType, string> = {
  jellyfin: '8096',
  emby: '8096',
  plex: '32400',
  webdav: ''
}

export function defaultNasPort(type: NasUrlType): string {
  return NAS_DEFAULT_PORTS[type] ?? ''
}

export function cleanNasPort(value: string): string {
  const digits = String(value ?? '')
    .trim()
    .replace(/^:/, '')
    .replace(/\D/g, '')
  if (!digits) return ''
  const n = Number(digits)
  return n >= 1 && n <= 65535 ? String(n) : ''
}

function ensureScheme(raw: string): string {
  const s = String(raw ?? '').trim()
  if (!s) return ''
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return s
  if (s.startsWith('//')) return `http:${s}`
  return `http://${s}`
}

interface ParsedAddress {
  u: URL
  /** 用户是否显式写了 http:// 或 https:// */
  scheme: string
  /** 地址文本里自己带的端口（例如粘贴了 http://ip:8920） */
  explicitPort: string
}

function parseAddress(raw: string): ParsedAddress | null {
  const withScheme = ensureScheme(raw)
  if (!withScheme) return null
  try {
    const u = new URL(withScheme)
    const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(String(raw ?? '').trim())
      ? u.protocol.replace(/:$/, '').toLowerCase()
      : ''
    const afterScheme = withScheme.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#]/)[0] || ''
    const authority = afterScheme.includes('@')
      ? afterScheme.slice(afterScheme.lastIndexOf('@') + 1)
      : afterScheme
    const portMatch = authority.match(/:(\d+)$/)
    return { u, scheme, explicitPort: portMatch?.[1] ?? '' }
  } catch {
    return null
  }
}

function baseFromUrl(u: URL, port: string): string {
  const clean = cleanNasPort(port)
  const pathname = u.pathname.replace(/\/+$/, '')
  // 用 URL 自身归一化：443/https、80/http 这类协议默认端口会自动省略，自定义端口会保留
  u.port = clean
  return `${u.origin}${pathname}`
}

/**
 * 运行时规范化 NAS 地址：补协议、去掉尾部斜杠。
 * 如果用户只填了 IP / 主机名（没写协议也没写端口），自动补该类型的默认端口（Emby/Jellyfin 8096、Plex 32400）。
 * 已经显式带 http:// 或 https:// 的地址保持原协议默认端口，避免破坏反代域名。
 */
export function normalizeNasUrl(raw: string, type?: NasUrlType): string {
  const s = String(raw ?? '').trim()
  if (!s) return ''
  const parsed = parseAddress(s)
  if (!parsed) return s.replace(/\/+$/, '')
  let port = parsed.explicitPort
  if (!port && !parsed.scheme) port = type ? defaultNasPort(type) : ''
  return baseFromUrl(parsed.u, port)
}

/**
 * 把整条配置 URL 拆成“服务器地址（不含端口）”和“端口”，用于设置界面回显。
 * 空地址时端口给该类型的默认值（Emby/Jellyfin 8096、Plex 32400），
 * 老配置里已有 http/https 但没写端口的，按协议默认 80/443 回显，避免保存时被偷偷改端口。
 */
export function splitNasAddress(raw: string, type: NasUrlType): { address: string; port: string } {
  const s = String(raw ?? '').trim()
  const fallbackPort = defaultNasPort(type)
  if (!s) return { address: '', port: fallbackPort }
  const parsed = parseAddress(s)
  if (!parsed) return { address: s.replace(/\/+$/, ''), port: fallbackPort }
  let port = parsed.explicitPort
  if (!port) {
    if (!parsed.scheme) port = fallbackPort
    else port = parsed.u.protocol === 'https:' ? '443' : '80'
  }
  const u = parsed.u
  const pathname = u.pathname.replace(/\/+$/, '')
  return {
    address: `${u.protocol}//${u.hostname}${pathname}`,
    port: cleanNasPort(port) || fallbackPort
  }
}

/**
 * 把设置界面的“服务器地址 + 端口”拼回完整 URL。
 * 端口输入框优先；但当地址框里刚粘贴了带端口的完整地址、而端口框还停留在默认值时，以地址里的端口为准。
 */
export function composeNasUrl(address: string, port: string, type?: NasUrlType): string {
  const rawAddress = String(address ?? '').trim()
  if (!rawAddress) return ''
  const parsed = parseAddress(rawAddress)
  if (!parsed) return rawAddress.replace(/\/+$/, '')
  const clean = cleanNasPort(port)
  const fallback = type ? defaultNasPort(type) : ''
  let chosen = clean
  if (parsed.explicitPort && (!clean || (fallback && clean === fallback))) {
    chosen = parsed.explicitPort
  }
  if (!chosen && !parsed.explicitPort && !parsed.scheme) chosen = fallback
  return baseFromUrl(parsed.u, chosen)
}