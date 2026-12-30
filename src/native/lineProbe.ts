/**
 * 线路可播性探测（详情页「其它片源」与播放页起播浮层用）。
 *
 * 与诊断用的 probe.ts 独立：按 siteId / vodId / lineIndex 只探一条线路，
 * 复用 service.detail 的详情缓存，走 httpText / httpBuffer 与 resolvePlayUrl，
 * 整体约 9 秒内必须给结果，失败原因要能直接看懂。
 */
import type { VodDetail } from '@shared/types'
import { httpBuffer, httpText } from './http'
import { resolvePlayUrl } from './resolve'
import { activeSites, detail } from './service'

export interface LineProbeResult {
  ok: boolean
  reason?: string
  /** m3u8 里能解析到的最大真实分辨率（RESOLUTION=宽x高）；直链/未标注时不给 */ 
  width?: number
  height?: number
}

/** 整体探测上限 */
const TOTAL_TIMEOUT = 9000
/** 单次请求上限（播放列表 / 首分片 / 直链） */
const REQ_TIMEOUT = 5000
/** 分片只取前 16KB，够判断 200/206 有没有数据 */
const SEG_RANGE = 'bytes=0-16383'
/** mp4 / flv 等直链只取前 2KB */
const FILE_RANGE = 'bytes=0-2047'

function origin(url?: string): string | undefined {
  if (!url) return undefined
  try {
    return `${new URL(url).origin}/`
  } catch {
    return undefined
  }
}

function absUrl(base: string, rel: string): string {
  try {
    return new URL(rel, base).toString()
  } catch {
    return rel
  }
}

/** m3u8 里第一条不是 # 注释的地址（子列表或分片） */
function firstUri(txt: string): string | undefined {
  return txt
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#'))
}

function isPlaylist(txt: string): boolean {
  return /#EXTM3U|#EXTINF/i.test(txt)
}

type Resolution = { width: number; height: number }

/** 从 m3u8 主列表的 RESOLUTION=宽x高 里取面积最大的一档 */
function parseResolution(txt: string): Resolution | null {
  let best: Resolution | null = null
  const re = /RESOLUTION\s*=\s*(\d{2,5})\s*x\s*(\d{2,5})/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(txt))) {
    const width = Number(m[1])
    const height = Number(m[2])
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) continue
    if (!best || width * height > best.width * best.height) best = { width, height }
  }
  return best
}

function pickLarger(a: Resolution | null, b: Resolution | null): Resolution | null {
  if (!a) return b
  if (!b) return a
  return a.width * a.height >= b.width * b.height ? a : b
}

/** 递归探 m3u8：解析各层 RESOLUTION 取最大；master 跟第一个子列表，媒体列表探首个分片 */
async function probeM3u8(
  url: string,
  referer: string | undefined,
  depth: number,
  inherited: Resolution | null,
  extraHeaders?: Record<string, string>
): Promise<LineProbeResult> {
  let txt: string
  try {
    txt = await httpText(url, { timeout: REQ_TIMEOUT, referer, headers: extraHeaders, retries: 0 })
  } catch (e) {
    return notPlayable(e)
  }
  if (!isPlaylist(txt)) return { ok: false, reason: '返回的不是播放列表' }
  const best = pickLarger(inherited, parseResolution(txt))
  const first = firstUri(txt)
  if (!first) return { ok: false, reason: '播放列表为空' }
  const child = absUrl(url, first)
  if (/^#EXT-X-STREAM-INF/mi.test(txt)) {
    if (depth >= 2) return best ? { ok: true, width: best.width, height: best.height } : { ok: true }
    return probeM3u8(child, referer, depth + 1, best, extraHeaders)
  }
  try {
    const buf = await httpBuffer(child, {
      timeout: REQ_TIMEOUT,
      referer,
      headers: { ...(extraHeaders ?? {}), Range: SEG_RANGE },
      retries: 0
    })
    if (!buf || buf.byteLength === 0) return { ok: false, reason: '分片没有返回数据' }
  } catch (e) {
    return notPlayable(e)
  }
  return best ? { ok: true, width: best.width, height: best.height } : { ok: true }
}

/** 把底层异常转成用户能看懂的一句短原因 */
function describeError(raw: unknown): string {
  const msg = String((raw as Error)?.message ?? raw ?? '').trim()
  const http = /HTTP\s*(\d{3})/i.exec(msg)
  if (http) return `HTTP ${http[1]}`
  if (/cookie/i.test(msg)) return '猫源未配 Cookie'
  if (/abort|timeout|timed out|ETIMEDOUT|connect timed out/i.test(msg)) return '连接超时'
  if (/unable to resolve host|unknownhost|enotfound|no address associated|network is unreachable|failed to connect to internet|no route to host/i.test(msg)) {
    return '网络不可达'
  }
  if (/econnrefused|failed to connect|connection refused/i.test(msg)) return '连接失败'
  if (/reset|unexpected end of stream|closed|broken pipe/i.test(msg)) return '连接被重置'
  if (!msg) return '无法播放'
  return msg.length > 40 ? `${msg.slice(0, 40)}…` : msg
}

function notPlayable(raw?: unknown): LineProbeResult {
  return { ok: false, reason: raw === undefined ? '播放地址为空' : describeError(raw) }
}

async function probe(siteId: string, vodId: string, lineIndex: number): Promise<LineProbeResult> {
  const site = activeSites().find((s) => s.id === siteId)
  if (!site) return { ok: false, reason: '站点不存在或已被禁用' }

  let d: VodDetail | null = null
  try {
    d = await detail(siteId, vodId)
  } catch (e) {
    return notPlayable(e)
  }
  if (!d) return { ok: false, reason: '站点没返回这部影片' }

  const lines = d.lines ?? []
  const line = lines[lineIndex]
  if (!line) return { ok: false, reason: '没有这条线路' }
  // 播放页兜底时详情可能来自其它站点，referer 要按实际来源站点的 api 来
  const realSite = activeSites().find((s) => s.id === d!.siteId) || site
  const referer = origin(realSite.api || site.api)

  const ep = (line.episodes ?? []).find((e) => e && typeof e.url === 'string' && e.url.trim())
  if (!ep) return { ok: false, reason: '这条线路没有播放地址' }

  const resolved = await resolvePlayUrl(ep.url, referer)
  if (!resolved.ok || !resolved.url) {
    const err = resolved.error
    if (!err || /为空/.test(err)) return { ok: false, reason: err || '解析为空' }
    if (/没找到 m3u8|没找到.*mp4/.test(err)) return { ok: false, reason: '解析为空' }
    return notPlayable(err)
  }
  let url = resolved.url
  if (!/^https?:\/\//i.test(url)) {
    // 本地 / 非网络地址没有可探的远端链路，交给播放器自己处理
    return { ok: true }
  }

  const looksM3u8 = /\.m3u8(?:$|[?#])/i.test(url)
  if (looksM3u8) {
    return probeM3u8(url, referer, 0, null, resolved.headers)
  }

  // mp4 / flv 等直链：带 Range 取前 2KB，200 / 206 且有数据即可
  try {
    const buf = await httpBuffer(url, {
      timeout: REQ_TIMEOUT,
      referer,
      headers: { ...(resolved.headers ?? {}), Range: FILE_RANGE },
      retries: 0
    })
    if (!buf || buf.byteLength === 0) return { ok: false, reason: '没有返回数据' }
  } catch (e) {
    return notPlayable(e)
  }
  return { ok: true }
}

/** 探测某站点某条线路当前是否可播（总超时约 9 秒） */
export async function probeLine(
  siteId: string,
  vodId: string,
  lineIndex = 0
): Promise<LineProbeResult> {
  const work = probe(siteId, vodId, lineIndex).catch((e) => notPlayable(e))
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<LineProbeResult>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, reason: '检测超时' }), TOTAL_TIMEOUT)
  })
  const result = await Promise.race([work, timeout])
  if (timer) clearTimeout(timer)
  return result
}