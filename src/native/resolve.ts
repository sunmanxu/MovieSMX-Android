import type { ResolveResult } from '@shared/types'
import { fetchText } from './cms'

const MEDIA_EXT = /\.(m3u8|mp4|flv|mkv|ts)$/i

/** 地址本身就是可播的媒体文件（而不是一个网页） */
export function isDirectMedia(url: string): boolean {
  try {
    const u = new URL(url)
    if (!/^https?:$/.test(u.protocol)) return false
    return MEDIA_EXT.test(u.pathname)
  } catch {
    return false
  }
}

/** 从播放页 HTML 里捞直链：先认苹果CMS 的 player_aaaa，再退回全页正则 */
function extractFromHtml(html: string): string | null {
  const unescaped = html.replace(/\\\//g, '/')

  // 经典写法：var player_aaaa={"url":"https://.../index.m3u8", ...}
  const playerMatch = /"url"\s*:\s*"([^"]+)"/i.exec(unescaped)
  if (playerMatch && isDirectMedia(playerMatch[1])) return playerMatch[1]

  // 有的站把地址写在 var url = '...' / src="..."
  const patterns = [
    /(?:var\s+)?url\s*[:=]\s*['"]([^'"]+\.(?:m3u8|mp4)[^'"]*)['"]/i,
    /src\s*=\s*["']([^"']+\.(?:m3u8|mp4)[^"']*)["']/i,
    /(https?:\/\/[^\s'"<>]+\.(?:m3u8|mp4)[^\s'"<>]*)/i
  ]
  for (const re of patterns) {
    const m = re.exec(unescaped)
    if (m && m[1]) return m[1]
  }
  return null
}

/**
 * 把「站点给的播放地址」变成能直接喂给 video 的地址。
 * 直链直接用；网页就抓一次 HTML 找直链。
 */
export async function resolvePlayUrl(
  raw: string,
  referer?: string,
  extraHeaders?: Record<string, string>
): Promise<ResolveResult> {
  if (!raw) return { ok: false, error: '播放地址为空' }
  // 脚本 / 猫源选集里存的是线路 flag + 集 id，调内置运行时换成真实地址
  if (raw.startsWith('mxplay://')) {
    try {
      const u = new URL(raw)
      const site = u.searchParams.get('site') || ''
      const flag = u.searchParams.get('flag') || ''
      const id = u.searchParams.get('id') || ''
      if (!site || !id) return { ok: false, error: '片源播放参数不完整' }
      const { resolveRuntimePlay } = await import('./service')
      const info = await resolveRuntimePlay(site, flag, id)
      const url = info?.url || ''
      const headers = info?.headers
      if (!url) return { ok: false, error: '片源没有返回播放地址' }
      // 脚本自带的 127.0.0.1 本机代理地址直接交给播放器（代理会补上游请求头）
      if (/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\//i.test(url)) {
        return { ok: true, url, direct: true, headers }
      }
      // playerContent parse=0：即使没有 .m3u8/.mp4 后缀也按直链直接播
      if (info.kind === 'python' && info.parse === 0 && /^https?:\/\//i.test(url)) {
        return { ok: true, url, direct: true, headers }
      }
      if (isDirectMedia(url)) return { ok: true, url, direct: true, headers }
      if (/^https?:\/\//i.test(url)) {
        const nested = await resolvePlayUrl(url, referer, headers)
        return nested.ok ? { ...nested, headers: nested.headers ?? headers } : nested
      }
      return { ok: true, url, direct: false, headers }
    } catch (err) {
      return { ok: false, error: (err as Error).message || '片源解析失败' }
    }
  }
  if (isDirectMedia(raw)) return { ok: true, url: raw, direct: true, headers: extraHeaders }
  try {
    const html = await fetchText(raw, referer, 15000, 1, extraHeaders)
    const found = extractFromHtml(html)
    if (!found) return { ok: false, error: '页面里没找到 m3u8/mp4 地址' }
    // 有些播放页给的是 /2024/x/index.m3u8 这种相对地址，按播放页的域名补全
    return { ok: true, url: absoluteUrl(found, raw), direct: false, headers: extraHeaders }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
}

function absoluteUrl(found: string, pageUrl: string): string {
  if (/^https?:\/\//i.test(found)) return found
  if (found.startsWith('//')) return `https:${found}`
  try {
    const base = new URL(pageUrl)
    if (found.startsWith('/')) return `${base.origin}${found}`
    return new URL(found, base.href).toString()
  } catch {
    return found
  }
}
