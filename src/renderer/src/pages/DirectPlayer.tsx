import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Artplayer from 'artplayer'
import Hls from 'hls.js'
import { Icon } from '@/components/Icon'
import { SubtitleLayer } from '@/components/SubtitleLayer'
import { pickSubtitleFile, parseSubtitle } from '@/lib/subtitle'
import type { SubtitleCue } from '@/lib/subtitle'
import { makeNativeLoader } from '@/lib/hlsLoader'
import { saveDownloadProgress } from '@/lib/downloadProgress'
import { applySkipPoint, fwdGlyphHtml, getTitleMem, patchTitleMem, seriesKey, skipBySeconds } from '@/lib/playerMem'
import type { TitleMem } from '@/lib/playerMem'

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

const STORE_KEY = 'mx.direct.payload'

function readStoredPayload(): DirectPayload | null {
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

/** 把原始 payload 归一化成当前这一集（支持无 playlist 的单片播放） */
function currentEpisode(payload: DirectPayload, idx: number): { ep: DirectEpisode; index: number; total: number } {
  const list = payload.playlist?.length ? payload.playlist : null
  if (!list) {
    return {
      ep: {
        url: payload.url,
        subtitle: payload.subtitle,
        local: payload.local,
        hls: payload.hls,
        startAt: payload.startAt,
        progressKey: payload.progressKey
      },
      index: 0,
      total: 1
    }
  }
  const safe = Math.max(0, Math.min(list.length - 1, Number.isFinite(idx) ? idx : 0))
  return { ep: list[safe], index: safe, total: list.length }
}

export function DirectPlayer(): JSX.Element {
  const navigate = useNavigate()
  const stageRef = useRef<HTMLDivElement | null>(null)
  const [payload] = useState<DirectPayload | null>(() => readStoredPayload())
  const [idx, setIdx] = useState<number>(() => {
    const p = readStoredPayload()
    const total = p?.playlist?.length ?? 0
    if (!p || total <= 0) return 0
    const wanted = Number(p.playlistIndex ?? 0)
    return Math.max(0, Math.min(total - 1, Number.isFinite(wanted) ? wanted : 0))
  })
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [nextHint, setNextHint] = useState('')
  const [retryTick, setRetryTick] = useState(0)
  const artRef = useRef<Artplayer | null>(null)
  const [artObj, setArtObj] = useState<Artplayer | null>(null)
  const hlsRef = useRef<Hls | null>(null)
  const [skipMenu, setSkipMenu] = useState(false)
  const [skipNote, setSkipNote] = useState('')
  const [titleMem, setTitleMem] = useState<TitleMem>({})
  const skipNoteTimer = useRef(0)
  const introDoneRef = useRef(false)
  const outroDoneRef = useRef(false)
  const skipLongAtRef = useRef(0)
  const [subCues, setSubCues] = useState<SubtitleCue[]>([])
  const [subName, setSubName] = useState('')
  const [subPanel, setSubPanel] = useState(false)
  const [subFont, setSubFont] = useState(22)
  const [subOffset, setSubOffset] = useState(0)

  const view = payload ? currentEpisode(payload, idx) : null
  const title = payload?.title || '本地播放'
  const subtitle = view?.ep.subtitle ?? payload?.subtitle ?? ''
  const titleKeyNorm = seriesKey(title)

  const showSkipNote = (msg: string): void => {
    window.clearTimeout(skipNoteTimer.current)
    setSkipNote(msg)
    skipNoteTimer.current = window.setTimeout(() => setSkipNote(''), 3200)
  }

  const changeSkipPoint = (kind: 'intro' | 'outro' | 'clearIntro' | 'clearOutro'): void => {
    const a = artRef.current
    const r = applySkipPoint(kind, titleKeyNorm, a?.currentTime || 0, titleMem)
    showSkipNote(r.note)
    if (!r.ok) return
    setTitleMem(r.mem ?? getTitleMem(titleKeyNorm))
    if (kind === 'intro') introDoneRef.current = true
    else if (kind === 'clearIntro') introDoneRef.current = false
    else if (kind === 'clearOutro') outroDoneRef.current = false
    else outroDoneRef.current = false
    setSkipMenu(false)
  }

  useEffect(() => {
    void window.api.settings.get().then((s) => {
      if (typeof s.subtitleFontSize === 'number') setSubFont(s.subtitleFontSize)
      if (typeof s.subtitleOffsetSec === 'number') setSubOffset(s.subtitleOffsetSec)
    }).catch(() => undefined)
  }, [])

  const pickSub = async (): Promise<void> => {
    const f = await pickSubtitleFile()
    if (!f) return
    const cues = parseSubtitle(f.text)
    if (!cues.length) {
      showSkipNote('这个字幕文件没有解析到台词（支持 SRT / VTT）')
      return
    }
    setSubCues(cues)
    setSubName(f.name)
    showSkipNote(`已加载字幕：${f.name}（${cues.length} 条）`)
  }

  useEffect(() => {
    if (!skipMenu) return
    const onBack = (e: Event): void => {
      e.preventDefault()
      setSkipMenu(false)
    }
    window.addEventListener('mx:back', onBack)
    return () => window.removeEventListener('mx:back', onBack)
  }, [skipMenu])

  useEffect(() => {
    if (!payload?.url && !payload?.playlist?.length) navigate('/', { replace: true })
  }, [navigate, payload])

  // 自动连播换集后把当前下标写回 sessionStorage，页面刷新/重试不会跳回第一集
  useEffect(() => {
    if (!payload) return
    try {
      const raw = sessionStorage.getItem(STORE_KEY)
      if (!raw) return
      const stored = JSON.parse(raw) as DirectPayload
      stored.playlistIndex = idx
      sessionStorage.setItem(STORE_KEY, JSON.stringify(stored))
    } catch {
      /* ignore */
    }
  }, [idx, payload])

  useEffect(() => {
    if (!payload) return
    const { ep, index: curIdx, total } = currentEpisode(payload, idx)
    const url = ep?.url || ''
    if (!url) return
    const stage = stageRef.current
    if (!stage) return

    let alive = true
    let nextTimer = 0
    setError('')
    setLoading(true)
    setNextHint('')
    introDoneRef.current = false
    outroDoneRef.current = false
    setTitleMem(getTitleMem(titleKeyNorm))

    // 进度回传优先级：页面显式回调 > 离线下载任务 key > 本地视频库 localId
    let onProgress: DirectPayload['onProgress'] = (
      window as unknown as { __mxDirectProgress?: DirectPayload['onProgress'] }
    ).__mxDirectProgress
    if (!onProgress && ep.progressKey) {
      const key = ep.progressKey
      onProgress = (pos, dur) => {
        saveDownloadProgress(key, pos, dur)
      }
    }
    if (!onProgress && payload.localId) {
      const localId = payload.localId
      onProgress = (pos, dur) => {
        try {
          window.api.localVideos.saveProgress(localId, pos, dur)
        } catch {
          /* ignore */
        }
      }
    }

    const isLocal =
      Boolean(ep.local || payload.local) || /^https?:\/\/localhost\/|^file:\/\/|^content:\/\//i.test(url)
    const isHls = Boolean(ep.hls || payload.hls) || /\.m3u8(\?|$)/i.test(url)
    const nativeLoader = !isLocal && payload.preferNative !== false ? makeNativeLoader(payload.referer, payload.headers) : undefined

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

    const hlsPlay = (video: HTMLVideoElement, source: string, art: Artplayer): void => {
      cleanupHls()
      if (!Hls.isSupported()) {
        if (video.canPlayType('application/vnd.apple.mpegurl')) video.src = source
        else setError('这个环境不支持 HLS 播放')
        return
      }
      const hls = new Hls({
        maxBufferLength: 30,
        manifestLoadingTimeOut: 15000,
        manifestLoadingMaxRetry: 2,
        levelLoadingMaxRetry: 2,
        fragLoadingMaxRetry: 2,
        ...(nativeLoader ? { loader: nativeLoader } : {}),
        xhrSetup: payload.headers
          ? (xhr): void => {
              try {
                for (const [k, v] of Object.entries(payload.headers || {})) xhr.setRequestHeader(k, v)
              } catch {
                /* ignore */
              }
            }
          : undefined
      })
      hls.loadSource(source)
      hls.attachMedia(video)
      hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
        setLoading(false)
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
      url,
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
      moreVideoAttr: payload.headers && !isLocal ? { crossOrigin: 'anonymous' } : {},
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
          html: `<span style="font-size:13px;opacity:.85;max-width:42vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:inline-block">${(title || '本地播放')
            .replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c] || c)}</span>`,
          tooltip: '',
          click: () => {}
        }
      ]
    })
    artRef.current = art
    setArtObj(art)

    // 每部剧的音量偏好优先于全局音量；倍速沿用全局记忆
    const mem = getTitleMem(titleKeyNorm)
    if (typeof mem.volume === 'number' && Number.isFinite(mem.volume)) {
      const nv = Math.min(1, Math.max(0, mem.volume))
      try {
        art.volume = nv
        if (nv > 0 && art.muted) art.muted = false
      } catch {
        /* ignore */
      }
    }
    try {
      const savedRate = Number(localStorage.getItem('smx.playbackRate') ?? 1)
      if (Number.isFinite(savedRate) && savedRate > 0) art.video.playbackRate = savedRate
    } catch {
      /* ignore */
    }

    // 快进 80 / 17 秒按钮（长按 80 打开片头/片尾跳过点设置）
    const addFwd = (name: string, sec: 80 | 17, index: number, withMenu: boolean): void => {
      const el = art.controls.add({
        name,
        position: 'left',
        index,
        html: fwdGlyphHtml(sec),
        tooltip: withMenu ? `快进 ${sec} 秒（长按设片头/片尾跳过点）` : `快进 ${sec} 秒`,
        click: () => {
          if (withMenu && Date.now() - skipLongAtRef.current < 700) {
            skipLongAtRef.current = 0
            return
          }
          skipBySeconds(art, sec)
        }
      })
      if (!withMenu || !el) return
      let holdTimer = 0
      let sx = 0
      let sy = 0
      const clearHold = (): void => {
        if (holdTimer) {
          window.clearTimeout(holdTimer)
          holdTimer = 0
        }
      }
      const openMenu = (): void => {
        setTitleMem(getTitleMem(titleKeyNorm))
        setSkipMenu(true)
      }
      el.addEventListener('pointerdown', (e) => {
        sx = e.clientX
        sy = e.clientY
        clearHold()
        holdTimer = window.setTimeout(() => {
          holdTimer = 0
          skipLongAtRef.current = Date.now()
          openMenu()
          try {
            navigator.vibrate?.(18)
          } catch {
            /* ignore */
          }
        }, 520)
      })
      el.addEventListener('pointermove', (e) => {
        if (Math.abs(e.clientX - sx) > 8 || Math.abs(e.clientY - sy) > 8) clearHold()
      })
      el.addEventListener('pointerup', clearHold)
      el.addEventListener('pointercancel', clearHold)
      el.addEventListener('pointerleave', clearHold)
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault()
        e.stopPropagation()
        openMenu()
      })
    }
    addFwd('mxFwd80', 80, 3, true)
    addFwd('mxFwd17', 17, 4, false)

    const onRate = (): void => {
      try {
        const r = Number(art.video.playbackRate)
        if (Number.isFinite(r) && r > 0) localStorage.setItem('smx.playbackRate', String(r))
      } catch {
        /* ignore */
      }
    }
    art.on('video:ratechange', onRate)

    // 自动跳过片头/片尾
    const skipTimer = window.setInterval(() => {
      try {
        if (!art.playing) return
        const v = art.video
        const t = v.currentTime || 0
        const d = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : art.duration || 0
        const m = getTitleMem(titleKeyNorm)
        if (
          !introDoneRef.current &&
          typeof m.intro === 'number' &&
          m.intro > 0 &&
          d > m.intro + 3 &&
          t >= 0.25 &&
          t < m.intro - 0.5
        ) {
          introDoneRef.current = true
          art.currentTime = m.intro
          showSkipNote(`已跳过片头至 ${Math.floor(m.intro / 60)}:${String(Math.floor(m.intro) % 60).padStart(2, '0')}`)
        }
        if (
          !outroDoneRef.current &&
          typeof m.outro === 'number' &&
          m.outro > 0 &&
          d > 0 &&
          m.outro < d - 1 &&
          t >= m.outro &&
          t < d - 0.3
        ) {
          outroDoneRef.current = true
          art.currentTime = Math.max(m.outro, d - 0.08)
          showSkipNote('已跳过片尾')
        }
      } catch {
        /* ignore */
      }
    }, 450)

    const onVol = (): void => {
      try {
        localStorage.setItem('smx.volume', String(art.video.volume))
      } catch {
        /* ignore */
      }
      patchTitleMem(titleKeyNorm, { volume: art.video.volume })
    }
    const onReady = (): void => {
      setLoading(false)
      setError('')
      const startAt = ep.startAt ?? payload.startAt ?? 0
      if (startAt > 2 && Number.isFinite(art.video.duration)) {
        const d = art.video.duration
        // 上次已经看到尾巴了就从头上播，别一进来就结束
        if (startAt < d - 10) {
          try {
            art.video.currentTime = Math.min(startAt, Math.max(0, d - 1))
          } catch {
            /* ignore */
          }
        }
      }
    }
    const onPlaying = (): void => {
      setLoading(false)
      setError('')
    }
    let lastSave = 0
    const saveNow = (): void => {
      if (!onProgress) return
      try {
        const t = art.video.currentTime
        const d = art.video.duration
        if (Number.isFinite(t) && Number.isFinite(d) && d > 0 && t > 0.5) onProgress(t, d)
      } catch {
        /* ignore */
      }
    }
    const onTime = (): void => {
      if (!onProgress) return
      const now = Date.now()
      if (now - lastSave < 5000) return
      lastSave = now
      saveNow()
    }
    const onErr = (): void => {
      setLoading(false)
      if (!isHls) setError('无法播放这个文件，可能是编码格式不受支持')
    }
    const onEnded = (): void => {
      saveNow()
      if (!alive) return
      const total = payload.playlist?.length ?? 0
      const nextEp = total > 0 && curIdx < total - 1 ? payload.playlist?.[curIdx + 1] : undefined
      if (!nextEp) {
        const doneKey = ep.progressKey || ''
        if (doneKey) void window.api.downloads.cleanupWatched(doneKey).catch(() => undefined)
        return
      }
      setNextHint(`即将自动播放下一集：${nextEp.subtitle || `第 ${curIdx + 2} 集`}`)
      nextTimer = window.setTimeout(() => {
        if (alive) setIdx(curIdx + 1)
      }, 1200)
    }
    art.on('video:loadedmetadata', onReady)
    art.on('video:playing', onPlaying)
    art.on('video:timeupdate', onTime)
    art.on('video:volumechange', onVol)
    art.on('video:error', onErr)
    art.on('video:ended', onEnded)

    // 离开前再存一次进度
    ;(window as unknown as { __mxSaveBeforeLeave?: () => void }).__mxSaveBeforeLeave = saveNow
    const onUnload = (): void => saveNow()
    window.addEventListener('pagehide', onUnload)
    document.addEventListener('visibilitychange', onUnload)

    return () => {
      alive = false
      window.clearTimeout(nextTimer)
      window.clearInterval(skipTimer)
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
      setArtObj(null)
    }
  }, [idx, navigate, payload, retryTick])

  return (
    <div className="direct-player">
      <div className="direct-stage" ref={stageRef} />
      <SubtitleLayer art={artObj} cues={subCues} offsetSec={subOffset} fontSize={subFont} />
      <button
        type="button"
        className="direct-sub-btn"
        onClick={() => setSubPanel((v) => !v)}
        title="外挂字幕与字幕偏移"
      >
        {subName ? '字幕 ✓' : '字幕'}
      </button>
      {subPanel ? (
        <div
          className="dms-mask"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setSubPanel(false)
          }}
        >
          <div className="dms-panel skip-panel" role="dialog" aria-label="外挂字幕设置">
            <div className="dms-head">
              <span>外挂字幕</span>
              <button type="button" className="dms-x" onClick={() => setSubPanel(false)} title="关闭">
                <Icon name="close" size={13} />
              </button>
            </div>
            <div className="dms-body">
              <div className="dms-tip">
                支持 .srt / .vtt 字幕文件。{subName ? `当前：${subName}` : '还没有加载字幕。'}
              </div>
              <div className="skip-grid">
                <button type="button" className="btn btn-sm" onClick={() => void pickSub()}>
                  选择字幕文件
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={!subCues.length}
                  onClick={() => {
                    setSubCues([])
                    setSubName('')
                  }}
                >
                  清除字幕
                </button>
              </div>
              <div className="dmx-row" style={{ marginTop: 10 }}>
                <span>字幕字号：{subFont}px</span>
                <div className="skip-grid">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      const v = Math.max(14, subFont - 2)
                      setSubFont(v)
                      void window.api.settings.set({ subtitleFontSize: v })
                    }}
                  >
                    小一点
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      const v = Math.min(40, subFont + 2)
                      setSubFont(v)
                      void window.api.settings.set({ subtitleFontSize: v })
                    }}
                  >
                    大一点
                  </button>
                </div>
              </div>
              <div className="dmx-row" style={{ marginTop: 8 }}>
                <span>字幕偏移：{subOffset > 0 ? '+' : ''}{subOffset.toFixed(1)} 秒</span>
                <div className="skip-grid">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      const v = Math.round((subOffset - 0.5) * 10) / 10
                      setSubOffset(v)
                      void window.api.settings.set({ subtitleOffsetSec: v })
                    }}
                  >
                    提前 0.5s
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      const v = Math.round((subOffset + 0.5) * 10) / 10
                      setSubOffset(v)
                      void window.api.settings.set({ subtitleOffsetSec: v })
                    }}
                  >
                    延后 0.5s
                  </button>
                </div>
              </div>
              <div className="dms-tip" style={{ marginTop: 8 }}>
                正数偏移表示字幕整体往后延，负数表示提前。
              </div>
            </div>
          </div>
        </div>
      ) : null}
      {loading && !error ? (
        <div className="direct-veil">
          <span className="spin" />
          <span>
            正在打开 {title}
            {subtitle ? ` · ${subtitle}` : ''}…
          </span>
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
                setError('')
                setLoading(true)
                setRetryTick((n) => n + 1)
              }}
            >
              重试
            </button>
          </div>
        </div>
      ) : null}
      {subtitle ? <div className="direct-sub">{subtitle}</div> : null}
      {nextHint ? <div className="direct-next">{nextHint}</div> : null}
      {skipNote ? <div className="direct-next">{skipNote}</div> : null}
      {skipMenu ? (
        <div
          className="dms-mask"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setSkipMenu(false)
          }}
        >
          <div className="dms-panel skip-panel" role="dialog" aria-label="片头片尾跳过点">
            <div className="dms-head">
              <span>片头 / 片尾跳过点</span>
              <button type="button" className="dms-x" onClick={() => setSkipMenu(false)} title="关闭">
                <Icon name="close" size={13} />
              </button>
            </div>
            <div className="dms-body">
              <div className="dms-tip">
                当前：片头结束点{' '}
                <b>{typeof titleMem.intro === 'number' ? `${Math.floor(titleMem.intro / 60)}:${String(titleMem.intro % 60).padStart(2, '0')}` : '未设置'}</b>{' '}
                · 片尾开始点{' '}
                <b>{typeof titleMem.outro === 'number' ? `${Math.floor(titleMem.outro / 60)}:${String(titleMem.outro % 60).padStart(2, '0')}` : '未设置'}</b>
                。设置后每次播到片头会自动跳到结束点，播到片尾会自动跳过，同一部剧各集通用。
              </div>
              <div className="skip-grid">
                <button type="button" className="btn btn-sm" onClick={() => changeSkipPoint('intro')}>
                  把当前时间设为片头结束点
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={typeof titleMem.intro !== 'number'}
                  onClick={() => changeSkipPoint('clearIntro')}
                >
                  清除片头跳过点
                </button>
                <button type="button" className="btn btn-sm" onClick={() => changeSkipPoint('outro')}>
                  把当前时间设为片尾开始点
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={typeof titleMem.outro !== 'number'}
                  onClick={() => changeSkipPoint('clearOutro')}
                >
                  清除片尾跳过点
                </button>
              </div>
              <div className="dms-ep">正在看：{title}</div>
            </div>
          </div>
        </div>
      ) : null}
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


