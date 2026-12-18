import type Artplayer from 'artplayer'

/**
 * 每部剧的播放偏好（与 PC 端 smx.perTitle.v1 兼容）：
 * volume 音量、intro 片头结束点（秒）、outro 片尾开始点（秒）。
 * 键名做归一化，去掉集数、季度、清晰度等后缀，让同一部剧的各集共用一份设置。
 */
export interface TitleMem {
  volume?: number
  intro?: number
  outro?: number
}

export const TITLE_MEM_KEY = 'smx.perTitle.v1'
export const RATE_KEY = 'smx.playbackRate'
export const VOLUME_KEY = 'smx.volume'

export function seriesKey(raw: string): string {
  const s = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/第\s*\d+\s*[集话期]/g, '')
    .replace(/\b(?:s\d{1,2})?e\d{1,4}\b/g, '')
    .replace(/[\[\(（【].*(?:国语|粤语|中字|高清|蓝光|4k).*?[\]\)）】]/gi, '')
    .replace(/[\s._\-·]+/g, ' ')
    .trim()
  return s || String(raw ?? '').trim().toLowerCase()
}

export function readTitleMemAll(): Record<string, TitleMem> {
  try {
    const obj = JSON.parse(localStorage.getItem(TITLE_MEM_KEY) ?? '{}')
    return obj && typeof obj === 'object' ? (obj as Record<string, TitleMem>) : {}
  } catch {
    return {}
  }
}

export function getTitleMem(key: string): TitleMem {
  if (!key) return {}
  const m = readTitleMemAll()[key]
  return m && typeof m === 'object' ? m : {}
}

export function patchTitleMem(key: string, patch: Partial<TitleMem> | null): void {
  if (!key) return
  try {
    const all = readTitleMemAll()
    if (patch === null) {
      delete all[key]
    } else {
      const next: Record<string, unknown> = { ...all[key], ...patch }
      for (const k of Object.keys(next)) {
        if (next[k] === undefined) delete next[k]
      }
      if (Object.keys(next).length) all[key] = next as TitleMem
      else delete all[key]
    }
    const keys = Object.keys(all)
    if (keys.length > 200) {
      for (const k of keys.slice(0, keys.length - 200)) delete all[k]
    }
    localStorage.setItem(TITLE_MEM_KEY, JSON.stringify(all))
  } catch {
    /* ignore */
  }
}

/** 与 PC 端一致的「快进 80 / 17 秒」圆形箭头图标，中间放数字 */
export function fwdGlyphHtml(sec: 80 | 17): string {
  return `<span class="mx-ctl mx-ctl-ico"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.7 8.6A9.3 9.3 0 1 1 15.2 3.06" style="fill:none" stroke-width="1.3"/><path d="M12.8 3.79 15.2 3.06 13.8 0.97" style="fill:none" stroke-width="1.3"/><text x="12" y="15.4" text-anchor="middle" font-size="9.4" font-weight="700" font-family="Arial, Helvetica, sans-serif" letter-spacing="-0.7" style="fill:currentColor;stroke:none">${sec}</text></svg></span>`
}

export function skipBySeconds(art: Artplayer | null, sec: number): void {
  if (!art) return
  try {
    const total =
      Number.isFinite(art.video?.duration) && art.video.duration > 0
        ? art.video.duration
        : art.duration || 0
    const next = (art.currentTime || 0) + sec
    art.currentTime = total > 0 ? Math.min(total - 0.2, Math.max(0, next)) : Math.max(0, next)
  } catch {
    /* ignore */
  }
}

/** 把当前播放时间设为片头结束点 / 片尾开始点，或清除；校验顺序并返回提示文案 */
export function applySkipPoint(
  kind: 'intro' | 'outro' | 'clearIntro' | 'clearOutro',
  key: string,
  current: number,
  mem: TitleMem
): { ok: boolean; note: string; mem?: TitleMem } {
  if (!key) return { ok: false, note: '还没拿到片名，稍后再试' }
  if (kind === 'clearIntro') {
    patchTitleMem(key, { intro: undefined })
    return { ok: true, note: '已清除片头跳过点', mem: { ...mem, intro: undefined } }
  }
  if (kind === 'clearOutro') {
    patchTitleMem(key, { outro: undefined })
    return { ok: true, note: '已清除片尾跳过点', mem: { ...mem, outro: undefined } }
  }
  const t = Math.max(1, Math.floor(current || 0))
  if (kind === 'intro') {
    if (typeof mem.outro === 'number' && mem.outro <= t + 1) {
      return { ok: false, note: '片头点需要早于片尾点，请先调整片尾点' }
    }
    patchTitleMem(key, { intro: t })
    return { ok: true, note: `已记住片头结束点 ${fmtSec(t)}`, mem: { ...mem, intro: t } }
  }
  if (typeof mem.intro === 'number' && t <= mem.intro) {
    return { ok: false, note: '片尾点需要晚于片头点' }
  }
  patchTitleMem(key, { outro: t })
  return { ok: true, note: `已记住片尾开始点 ${fmtSec(t)}`, mem: { ...mem, outro: t } }
}

function fmtSec(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${m}:${String(r).padStart(2, '0')}`
}