/**
 * 播放前预检。
 *
 * 各采集站背后的播放 CDN 会按出口 IP 封区域，同一个站不同片子可能挂在不同域名上，
 * 有的通、有的直接 403。等播放器自己报错要十几秒，用户对着黑屏。
 *
 * 预检分三步，一步步往下探：
 *   1. 拉播放列表（m3u8）
 *   2. 如果是 master 列表，再拉第一个子列表
 *   3. 从子列表里取第一个分片，试拉前 16KB
 * 三步都通才算「这条线路能播」，403 / 连接重置就记下这个域名，下次直接跳过。
 */
import { httpBuffer, httpText } from './http'

const BAD_KEY = 'moviesmx:bad-cdn'
/** 域名黑名单有效期：过了就再试一次，免得 CDN 换了策略还一直被记着 */
const BAD_TTL = 12 * 3600_000

type BadMap = Record<string, number>

function loadBad(): BadMap {
  try {
    const raw = localStorage.getItem(BAD_KEY)
    if (!raw) return {}
    const data = JSON.parse(raw) as BadMap
    const now = Date.now()
    const clean: BadMap = {}
    for (const [host, at] of Object.entries(data)) {
      if (typeof at === 'number' && now - at < BAD_TTL) clean[host] = at
    }
    return clean
  } catch {
    return {}
  }
}

function saveBad(map: BadMap): void {
  try {
    localStorage.setItem(BAD_KEY, JSON.stringify(map))
  } catch {
    /* 存不进去只影响跳过速度 */
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

export function isBadCdn(url: string): boolean {
  const host = hostOf(url)
  return Boolean(host && loadBad()[host])
}

function markBad(url: string): void {
  const host = hostOf(url)
  if (!host) return
  const map = loadBad()
  map[host] = Date.now()
  saveBad(map)
}

/** 被封的典型回应：403、连接被重置、读不到数据 */
function looksBlocked(msg: string): boolean {
  return /HTTP 40[13]|403|reset|unexpected end of stream|ECONNRESET|Failed to fetch/i.test(msg)
}

function absUrl(base: string, rel: string): string {
  try {
    return new URL(rel, base).toString()
  } catch {
    return rel
  }
}

/** m3u8 里第一条不是注释的地址（子列表或分片） */
function firstUri(txt: string): string | undefined {
  return txt
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#'))
}

export interface CheckResult {
  ok: boolean
  error?: string
  /** 是被 CDN 按区域拒了，而不是片源本身有问题 */
  blocked?: boolean
  /** 拉播放列表 + 首分片的网络耗时（毫秒） */
  ms?: number
}

export async function checkMedia(
  url: string,
  referer?: string,
  headers?: Record<string, string>
): Promise<CheckResult> {
  if (!/^https?:\/\//i.test(url)) return { ok: true, ms: 0 }
  if (isBadCdn(url)) return { ok: false, error: '这个域名在本机被封了', blocked: true, ms: 0 }
  const t0 = Date.now()
  try {
    let base = url
    let txt = ''
    if (/\.m3u8?(?:$|[?#])/i.test(url)) {
      txt = await httpText(base, { timeout: 7000, referer, headers, retries: 0 })
      if (!/#EXTM3U/i.test(txt)) return { ok: false, error: '返回的不是播放列表', ms: Date.now() - t0 }
    } else {
      // 直链 mp4 等大文件（常见于 TVBox python 源 parse=0 直出，地址往往没有扩展名）：
      // 只 Range 试拉前 64KB 判断，避免把整部视频当文本下载。
      const buf = await httpBuffer(url, {
        timeout: 9000,
        referer,
        headers: { ...(headers ?? {}), Range: 'bytes=0-65535' }
      })
      if (!buf || buf.byteLength === 0) return { ok: false, error: '直链没有返回数据', ms: Date.now() - t0 }
      const head = new TextDecoder('utf-8')
        .decode(buf.slice(0, Math.min(buf.byteLength, 4096)))
        .trimStart()
      if (!head.startsWith('#EXTM3U')) {
        if (/^<(?:!doctype|html)/i.test(head)) {
          return { ok: false, error: '返回的是网页，不是播放地址', ms: Date.now() - t0 }
        }
        return { ok: true, ms: Date.now() - t0 }
      }
      txt = new TextDecoder('utf-8').decode(buf)
    }

    // master 列表：先把第一个子列表也拉下来
    if (txt.includes('#EXT-X-STREAM-INF')) {
      const sub = firstUri(txt)
      if (sub) {
        base = absUrl(base, sub)
        txt = await httpText(base, { timeout: 7000, referer, headers, retries: 0 })
      }
    }

    // 真正的分片能不能下：这一层过了，播放器就基本不会卡在黑屏
    const seg = firstUri(txt)
    if (!seg) return { ok: true, ms: Date.now() - t0 }
    await httpBuffer(absUrl(base, seg), {
      timeout: 9000,
      referer,
      headers: { ...(headers ?? {}), Range: 'bytes=0-16383' }
    })
    return { ok: true, ms: Date.now() - t0 }
  } catch (e) {
    const msg = String((e as Error)?.message ?? e)
    const blocked = looksBlocked(msg)
    if (blocked) markBad(url)
    return { ok: false, error: msg, blocked, ms: Date.now() - t0 }
  }
}
