/**
 * 直链播放页的跨路由 payload 存储。
 * 单独放在 lib 里，避免首页/本地页为了 setDirectPayload 静态把 DirectPlayer 整页代码打进主包。
 */

export interface DirectEpisode {
  url: string
  subtitle?: string
  local?: boolean
  hls?: boolean
  startAt?: number
  /** 离线下载任务 id：进度直接存 localStorage，刷新后仍能续播 */
  progressKey?: string
}

export interface DirectPayload {
  url: string
  title?: string
  subtitle?: string
  referer?: string
  headers?: Record<string, string>
  /** 本地/离线文件（http(s)://localhost/...）不需要走原生 HTTP 加载器 */
  local?: boolean
  /** 续播位置（秒） */
  startAt?: number
  /** 进度回传：本地库/NAS 续播 */
  onProgress?: (pos: number, dur: number) => void
  /** 本地视频 id：页面刷新后自动恢复进度回写 */
  localId?: string
  /** 是否是 HLS（否则按扩展名/URL 判断） */
  hls?: boolean
  preferNative?: boolean
  /** 下载任务 id：进度直接存 localStorage */
  progressKey?: string
  /** 离线电视剧：按集播放，播完自动下一集 */
  playlist?: DirectEpisode[]
  /** 从 playlist 的第几集开始 */
  playlistIndex?: number
}

export const STORE_KEY = 'mx.direct.payload'

export function readStoredPayload(): DirectPayload | null {
  try {
    const raw = sessionStorage.getItem(STORE_KEY) || ''
    if (!raw) return null
    const p = JSON.parse(raw) as DirectPayload
    return p && typeof p === 'object' ? p : null
  } catch {
    return null
  }
}

export function setDirectPayload(p: DirectPayload, replace = false): void {
  try {
    const { onProgress: _drop, ...rest } = p
    sessionStorage.setItem(STORE_KEY, JSON.stringify(rest))
    // 同一标签页里如果之前挂了全局回调，清掉避免串台
    if (!p.localId) {
      ;(window as unknown as { __mxDirectProgress?: DirectPayload['onProgress'] }).__mxDirectProgress = undefined
    }
    ;(window as unknown as { __mxDirectProgress?: DirectPayload['onProgress'] }).__mxDirectProgress = p.onProgress
    ;(window as unknown as { __mxSaveBeforeLeave?: () => void }).__mxSaveBeforeLeave = undefined
  } catch {
    /* ignore */
  }
  const target = '#/direct'
  if (replace) window.location.replace(`${window.location.pathname}${window.location.search}${target}`)
  else if (window.location.hash !== target) window.location.hash = target
  else window.dispatchEvent(new HashChangeEvent('hashchange'))
}