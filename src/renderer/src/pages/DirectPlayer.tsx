import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Artplayer from 'artplayer'
import Hls from 'hls.js'
import { Icon } from '@/components/Icon'
import { makeNativeLoader } from '@/lib/hlsLoader'

export interface DirectPayload {
  url: string
  title?: string
  subtitle?: string
  referer?: string
  headers?: Record<string, string>
  /** 本地/离线文件（https://localhost/...）不需要走原生 HTTP 加载器 */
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
}

const STORE_KEY = 'mx.direct.payload'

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

export function DirectPlayer(): JSX.Element {
  const navigate = useNavigate()
  const stageRef = useRef<HTMLDivElement | null>(null)
  const [title, setTitle] = useState('本地播放')
  const [subtitle, setSubtitle] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const artRef = useRef<Artplayer | null>(null)
  const hlsRef = useRef<Hls | null>(null)
  const payloadRef = useRef<DirectPayload | null>(null)

  useEffect(() => {
    let raw = ''
    try {
      raw = sessionStorage.getItem(STORE_KEY) || ''
    } catch {
      /* ignore */
    }
    if (!raw) {
      navigate('/', { replace: true })
      return
    }
    let p: DirectPayload
    try {
      p = JSON.parse(raw) as DirectPayload
    } catch {
      navigate('/', { replace: true })
      return
    }
    if (!p?.url) {
      navigate('/', { replace: true })
      return
    }
    p.onProgress = (window as unknown as { __mxDirectProgress?: DirectPayload['onProgress'] }).__mxDirectProgress
    if (!p.onProgress && p.localId) {
      const localId = p.localId
      p.onProgress = (pos, dur) => {
        try {
          window.api.localVideos.saveProgress(localId, pos, dur)
        } catch {
          /* ignore */
        }
      }
    }
    payloadRef.current = p
    setTitle(p.title || '本地播放')
    setSubtitle(p.subtitle || '')

    const stage = stageRef.current
    if (!stage) return
    let alive = true
    setError('')
    setLoading(true)

    const isLocal = p.local || /^https:\/\/localhost\/|^file:\/\/|^content:\/\//i.test(p.url)
    const isHls = p.hls || /\.m3u8(\?|$)/i.test(p.url)
    const nativeLoader = !isLocal && p.preferNative !== false ? makeNativeLoader(p.referer, p.headers) : undefined

    const cleanupHls = (): void => {
      if (hlsRef.current) {
        try {
          hlsRef.current.destroy()
        } catch {
          /* ignore */
        }
        hlsRef.current = null
      }
    }

    const hlsPlay = (video: HTMLVideoElement, url: string, art: Artplayer): void => {
      cleanupHls()
      if (!Hls.isSupported()) {
        if (video.canPlayType('application/vnd.apple.mpegurl')) video.src = url
        else setError('这个环境不支持 HLS 播放')
        return
      }
      const hls = new Hls({
        maxBufferLength: 30,
        manifestLoadingTimeOut: 15000,
        manifestLoadingMaxRetry: 2,
        levelLoadingMaxRetry: 2,
        fragLoadingMaxRetry: 2,
        loader: nativeLoader,
        xhrSetup: p.headers
          ? (xhr): void => {
              try {
                for (const [k, v] of Object.entries(p.headers || {})) xhr.setRequestHeader(k, v)
              } catch {
                /* ignore */
              }
            }
          : undefined
      })
      hls.loadSource(url)
      hls.attachMedia(video)
      hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
        if (data.levels.length < 2) return
        let best = 0
        let score = -1
        data.levels.forEach((lv, i) => {
          const s = (lv.height ?? 0) * 1e6 + (lv.bitrate ?? 0)
          if (s > score) {
            score = s
            best = i
          }
        })
        hls.nextLevel = best
        setLoading(false)
      })
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (!data.fatal) return
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          try {
            hls.startLoad()
            return
          } catch {
            /* fallthrough */
          }
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          try {
            hls.recoverMediaError()
            return
          } catch {
            /* fallthrough */
          }
        }
        setError(`播放出错：${data.details}`)
        setLoading(false)
        console.error('[direct hls]', data.type, data.details, data.error)
      })
      hlsRef.current = hls
      art.on('destroy', cleanupHls)
    }

    const art = new Artplayer({
      container: stage,
      url: p.url,
      ...(isHls
        ? {
            type: 'm3u8' as const,
            customType: {
              m3u8: hlsPlay
            }
          }
        : {}),
      autoplay: true,
      volume: Number(localStorage.getItem('smx.volume') ?? 0.8) || 0.8,
      pip: false,
      fullscreen: false,
      fullscreenWeb: false,
      setting: true,
      hotkey: true,
      playbackRate: true,
      aspectRatio: true,
      miniProgressBar: true,
      theme: '#3b82f6',
      lang: 'zh-CN',
      moreVideoAttr: p.headers && !isLocal ? { crossOrigin: 'anonymous' } : {},
      controls: [
        {
          name: 'mxBack',
          position: 'left',
          index: 1,
          html: `<span style="display:inline-flex;align-items:center;gap:4px;font-size:13px"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg></span>`,
          tooltip: '返回',
          click: () => {
            try {
              art.video.pause()
            } catch {
              /* ignore */
            }
            navigate(-1)
          }
        },
        {
          name: 'mxTitle',
          position: 'left',
          index: 2,
          html: `<span style="font-size:13px;opacity:.85;max-width:42vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:inline-block">${(p.title || '本地播放')
            .replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c] || c)}</span>`,
          tooltip: '',
          click: () => {}
        }
      ]
    })
    artRef.current = art

    const onVol = (): void => {
      try {
        localStorage.setItem('smx.volume', String(art.video.volume))
      } catch {
        /* ignore */
      }
    }
    const onReady = (): void => {
      setLoading(false)
      setError('')
      if (p.startAt && p.startAt > 2 && Number.isFinite(art.video.duration)) {
        try {
          art.video.currentTime = Math.min(p.startAt, Math.max(0, art.video.duration - 1))
        } catch {
          /* ignore */
        }
      }
    }
    const onPlaying = (): void => {
      setLoading(false)
      setError('')
    }
    let lastSave = 0
    const onTime = (): void => {
      if (!p.onProgress) return
      const now = Date.now()
      if (now - lastSave < 5000) return
      lastSave = now
      const t = art.video.currentTime
      const d = art.video.duration
      if (!Number.isFinite(t) || !Number.isFinite(d) || d <= 0) return
      try {
        p.onProgress(t, d)
      } catch {
        /* ignore */
      }
    }
    const onErr = (): void => {
      setLoading(false)
      if (!isHls) setError('无法播放这个文件，可能是编码格式不受支持')
    }
    art.on('video:loadedmetadata', onReady)
    art.on('video:playing', onPlaying)
    art.on('video:timeupdate', onTime)
    art.on('video:volumechange', onVol)
    art.on('video:error', onErr)

    // 离开前再存一次进度
    const saveNow = (): void => {
      if (!p.onProgress) return
      try {
        const t = art.video.currentTime
        const d = art.video.duration
        if (Number.isFinite(t) && Number.isFinite(d) && d > 0) p.onProgress(t, d)
      } catch {
        /* ignore */
      }
    }
    ;(window as unknown as { __mxSaveBeforeLeave?: () => void }).__mxSaveBeforeLeave = saveNow
    const onUnload = (): void => saveNow()
    window.addEventListener('pagehide', onUnload)
    document.addEventListener('visibilitychange', onUnload)

    return () => {
      alive = false
      window.removeEventListener('pagehide', onUnload)
      document.removeEventListener('visibilitychange', onUnload)
      saveNow()
      const w = window as unknown as { __mxSaveBeforeLeave?: () => void }
      if (w.__mxSaveBeforeLeave === saveNow) w.__mxSaveBeforeLeave = undefined
      try {
        art.video.pause()
      } catch {
        /* ignore */
      }
      cleanupHls()
      try {
        art.destroy()
      } catch {
        /* ignore */
      }
      artRef.current = null
      void alive
    }
  }, [navigate])

  return (
    <div className="direct-player">
      <div className="direct-stage" ref={stageRef} />
      {loading && !error ? (
        <div className="direct-veil">
          <span className="spin" />
          <span>正在打开 {title}…</span>
        </div>
      ) : null}
      {error ? (
        <div className="direct-veil is-error">
          <div className="direct-err-title">{error}</div>
          {subtitle ? <div className="direct-err-sub">{subtitle}</div> : null}
          <div className="direct-err-actions">
            <button type="button" className="btn" onClick={() => navigate(-1)}>
              返回
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                const p = payloadRef.current
                if (!p) return
                setError('')
                setLoading(true)
                const stage = stageRef.current
                if (!stage) return
                // 重新挂载：改 key 不够，直接刷新页面拿干净实例
                try {
                  window.location.reload()
                } catch {
                  window.location.hash = '#/'
                }
              }}
            >
              重试
            </button>
          </div>
        </div>
      ) : null}
      {subtitle ? <div className="direct-sub">{subtitle}</div> : null}
    </div>
  )
}

/** 供页面里用：优先 history back，没历史就回首页 */
export function goBackSmart(navigate: ReturnType<typeof useNavigate>): void {
  const idx = Number((window.history.state as { idx?: number } | null)?.idx ?? 0)
  if (idx > 0) navigate(-1)
  else navigate('/', { replace: true })
}

export { Icon }