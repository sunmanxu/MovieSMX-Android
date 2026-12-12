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

export interface Picked {
  siteId: string
  vodId: string
  siteName: string
  lineIndex: number
  epIndex: number
  url: string
  referer?: string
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
    const c = await checkMedia(r.url, referer)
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

/** 并发 probing 候选，返回第一个通过实测的；全挂返回 null */
export async function pickPlayable(
  cands: Vod[],
  lineIndex = 0,
  epIndex = 0,
  concurrency = 5
): Promise<Picked | null> {
  const queue = [...cands]
  let hit: Picked | null = null
  let stop = false

  const worker = async (): Promise<void> => {
    for (;;) {
      if (stop) return
      const vod = queue.shift()
      if (!vod) return
      const got = await probeOne(vod, lineIndex, epIndex)
      if (got) {
        stop = true
        hit = got
        return
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length || 1) }, worker))
  return hit
}
