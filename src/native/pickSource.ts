/**
 * 从一堆候选里挑出「现在真的能播」的那一个。
 *
 * 采集站列表页给的播放地址本身没问题，问题在它背后的 CDN 域名会被按区域封。
 * 光靠站点名猜不准（同一个站不同片子挂不同域名），所以直接实测：
 * 并发拉取候选的播放列表，谁先通过就用谁。
 */
import type { Vod } from '@shared/types'
import { playPayload } from './service'
import { resolvePlayUrl } from './resolve'
import { checkMedia } from './mediaCheck'
import { recordPlayResult } from './sourceHealth'

export interface Picked {
  siteId: string
  vodId: string
  siteName: string
  lineIndex: number
  epIndex: number
  url: string
  referer?: string
}

export interface SourceProbeResult {
  ok: boolean
  ms: number
  error?: string
  blocked?: boolean
}

function origin(url: string): string | undefined {
  try {
    return `${new URL(url).origin}/`
  } catch {
    return undefined
  }
}

async function probeOne(vod: Vod, lineIndex: number, epIndex: number): Promise<Picked | null> {
  try {
    const p = await playPayload(vod.siteId, vod.vodId)
    const lines = p.detail?.lines ?? []
    if (!lines.length) return null
    // 优先用同一线路同一集，没有就退到第一条线路第一集
    const line = lines[lineIndex] ?? lines[0]
    const ep = line?.episodes?.[epIndex] ?? line?.episodes?.[0]
    if (!ep) return null
    const referer = p.siteApi ? origin(p.siteApi) : undefined
    const r = await resolvePlayUrl(ep.url, referer)
    if (!r.ok || !r.url) return null
    const c = await checkMedia(r.url, referer, r.headers)
    if (!c.ok) return null
    return {
      siteId: vod.siteId,
      vodId: vod.vodId,
      siteName: vod.siteName || vod.siteId,
      lineIndex: lines.indexOf(line),
      epIndex: line.episodes.indexOf(ep),
      url: r.url,
      referer
    }
  } catch {
    return null
  }
}

/**
 * 单个候选片源的实测：解析当前集 → 拉播放列表 → 试拉首个分片。
 * 返回能否播放以及整条链路的耗时，供换片源面板展示延迟与状态。
 */
export async function probeSource(
  vod: Vod,
  lineIndex = 0,
  epIndex = 0,
  timeoutMs = 12_000
): Promise<SourceProbeResult> {
  const t0 = Date.now()
  const work = (async (): Promise<SourceProbeResult> => {
    try {
      const p = await playPayload(vod.siteId, vod.vodId)
      const lines = p.detail?.lines ?? []
      if (!lines.length) return { ok: false, ms: Date.now() - t0, error: '没拿到播放线路' }
      const line = lines[lineIndex] ?? lines[0]
      const ep = line?.episodes?.[epIndex] ?? line?.episodes?.[0]
      if (!ep) return { ok: false, ms: Date.now() - t0, error: '这一集没有资源' }
      const referer = p.siteApi ? origin(p.siteApi) : undefined
      const r = await resolvePlayUrl(ep.url, referer)
      if (!r.ok || !r.url) {
        return { ok: false, ms: Date.now() - t0, error: r.error || '解析播放地址失败' }
      }
      const c = await checkMedia(r.url, referer, r.headers)
      const ms = c.ms ?? Date.now() - t0
      if (!c.ok) return { ok: false, ms, error: c.error || '不能播放', blocked: c.blocked }
      return { ok: true, ms }
    } catch (e) {
      const msg = String((e as Error)?.message ?? e)
      return { ok: false, ms: Date.now() - t0, error: msg }
    }
  })()

  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<SourceProbeResult>((resolve) => {
    timer = setTimeout(
      () => resolve({ ok: false, ms: Date.now() - t0, error: '检测超时' }),
      timeoutMs
    )
  })
  const result = await Promise.race([work, timeout])
  if (timer) clearTimeout(timer)
  // 换片源面板的实测也计入片源播放命中率
  try {
    recordPlayResult(vod.siteId, result.ok, result.ok ? undefined : result.error, result.ms)
  } catch {
    /* 统计失败不影响换源 */
  }
  return result
}

/** 并发 probing 候选，返回第一个通过实测的；全挂返回 null */
export async function pickPlayable(
  cands: Vod[],
  lineIndex = 0,
  epIndex = 0,
  concurrency = 5
): Promise<Picked | null> {
  if (!cands.length) return null
  const queue = [...cands]
  let hit: Picked | null = null
  let stop = false
  let resolveHit: (p: Picked) => void = () => {}
  const hitPromise = new Promise<Picked>((resolve) => {
    resolveHit = resolve
  })

  const worker = async (): Promise<void> => {
    for (;;) {
      if (stop) return
      const vod = queue.shift()
      if (!vod) return
      const got = await probeOne(vod, lineIndex, epIndex)
      if (got) {
        if (!stop) {
          stop = true
          hit = got
          resolveHit(got)
        }
        return
      }
    }
  }

  const allDone = Promise.all(
    Array.from({ length: Math.min(concurrency, queue.length) }, () => worker())
  ).then(() => hit as Picked | null)
  // 谁先通过实测就立刻返回，别被其它还在超时的候选拖住
  return await Promise.race([hitPromise, allDone])
}
