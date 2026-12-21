export interface ParsedMediaName {
  /** 识别出的剧名（不含季/集/清晰度） */
  title: string
  year: string
  season: number
  episode: number
}

const CN_NUM: Record<string, number> = {
  零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10
}

function cnNumber(s: string): number {
  const t = s.trim()
  if (/^\d+$/.test(t)) return Number(t)
  if (t.length === 1) return CN_NUM[t] ?? 0
  if (t.startsWith('十')) return 10 + (CN_NUM[t[1] ?? ''] ?? 0)
  if (t.includes('十')) {
    const [a, b] = t.split('十')
    return (CN_NUM[a ?? ''] ?? 1) * 10 + (CN_NUM[b ?? ''] ?? 0)
  }
  if (t.length === 2 && CN_NUM[t[0]!] && CN_NUM[t[1]!]) return CN_NUM[t[0]!] * 10 + CN_NUM[t[1]!]
  return 0
}

/**
 * 从本地/NAS 文件名里识别剧名、年份、季、集。
 * 例：`三体.S01E02.2160p.WEB-DL.mkv` → 三体 / 1 / 2
 *     `庆余年 第二季 第05集.mp4` → 庆余年 / 2 / 5
 */
export function parseMediaName(raw: string): ParsedMediaName {
  let s = String(raw || '').trim()
  s = s.replace(/\.[a-z0-9]{2,5}$/i, '')
  s = s.replace(/[\[【(（][^\]】)）]*(?:1080p|2160p|4k|720p|web|bluray|蓝光|高清|中字|国语|粤语|hdr|hevc|x264|x265|aac)[^\]】)）]*[\]】)）]/gi, ' ')
  s = s.replace(/\.(?:2160p|1080p|720p|480p|4k|web-?dl|webrip|bluray|hdtv|hevc|x264|x265|h264|h265|aac|dts|hdr|remux)\b.*$/i, ' ')
  s = s.replace(/[_]+/g, ' ')

  let season = 0
  let episode = 0
  let year = ''

  // S01E02 / 1x02
  const se = /\bS(\d{1,2})\s*E(\d{1,4})\b/i.exec(s)
  if (se) {
    season = Number(se[1])
    episode = Number(se[2])
  } else {
    const sx = /\b(\d{1,2})x(\d{1,3})\b/i.exec(s)
    if (sx) {
      season = Number(sx[1])
      episode = Number(sx[2])
    }
  }
  if (!episode) {
    const ep = /(?:^|[\s._\-])(?:EP?|E)(\d{1,4})(?:[\s._\-]|$)/i.exec(s)
    if (ep) episode = Number(ep[1])
  }
  if (!season) {
    const sn = /第\s*([零一二两三四五六七八九十\d]+)\s*季/.exec(s)
    if (sn) season = cnNumber(sn[1]!)
  }
  if (!episode) {
    const e2 = /第\s*([零一二两三四五六七八九十\d]+)\s*[集话期]/.exec(s)
    if (e2) episode = cnNumber(e2[1]!)
  }
  const yr = /(?:^|[\s._\-(\[])((?:19|20)\d{2})(?:[\s._\-\)\]]|$)/.exec(s)
  if (yr) year = yr[1]!

  // 去掉季/集/年份/分辨率等，剩下的当片名
  let title = s
    .replace(/\bS\d{1,2}\s*E\d{1,4}\b/gi, ' ')
    .replace(/\b\d{1,2}x\d{1,3}\b/gi, ' ')
    .replace(/(?:^|[\s._\-])(?:EP?|E)\d{1,4}(?=[\s._\-]|$)/gi, ' ')
    .replace(/第\s*[零一二两三四五六七八九十\d]+\s*[季集话期]/g, ' ')
    .replace(/(?:^|[\s._\-])[\[\(]?(?:19|20)\d{2}[\]\)]?(?=[\s._\-]|$)/g, ' ')
    .replace(/\b(?:2160p|1080p|720p|480p|4k|web|webrip|web-dl|bluray|hdtv|hevc|x264|x265|h264|h265|aac|dts|hdr|remux|proper|repack)\b.*$/i, ' ')
  title = title
    .replace(/[\s._\-·]+/g, ' ')
    .replace(/^[\s\-–—]+|[\s\-–—]+$/g, '')
    .trim()
  if (!title) title = s.replace(/[\s._\-]+/g, ' ').trim() || '未知影片'
  return { title, year, season: season || 0, episode: episode || 0 }
}

/** 同名条目的归并键：同剧名+同季归到一个剧集组 */
export function mediaGroupKey(p: ParsedMediaName): string {
  return `${p.title.toLowerCase()}::${p.season || 1}`
}