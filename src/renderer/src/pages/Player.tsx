import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import Artplayer from 'artplayer'
import Hls from 'hls.js'
import { ScreenOrientation } from '@capacitor/screen-orientation'
import type { DanmakuHit, DanmakuResult, PlayPayload, SiteHealth, Vod } from '@shared/types'
import { classifyPlayFailure, parsePlayFailure } from '@shared/playError'
import { Icon } from '@/components/Icon'
import { Danmaku } from '@/components/Danmaku'
import { SubtitleLayer } from '@/components/SubtitleLayer'
import { parseSubtitle, pickSubtitleFile } from '@/lib/subtitle'
import type { SubtitleCue } from '@/lib/subtitle'
import { fmtTime, lineLabel } from '@/lib/format'
import { inSystemGestureZone } from '@/lib/gestures'
import { dmAreaPct, dmTopPct } from '@/lib/danmaku'
import { makeNativeLoader } from '@/lib/hlsLoader'
import { lightHaptic } from '@native/haptic'
import { applySkipPoint, fwdGlyphHtml, getTitleMem, patchTitleMem, seriesKey, skipBySeconds } from '@/lib/playerMem'
import type { TitleMem } from '@/lib/playerMem'
import { useSwipeDismiss } from '@/lib/swipe'
import { recordHistory, toast, updateSettings, useStore } from '@/store'

/**
 * 平板端在 window.api 上多给了两个方法（桌面版没有）：
 * check 预检线路能不能播，pick 从候选里实测挑一个能播的。
 * 用可选调用，桌面端跑也不会炸。
 */
interface ExtraApi {
  check?: (url: string, referer?: string, headers?: Record<string, string>) => Promise<{ ok: boolean; error?: string; blocked?: boolean }>
  pick?: (
    cands: Vod[],
    lineIndex: number,
    epIndex: number
  ) => Promise<{
    siteId: string
    vodId: string
    siteName: string
    lineIndex: number
    epIndex: number
  } | null>
  probeSource?: (
    vod: Vod,
    lineIndex: number,
    epIndex: number
  ) => Promise<{ ok: boolean; ms?: number; error?: string; blocked?: boolean }>
  /** 安卓端：单条线路实时可播性探测 */
  probeLine?: (
    siteId: string,
    vodId: string,
    lineIndex: number
  ) => Promise<{ ok: boolean; reason?: string; width?: number; height?: number }>
}

function extraApi(): ExtraApi {
  return window.api as unknown as ExtraApi
}

type GestureHud =
  | { kind: 'seek'; target: number; delta: number; total: number }
  | { kind: 'brightness'; value: number }
  | { kind: 'volume'; value: number }
  | { kind: 'speed'; value: number }

type SwitchCarry = { position: number; at: number }

type SourceProbeInfo = {
  status: 'loading' | 'ok' | 'fail'
  ms?: number
  error?: string
  /** 探测时从 m3u8 RESOLUTION 解析到的真实分辨率 */
  width?: number
  height?: number
}

/** 起播浮层「不想等就换一个」的候选源 */
interface QuickSourceCandidate {
  key: string
  name: string
  sub: string
  claimed?: string
  go: () => void
  siteId: string
  vodId: string
  lineIndex: number
  /** 探测 key：siteId|vodId|lineIndex */
  probeKey: string
  /** 候选的原始序号，用于稳定排序和唯一 key */
  order: number
}
type QuickSourceDraft = Omit<QuickSourceCandidate, 'probeKey' | 'order'>

function sourceProbeKey(
  siteId: string,
  vodId: string,
  lineIndex: number,
  epIndex: number,
  o: Vod
): string {
  return `${siteId}|${vodId}|${lineIndex}|${epIndex}|${o.siteId}|${o.vodId}`
}

/** 真实分辨率缩写成线路后面好读的档位 */
function qualityLabel(width?: number, height?: number): string {
  if (!width || !height) return ''
  const long = Math.max(width, height)
  if (long >= 3800) return '4K'
  if (long >= 2500) return '2K'
  if (long >= 1900) return '1080P'
  if (long >= 1260) return '720P'
  if (long >= 850) return '480P'
  return `${width}×${height}`
}

/** 探测拿不到真实分辨率时，从站点备注/线路名里认一个“标称清晰度”兜底 */
function claimedQuality(...parts: (string | undefined)[]): string {
  const text = parts.filter(Boolean).join(' ')
  const m = text.match(/(?:^|[^0-9A-Za-z])(2160P|4K|1440P|2K|1080P|720P|480P)/i)
  return m ? m[1].toUpperCase() : ''
}

/** 兼容安卓 SiteHealth 字段的站点健康度分（0~1，无数据返回 0.6） */
function healthScoreOf(map: Record<string, SiteHealth> | undefined, id: string): number {
  const h = map?.[id]
  if (!h) return 0.6
  let s = 0.6
  const attempts = Number(h.playAttempts) || 0
  const hits = Number(h.playHits) || 0
  if (attempts > 0) {
    s = (hits + 0.5) / (attempts + 1)
  } else if (typeof h.hitRate === 'number' && Number.isFinite(h.hitRate)) {
    s = Math.max(0, Math.min(1, h.hitRate))
  }
  if (h.apiOk === false) s -= 0.25
  if (h.playOk === false) s -= 0.25
  if (h.autoHidden) s = Math.min(s, 0.08)
  const ms = h.ms > 0 ? h.ms : h.playMs && h.playMs > 0 ? h.playMs : h.apiMs && h.apiMs > 0 ? h.apiMs : 0
  if (ms > 0) {
    if (ms <= 2500) s += 0.12
    else if (ms <= 6000) s += 0.05
    else if (ms >= 15000) s -= 0.15
  }
  const fails = Number(h.consecutiveFails) || 0
  if (fails > 0) s -= Math.min(0.3, fails * 0.1)
  return Math.max(0, Math.min(1, s))
}

/** 站点健康统计（成功率、首帧耗时）——放进换源条目的副标题，不占用状态位 */
function healthStatText(h?: SiteHealth): string {
  if (!h) return ''
  const parts: string[] = []
  const attempts = Number(h.playAttempts) || 0
  const hits = Number(h.playHits) || 0
  let pct: number | null = null
  if (attempts > 0) pct = Math.round((hits / attempts) * 100)
  else if (typeof h.hitRate === 'number' && Number.isFinite(h.hitRate)) {
    pct = Math.round(Math.max(0, Math.min(1, h.hitRate)) * 100)
  }
  if (pct !== null) parts.push(`成功率 ${pct}%`)
  const apiMs = Number(h.apiMs) || 0
  if (apiMs > 0) parts.push(`测活 ${fmtProbeMs(apiMs)}`)
  const playMs = Number(h.playMs) || 0
  if (playMs > 0) parts.push(`首帧 ${fmtProbeMs(playMs)}`)
  return parts.join(' · ')
}

/** 毫秒 -> 「800ms / 1.2s」 */
function fmtProbeMs(ms?: number): string {
  if (ms === undefined || ms === null || !Number.isFinite(ms)) return ''
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`
  return `${Math.max(0, Math.round(ms))}ms`
}

/** 换源探测的原始错误转成短原因，避免把整段英文异常塞进抽屉 */
function describeProbeReason(raw?: string): string {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim()
  if (!text) return '无法播放'
  const http = /HTTP\s*(\d{3})/i.exec(text)
  if (http) return `HTTP ${http[1]}`
  if (/cookie/i.test(text)) return '片源未配 Cookie'
  if (/abort|timeout|timed out|ETIMEDOUT|超时/i.test(text)) return '连接超时'
  if (/unable to resolve host|unknownhost|enotfound|no address associated|network is unreachable|failed to connect to internet|no route to host/i.test(text)) {
    return '网络不可达'
  }
  if (/ECONNREFUSED|connection refused/i.test(text)) return '连接被拒绝'
  if (/ECONNRESET|reset|unexpected end of stream|broken pipe/i.test(text)) return '连接被重置'
  if (/Failed to fetch|NetworkError|fetch failed/i.test(text)) return '网络请求失败'
  return text.length > 34 ? `${text.slice(0, 34)}…` : text
}

/**
 * 播放/暂停统一入口：只看 video.paused / video.ended。
 * 缓冲时 readyState 会掉到 2，Artplayer 的 playing 会误判成未播放，toggle 反而去调 play。
 */
function togglePlayPause(art: Artplayer | null | undefined): void {
  if (!art) return
  const v = art.video
  if (!v) return
  if (v.paused || v.ended) void art.play()
  else art.pause()
}

/** 换线路 / 换片源后组件可能重建，用模块级变量把播放位置带过去 */
let pendingSwitchCarry: SwitchCarry | null = null
/** 起播浮层自动切到可播线路后，给新页面的标题带一句提示 */
let pendingQuickPickNote = ''

const BRIGHT_KEY = 'smx.brightness'
const PLAYER_CTRL_KEY = 'smx.playerControls.v1'

type PlayerCtrlItem = { name: string; label: string; desc?: string; selector?: string }
/** 播放控制条里可自由开关的按钮（播放 / 上一集 / 下一集 / 弹幕设置固定显示） */
const PLAYER_CTRL_ITEMS: PlayerCtrlItem[] = [
  { name: 'mxFwd80', label: '快进 80 秒', desc: '长按打开片头/片尾跳过点' },
  { name: 'mxFwd17', label: '快进 17 秒' },
  { name: 'mxDmInfo', label: '弹幕数量' },
  { name: 'mxDmOffset', label: '弹幕时间校准', desc: '− 提前 2 秒 / 点中间归零 / + 延后 2 秒' },
  { name: 'mxDm', label: '弹幕开关' },
  { name: 'mxDl', label: '下载', desc: '离线缓存当前剧集' },
  { name: 'mxSpeed', label: '倍速' },
  { name: 'mxEp', label: '选集/片源' },
  { name: 'mxRotate', label: '横竖屏切换' }
]

function readHiddenCtrls(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(PLAYER_CTRL_KEY) ?? '[]') as unknown
    return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [])
  } catch {
    return new Set()
  }
}

function saveHiddenCtrls(hidden: Set<string>): void {
  try {
    localStorage.setItem(PLAYER_CTRL_KEY, JSON.stringify(Array.from(hidden)))
  } catch {
    /* ignore */
  }
}

/* ---------------- 播放实时信息（8 项独立开关，顶部单行 HUD） ---------------- */
type StatKey =
  | 'fps'
  | 'bitrate'
  | 'resolution'
  | 'buffer'
  | 'speed'
  | 'quality'
  | 'dropped'
  | 'live'
type StatPrefs = Record<StatKey, boolean>

const STAT_PREFS_KEY = 'smx.stats.v2'
const STAT_OPACITY_KEY = 'smx.stats.opacity'

const STAT_KEYS: StatKey[] = [
  'fps',
  'bitrate',
  'resolution',
  'buffer',
  'speed',
  'quality',
  'dropped',
  'live'
]

const DEFAULT_STAT_PREFS: StatPrefs = {
  fps: true,
  bitrate: true,
  resolution: true,
  buffer: true,
  speed: true,
  quality: false,
  dropped: false,
  live: false
}

const STAT_OPTIONS: { key: StatKey; label: string; desc: string }[] = [
  { key: 'fps', label: '帧数', desc: '实时 FPS 帧率' },
  { key: 'bitrate', label: '码率', desc: '当前清晰度档位的实时码率' },
  { key: 'resolution', label: '分辨率', desc: '当前画面分辨率（宽×高）' },
  { key: 'buffer', label: '缓冲', desc: '已缓冲余量秒数' },
  { key: 'speed', label: '网速', desc: 'hls.js 当前带宽估算值' },
  { key: 'quality', label: '档位', desc: 'HLS 多档清晰度的当前档位序号' },
  { key: 'dropped', label: '掉帧', desc: '累计掉帧数' },
  { key: 'live', label: '直播延迟', desc: '仅直播流生效，点播不显示' }
]

/** HLS 前向缓冲档位，播放设置面板与设置页共用 settings.bufferSec */
const BUF_OPTIONS: { sec: number; label: string; desc: string }[] = [
  { sec: 30, label: '30 秒', desc: '标准，日常播放默认' },
  { sec: 60, label: '60 秒', desc: '大缓冲，适合高码率 4K 容易卡的情况' },
  { sec: 120, label: '120 秒', desc: '超大缓冲，网络稳定时更抗抖动' },
  { sec: 240, label: '240 秒', desc: '超长缓冲，适合长时间网络波动或高码率片源' },
  { sec: 360, label: '360 秒', desc: '极限缓冲，提前预取更多内容，占用更多内存和带宽' }
]

interface StatData {
  fps: number | null
  kbps: number | null
  width: number
  height: number
  levelIdx: number
  levelCount: number
  levelHeight: number
  buffer: number
  dropped: number
  speedKbps: number | null
  latency: number | null
}

const EMPTY_STAT_DATA: StatData = {
  fps: null,
  kbps: null,
  width: 0,
  height: 0,
  levelIdx: 0,
  levelCount: 0,
  levelHeight: 0,
  buffer: 0,
  dropped: 0,
  speedKbps: null,
  latency: null
}

function readStatPrefs(): StatPrefs {
  const prefs: StatPrefs = { ...DEFAULT_STAT_PREFS }
  try {
    const raw = localStorage.getItem(STAT_PREFS_KEY)
    // 新 key 不存在时按默认值初始化；旧 smx.stats 组合项配置不迁移
    if (!raw) {
      localStorage.setItem(STAT_PREFS_KEY, JSON.stringify(prefs))
      return prefs
    }
    const obj = JSON.parse(raw) as Record<string, unknown> | null
    if (obj && typeof obj === 'object') {
      for (const key of STAT_KEYS) {
        if (typeof obj[key] === 'boolean') prefs[key] = obj[key] as boolean
      }
    }
    const cleaned = JSON.stringify(prefs)
    if (cleaned !== raw) localStorage.setItem(STAT_PREFS_KEY, cleaned)
  } catch {
    try {
      localStorage.setItem(STAT_PREFS_KEY, JSON.stringify(DEFAULT_STAT_PREFS))
    } catch {
      /* ignore */
    }
    return { ...DEFAULT_STAT_PREFS }
  }
  return prefs
}

function readStatOpacity(): number {
  try {
    const raw = localStorage.getItem(STAT_OPACITY_KEY)
    if (raw != null && raw !== '') {
      const n = Number(raw)
      if (Number.isFinite(n)) return clampStatOpacity(Math.round(n / 5) * 5)
    }
  } catch {
    /* ignore */
  }
  return 30
}

function clampStatOpacity(v: number): number {
  return Math.min(100, Math.max(10, v))
}

function fmtStatKbps(v: number | null): string {
  if (v == null || !Number.isFinite(v)) return '—'
  if (v >= 1000) return `${(v / 1000).toFixed(2)} Mbps`
  return `${Math.max(0, Math.round(v))} kbps`
}

/**
 * 实时信息每秒采样独立成 memo 子组件：只刷新顶部胶囊，
 * 不再触发整个 Player / 底栏 / 进度条每秒重渲染。
 */
const PlayerStats = memo(function PlayerStats({
  art,
  prefs,
  opacity,
  hudRef
}: {
  art: Artplayer | null
  prefs: StatPrefs
  opacity: number
  hudRef: { current: HTMLDivElement | null }
}): JSX.Element {
  const [statData, setStatData] = useState<StatData>(EMPTY_STAT_DATA)
  const anyPref = Object.values(prefs).some(Boolean)

  useEffect(() => {
    if (!art || !anyPref) {
      setStatData(EMPTY_STAT_DATA)
      return
    }
    let alive = true
    let lastTs = performance.now()
    let lastFrames: number | null = null
    const sample = (): void => {
      if (!alive) return
      try {
        const v = art.video
        if (!v) return
        const now = performance.now()
        const dt = (now - lastTs) / 1000
        lastTs = now
        const q = typeof v.getVideoPlaybackQuality === 'function' ? v.getVideoPlaybackQuality() : null
        const frames = q ? q.totalVideoFrames : null
        let fps: number | null = null
        if (!art.playing) {
          fps = 0
          lastFrames = frames
        } else if (frames != null) {
          if (lastFrames != null && dt > 0.2) {
            fps = Math.max(0, (frames - lastFrames) / dt)
          }
          lastFrames = frames
        }
        let buf = 0
        try {
          const ranges = v.buffered
          for (let i = 0; i < ranges.length; i++) {
            if (ranges.start(i) <= v.currentTime + 0.25 && ranges.end(i) >= v.currentTime) {
              buf = Math.max(0, ranges.end(i) - v.currentTime)
              break
            }
          }
        } catch {
          /* ignore */
        }
        const hls = (art as unknown as { __hls?: Hls }).__hls
        let kbps: number | null = null
        let levelIdx = 0
        let levelCount = 0
        let levelHeight = 0
        let speedKbps: number | null = null
        let latency: number | null = null
        if (hls) {
          const idx =
            hls.currentLevel >= 0
              ? hls.currentLevel
              : hls.loadLevel >= 0
                ? hls.loadLevel
                : hls.nextLevel
          levelCount = hls.levels?.length ?? 0
          const lv = idx >= 0 ? hls.levels?.[idx] : undefined
          if (lv) {
            levelIdx = idx + 1
            levelHeight = lv.height || 0
            if (lv.bitrate > 0) kbps = lv.bitrate / 1000
          }
          if (kbps == null) {
            const br = hls.levels?.[idx]?.bitrate || hls.bandwidthEstimate || 0
            if (br > 0) kbps = br / 1000
          }
          if (hls.bandwidthEstimate > 0) speedKbps = hls.bandwidthEstimate / 1000
          try {
            if (hls.levels?.[0]?.details?.live && Number.isFinite(hls.latency)) {
              latency = Math.max(0, hls.latency)
            }
          } catch {
            /* ignore */
          }
        }
        setStatData({
          fps,
          kbps,
          width: v.videoWidth || 0,
          height: v.videoHeight || 0,
          levelIdx,
          levelCount,
          levelHeight,
          buffer: buf,
          dropped: q?.droppedVideoFrames ?? 0,
          speedKbps,
          latency
        })
      } catch {
        /* 播放器销毁中，忽略 */
      }
    }
    sample()
    const timer = window.setInterval(sample, 1000)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [art, anyPref])

  const hasContent =
    prefs.fps ||
    prefs.bitrate ||
    prefs.resolution ||
    prefs.buffer ||
    prefs.speed ||
    prefs.quality ||
    prefs.dropped ||
    (prefs.live && statData.latency != null)

  return (
    <div
      className={`player-stats${hasContent ? '' : ' is-empty'}`}
      ref={hudRef}
      style={{ opacity }}
      aria-label="实时信息"
      aria-hidden={!hasContent}
    >
      {prefs.fps ? (
        <div className="pb-stats-row">
          <span>
            帧数{' '}
            <b>
              {statData.fps == null
                ? '—'
                : statData.fps >= 10
                  ? String(Math.round(statData.fps))
                  : statData.fps.toFixed(1)}
            </b>
          </span>
        </div>
      ) : null}
      {prefs.bitrate ? (
        <div className="pb-stats-row">
          <span>
            码率 <b>{fmtStatKbps(statData.kbps)}</b>
          </span>
        </div>
      ) : null}
      {prefs.resolution ? (
        <div className="pb-stats-row">
          <span>
            分辨率 <b>{statData.width > 0 && statData.height > 0 ? `${statData.width}×${statData.height}` : '—'}</b>
          </span>
        </div>
      ) : null}
      {prefs.buffer ? (
        <div className="pb-stats-row">
          <span>
            缓冲 <b>{statData.buffer.toFixed(1)}s</b>
          </span>
        </div>
      ) : null}
      {prefs.speed ? (
        <div className="pb-stats-row">
          <span>
            网速 <b>{fmtStatKbps(statData.speedKbps)}</b>
          </span>
        </div>
      ) : null}
      {prefs.quality ? (
        <div className="pb-stats-row">
          <span>
            档位{' '}
            <b>
              {statData.levelCount > 1 && statData.levelIdx > 0
                ? `${statData.levelIdx}/${statData.levelCount}${
                    statData.levelHeight ? ` · ${statData.levelHeight}P` : ''
                  }`
                : '—'}
            </b>
          </span>
        </div>
      ) : null}
      {prefs.dropped ? (
        <div className="pb-stats-row">
          <span>
            掉帧 <b>{statData.dropped}</b>
          </span>
        </div>
      ) : null}
      {prefs.live && statData.latency != null ? (
        <div className="pb-stats-row">
          <span>
            直播延迟 <b>{statData.latency.toFixed(1)}s</b>
          </span>
        </div>
      ) : null}
    </div>
  )
})

/** 其它片源分批追加：只增不删，避免后续批次/最终收口把已有候选冲掉 */
function mergeOtherSources(prev: Vod[], next: Vod[]): Vod[] {
  if (!next.length) return prev
  const seen = new Set(prev.map((o) => `${o.siteId}\u0000${o.vodId}`))
  let out: Vod[] | null = null
  for (const o of next) {
    const key = `${o.siteId}\u0000${o.vodId}`
    if (seen.has(key)) continue
    if (!out) out = [...prev]
    seen.add(key)
    out.push(o)
  }
  return out ?? prev
}

const clampNum = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))
function readStoredBrightness(): number {
  try {
    const n = Number(localStorage.getItem(BRIGHT_KEY))
    if (Number.isFinite(n) && n >= 0 && n <= 1) return n
  } catch {
    /* ignore */
  }
  return 1
}

/** m3u8 走 hls.js，并带上 Referer（不少 CDN 会校验来源） */
function hlsLoader(
  referer?: string,
  onFatal?: (reason: string) => void,
  opts?: { bufferSec?: number; local?: boolean; decodeMode?: 'hw' | 'sw' },
  extraHeaders?: Record<string, string>
) {
  return function play(video: HTMLVideoElement, url: string, art: Artplayer): void {
    const host = art as Artplayer & { __hls?: Hls }
    if (host.__hls) {
      host.__hls.destroy()
      host.__hls = undefined
    }
    if (!Hls.isSupported()) {
      if (video.canPlayType('application/vnd.apple.mpegurl')) video.src = url
      else art.notice.show = '这个环境不支持 HLS'
      return
    }
    const bufSec = Math.max(20, Math.min(360, Number(opts?.bufferSec) || 30))
    const local = Boolean(opts?.local)
    const soft = opts?.decodeMode === 'sw'
    const hls = new Hls({
      maxBufferLength: bufSec,
      maxMaxBufferLength: Math.max(bufSec * 2, 60),
      backBufferLength: Math.min(30, bufSec),
      // 分片给足容错时间；慢源先重试补上，别一超时就掉片
      manifestLoadingTimeOut: 15000,
      manifestLoadingMaxRetry: 2,
      levelLoadingMaxRetry: 2,
      fragLoadingTimeOut: 30000,
      fragLoadingMaxRetry: 4,
      fragLoadingRetryDelay: 600,
      startFragPrefetch: true,
      // 手机/平板网络通常只有几 Mbps，开局先按偏低网速估算，靠真实加载耗时自适应升档
      abrEwmaDefaultEstimate: 1_500_000,
      // 兼容软解：关掉 Worker 多线程与激进预取，个别老设备/奇怪编码更稳
      enableWorker: !soft,
      maxStarvationDelay: soft ? 2 : 4,
      maxLoadingDelay: soft ? 2 : 4,
      // 安卓端走原生 HTTP，绕开 WebView 的 CORS / 防盗链；本地缓存地址直接用默认加载器
      loader: local ? undefined : makeNativeLoader(referer, extraHeaders),
      xhrSetup: (referer || extraHeaders) && !local
        ? (xhr): void => {
            try {
              if (extraHeaders) {
                for (const [k, v] of Object.entries(extraHeaders)) xhr.setRequestHeader(k, v)
              }
              if (referer && !Object.keys(extraHeaders ?? {}).some((k) => k.toLowerCase() === 'referer')) {
                xhr.setRequestHeader('Referer', referer)
              }
            } catch {
              /* 某些环境禁止设置，忽略 */
            }
          }
        : undefined
    })
    hls.loadSource(url)
    hls.attachMedia(video)
    host.__hls = hls

    // 多档清晰度不再直接钉死最高档：手机上 4K 档动辄 10Mbps 以上，免费源根本喂不满。
    // 交给 ABR 按真实网速升降，并把自动选档上限压到 1080p（如果有更低档就选不高于 1080p 的最高档）。
    hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
      if (data.levels.length < 2) return
      let cap = 0
      let score = -1
      data.levels.forEach((lv, i) => {
        const h = lv.height ?? 0
        if (h > 1080) return
        const s = h * 1e6 + (lv.bitrate ?? 0)
        if (s > score) {
          score = s
          cap = i
        }
      })
      hls.autoLevelCapping = cap
    })

    let recovered = 0
    hls.on(Hls.Events.ERROR, (_e, data) => {
      if (!data.fatal) return
      if (recovered < 2) {
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          recovered++
          hls.startLoad()
          return
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          recovered++
          hls.recoverMediaError()
          return
        }
      }
      art.notice.show = `播放出错：${data.details}`
      console.error(`[hls] ${data.type}/${data.details}`, data.error ?? '')
      onFatal?.(`这条线路播放中断（${data.details}）`)
    })

    art.on('destroy', () => hls.destroy())
  }
}

/**
 * 横滑 / 拖动进度条时的目标帧预览：用同一条播放地址另起一个静音 video，
 * 暂停后跳到目标时间点直接显示该帧，不抓主画面当前帧，也不画 canvas 避免跨域污染。
 * HLS 走第二个 hls.js 实例，并复用安卓原生 HTTP loader 绕过 CORS / 防盗链。
 * 进入播放页就先预拉清单（不加载分片），首次拖动时直接从手指位置起播分片，缩短首帧等待。
 */
function SeekFramePreview(props: {
  url: string
  referer?: string
  active: boolean
  time: number
}): JSX.Element {
  const { url, referer, active, time } = props
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const hlsRef = useRef<Hls | null>(null)
  const startedRef = useRef(false)
  const manifestReadyRef = useRef(false)
  const loadStartedRef = useRef(false)
  const wantLoadRef = useRef(false)
  const readyRef = useRef(false)
  const seekingRef = useRef(false)
  const activeRef = useRef(active)
  activeRef.current = active
  const wasActiveRef = useRef(false)
  const timerRef = useRef<number | null>(null)
  const desiredRef = useRef(time)
  desiredRef.current = time
  const [ready, setReady] = useState(false)
  const [frameReady, setFrameReady] = useState(false)
  const [failed, setFailed] = useState(false)

  const clampTarget = (v: HTMLVideoElement, t: number): number => {
    const d = v.duration
    if (Number.isFinite(d) && d > 0) return clampNum(t, 0, Math.max(0, d - 0.05))
    return Math.max(0, Number.isFinite(t) ? t : 0)
  }

  // 预拉清单后先不下载分片；真正开始拖动时再从手指所在位置启动 HLS 分片加载。
  const ensureLoad = useCallback((): void => {
    wantLoadRef.current = true
    const hls = hlsRef.current
    if (!hls || loadStartedRef.current || !manifestReadyRef.current) return
    loadStartedRef.current = true
    const target = Math.max(0, Number.isFinite(desiredRef.current) ? desiredRef.current : 0)
    try {
      hls.startLoad(target)
    } catch {
      loadStartedRef.current = false
    }
  }, [])

  // 单次跳转串行执行：seek 进行中只记录最新目标，等上一次 seeked 后再追最新目标，
  // 避免手指连续滑动时每 90ms 重开一次 HLS 分片请求、每次都把上一次请求打断。
  const seekTo = useCallback((t: number): void => {
    const v = videoRef.current
    if (!v || !readyRef.current || !Number.isFinite(t)) return
    const target = clampTarget(v, t)
    if (Math.abs(v.currentTime - target) < 0.3) {
      // 刻度已经落在目标附近时不要再设一次 currentTime：
      // 首次起播时 loadedmetadata 阶段 readyState 还不到 2，重复 seek 会白等一轮分片。
      seekingRef.current = false
      if (v.readyState >= 2) setFrameReady(true)
      return
    }
    if (seekingRef.current) return
    seekingRef.current = true
    try {
      v.pause()
      v.currentTime = target
    } catch {
      seekingRef.current = false
    }
  }, [])

  const chaseLatest = useCallback((fromSeeked: boolean): void => {
    const v = videoRef.current
    if (!v) return
    if (fromSeeked) seekingRef.current = false
    if (!activeRef.current) return
    const target = clampTarget(v, desiredRef.current)
    // 只要能确认已经到达过真实目标分片（不是片头 0 秒假帧），就先展示这帧，
    // 连续拖动时不必等手指停下或精确追平当前 HUD 才出图。
    if (fromSeeked && v.readyState >= 2 && (v.currentTime > 0.5 || target <= 1)) {
      setFrameReady(true)
    }
    if (v.readyState >= 2 && Math.abs(v.currentTime - target) < 0.4) {
      setFrameReady(true)
      return
    }
    if (!seekingRef.current) seekTo(desiredRef.current)
  }, [seekTo])

  // 换集 / 换源时销毁旧预览实例
  useEffect(() => {
    return () => {
      const hls = hlsRef.current
      hlsRef.current = null
      if (hls) {
        try {
          hls.destroy()
        } catch {
          /* ignore */
        }
      }
      const v = videoRef.current
      if (v) {
        try {
          v.pause()
          v.removeAttribute('src')
          v.load()
        } catch {
          /* ignore */
        }
      }
      startedRef.current = false
      manifestReadyRef.current = false
      loadStartedRef.current = false
      wantLoadRef.current = false
      readyRef.current = false
      seekingRef.current = false
      if (timerRef.current != null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
      setReady(false)
      setFrameReady(false)
      setFailed(false)
    }
  }, [url, referer])

  useEffect(() => {
    return () => {
      if (timerRef.current != null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    if (!url || startedRef.current) return
    startedRef.current = true
    readyRef.current = false
    seekingRef.current = false
    manifestReadyRef.current = false
    loadStartedRef.current = false
    wantLoadRef.current = false
    setReady(false)
    setFrameReady(false)
    setFailed(false)
    const v = videoRef.current
    if (!v) return
    const isHls = /\.m3u8(\?|$)/i.test(url)
    const localNode = /^https?:\/\/localhost\/_capacitor_(file|content)_\//i.test(url)
    if (!isHls) {
      v.preload = 'metadata'
      v.src = url
      v.load()
      return
    }
    if (Hls.isSupported()) {
      const hls = new Hls({
        // 进入播放页只预拉清单，不拉分片；首次拖动时再调用 startLoad(手指位置)
        autoStartLoad: false,
        // 预览图优先用最低清晰度分片，体积小、seek 更快
        startLevel: 0,
        maxBufferLength: 2,
        maxMaxBufferLength: 4,
        backBufferLength: 0,
        manifestLoadingTimeOut: 12000,
        manifestLoadingMaxRetry: 2,
        levelLoadingMaxRetry: 2,
        fragLoadingTimeOut: 22000,
        fragLoadingMaxRetry: 3,
        fragLoadingRetryDelay: 500,
        abrEwmaDefaultEstimate: 1_500_000,
        loader: localNode ? undefined : makeNativeLoader(referer),
        xhrSetup:
          referer && !localNode
            ? (xhr): void => {
                try {
                  xhr.setRequestHeader('Referer', referer)
                } catch {
                  /* ignore */
                }
              }
            : undefined
      })
      hlsRef.current = hls
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        manifestReadyRef.current = true
        if (wantLoadRef.current || activeRef.current) ensureLoad()
      })
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (data.fatal) setFailed(true)
      })
      hls.loadSource(url)
      hls.attachMedia(v)
    } else if (v.canPlayType('application/vnd.apple.mpegurl')) {
      v.src = url
      v.load()
    } else {
      setFailed(true)
    }
  }, [url, referer, ensureLoad])

  // 目标时间变化时节流跳转，拖动过程中持续同步到手指所在位置。
  // 注意不能用会被每次 time 更新重置的 debounce，否则连续滑动时永远等不到定时器触发。
  useEffect(() => {
    const v = videoRef.current
    if (!active) {
      wasActiveRef.current = false
      if (timerRef.current != null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
      v?.pause()
      return
    }
    if (!wasActiveRef.current) {
      wasActiveRef.current = true
      setFrameReady(false)
    }
    ensureLoad()
    if (!readyRef.current) return
    if (timerRef.current != null) return
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      if (activeRef.current) seekTo(desiredRef.current)
    }, 90)
  }, [active, time, ready, seekTo, ensureLoad])

  const onReady = (): void => {
    if (!readyRef.current) {
      readyRef.current = true
      setReady(true)
    }
    if (activeRef.current) chaseLatest(false)
  }

  const onSeeked = (): void => {
    chaseLatest(true)
  }

  return (
    <div className="pspv-thumb">
      <video
        ref={videoRef}
        muted
        playsInline
        preload="auto"
        style={{ opacity: frameReady ? 1 : 0 }}
        onLoadedMetadata={onReady}
        onLoadedData={onReady}
        onCanPlay={onReady}
        onSeeked={onSeeked}
        onError={() => setFailed(true)}
      />
      {!frameReady && !failed ? <span className="pspv-thumb-tip">正在获取画面…</span> : null}
      {failed ? <span className="pspv-thumb-tip">当前片源取不到预览画面</span> : null}
    </div>
  )
}

/** 控制条图标：走统一图标库（sprite 已内联进 index.html，id = i-<槽位名>） */
const ICON_PATH = {
  left: 'chevron-left',
  right: 'chevron-right',
  /** 上一集 */
  skipPrev: 'skip-prev',
  /** 下一集 */
  skipNext: 'skip-next',
  /** 小窗 */
  windowMini: 'window-mini',
  /** 下载 */
  download: 'download',
  layers: 'layers',
  /** 横竖屏切换 */
  rotate: 'rotate'
} as const

/** 字符串场景下的统一图标：sprite 里取 <symbol id="i-xxx"> */
function ctlSvg(icon: keyof typeof ICON_PATH, size: number, weight: number): string {
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${weight}" stroke-linecap="round" stroke-linejoin="round"><use href="#i-${ICON_PATH[icon]}"/></svg>`
}

function ctlHtml(icon: keyof typeof ICON_PATH, label: string): string {
  const svg = ctlSvg(icon, 15, 1.7)
  return `<span class="mx-ctl">${svg}<span class="mx-ctl-txt">${label}</span></span>`
}

/** 选集/片源：纯文字两行叠加显示，选集在上、片源在下 */
function ctlTextHtml(label: string): string {
  const parts = label.split('/').map((s) => `<span>${s}</span>`).join('')
  return `<span class="mx-ctl mx-ctl-text-only"><span class="mx-ctl-txt mx-ctl-stack">${parts}</span></span>`
}

/** 倍速滑杆：0.1x ~ 5x 横向对数刻度，1x 附近磁吸归正并轻振一次；左右加减按钮每次 0.1x */
const RATE_MIN = 0.1
const RATE_MAX = 5
const RATE_STEP = 0.1
/** 手柄热键 / 长按调速用的离散档位 */
const PLAY_RATES = [0.1, 0.5, 1, 2, 3, 5] as const
const RATE_KEY = 'smx.playbackRate'
/** 长按调速档位：1x 以上整数档，1x 以下 0.7/0.5/0.3/0.1 */
const HOLD_SPEED_LEVELS = [0.1, 0.3, 0.5, 0.7, 1, 2, 3, 4, 5] as const
const BG_KEY = 'smx.backgroundPlay'
function rateLabel(r: number): string {
  return `${Math.round(r * 10) / 10}x`
}
function clampPlaybackRate(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 1
  return Math.max(RATE_MIN, Math.min(RATE_MAX, Math.round(v * 10) / 10))
}
function speedRatioFromRate(v: number): number {
  const n = Math.max(RATE_MIN, Math.min(RATE_MAX, v))
  return Math.log(n / RATE_MIN) / Math.log(RATE_MAX / RATE_MIN)
}
function rateFromSpeedRatio(ratio: number): number {
  const p = Math.max(0, Math.min(1, ratio))
  // 两端留一点吸附区间，拖到最左/最右必达 0.1x / 5x
  if (p <= 0.015) return RATE_MIN
  if (p >= 0.985) return RATE_MAX
  const raw = RATE_MIN * Math.pow(RATE_MAX / RATE_MIN, p)
  // 1x 附近做小范围磁吸，拖回 1x 时更容易归正
  if (raw >= 0.94 && raw <= 1.06) return 1
  return clampPlaybackRate(raw)
}
function ctlRateHtml(r: number): string {
  return `<span class="mx-ctl mx-rate"><b class="mx-rate-txt">${rateLabel(r)}</b></span>`
}

/** 只有图标的按钮（上一集 / 下一集） */
function ctlIcon(icon: keyof typeof ICON_PATH): string {
  const svg = ctlSvg(icon, 18, 1.8)
  return `<span class="mx-ctl mx-ctl-ico">${svg}</span>`
}

/** 齿轮角标（设置按钮右下角）：实心齿轮，缩到 12.5px 也读得出是齿轮 */
const GEAR =
  'M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z'

/** 开关按钮右下角的小标记：开着才挂对勾，关着干脆不渲染角标 */
function dmFlagSvg(): string {
  return `<svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="3.8" stroke-linecap="round" stroke-linejoin="round"><use href="#i-check"/></svg>`
}

/**
 * 弹幕按钮：一个「弹」字，右下角压一枚小圆徽章区分身份——
 * 开关只在开启时挂蓝底对勾（关掉整个角标不渲染），设置挂深灰底实心齿轮。
 */
function dmCtlHtml(kind: 'switch' | 'gear', on: boolean): string {
  const mark =
    kind === 'gear'
      ? `<em class="mx-dm-flag gear"><svg viewBox="0 0 24 24" width="12.5" height="12.5" fill="currentColor" stroke="none"><path d="${GEAR}"/></svg></em>`
      : `<em class="mx-dm-flag dm-on">${on ? dmFlagSvg() : ''}</em>`
  return `<span class="mx-ctl"><span class="mx-dm-ic${on && kind === 'switch' ? ' on' : ''}${
    kind === 'gear' ? ' gear' : ''
  }"><i>弹</i>${mark}</span></span>`
}

/** ctl.add 返回的是内层节点，按钮的开关态要挂在外层 .art-control 上，按名字取 */
function ctlEl(name: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`.art-control-${name}`)
}

/** 弹幕站点代号 → 人看的名字 */
const DM_SOURCE_CN: Record<string, string> = {
  bilibili: 'B站',
  tencent: '腾讯视频',
  youku: '优酷',
  iqiyi: '爱奇艺',
  imgo: '芒果TV',
  migu: '咪咕视频',
  sohu: '搜狐视频',
  leshi: '乐视',
  xigua: '西瓜视频',
  local: '内置聚合',
  dandan: '弹弹play',
  animeko: 'Animeko',
  renren: '人人视频',
  hanjutv: '韩剧TV',
  douban: '豆瓣',
  maiduidui: '埋堆堆',
  aiyifan: '爱壹帆',
  hongguo: '红果'
}

function escHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;'
  )
}

function hitSourceLabel(h: DanmakuHit): string {
  if (h.provider === 'dandan') return '弹弹play'
  if (h.source) return DM_SOURCE_CN[h.source] ?? h.source
  return '内置聚合'
}

/**
 * 弹幕按钮左边那行小字：本集共有 N 条弹幕（来源为 xx）。
 * 拿不到就说明卡在哪，别把 0 条当成"这集没人发"。
 */
function dmInfoHtml(dm: DanmakuResult | null, dmOn: boolean): string {
  if (!dm) return '<span class="mx-dm-info dim">弹幕加载中…</span>'
  if (!dm.ok) {
    return `<span class="mx-dm-info dim">${escHtml(dm.error || '暂无弹幕')}</span>`
  }
  const list = dm.sources?.length ? dm.sources : dm.source ? [dm.source] : []
  const names = list.map((s) => escHtml(DM_SOURCE_CN[s] ?? s))
  const src = names.length
    ? `（来源为 ${names.slice(0, 2).join(' + ')}${names.length > 2 ? ` 等 ${names.length} 个站` : ''}）`
    : ''
  return `<span class="mx-dm-info${dmOn ? '' : ' off'}">本集共有 ${dm.count} 条弹幕${src}</span>`
}

/** 弹幕时间校准：步进 2 秒，正数=延后，负数=提前，限制在 ±120 秒 */
const DM_DELAY_STEP = 2
const DM_DELAY_MAX = 120

function clampDmDelay(sec: number): number {
  if (!Number.isFinite(sec)) return 0
  return Math.max(-DM_DELAY_MAX, Math.min(DM_DELAY_MAX, Math.round(sec)))
}

function dmDelayLabel(sec: number): string {
  const v = clampDmDelay(sec)
  if (v === 0) return '0s'
  return v > 0 ? `延后 ${v}s` : `提前 ${-v}s`
}

function dmDelayHtml(sec: number): string {
  const v = clampDmDelay(sec)
  const label = dmDelayLabel(v)
  return (
    `<span class="mx-ctl"><span class="mx-dmo${v !== 0 ? ' on' : ''}" role="group" aria-label="弹幕时间校准">` +
    `<button type="button" class="mx-dmo-btn mx-dmo-minus" data-dmo="minus" aria-label="弹幕提前 2 秒" title="弹幕提前 2 秒（偏移减 2 秒）">−</button>` +
    `<button type="button" class="mx-dmo-btn mx-dmo-mid" data-dmo="reset" aria-label="弹幕时间校准：${label}，点按归零" title="${v === 0 ? '弹幕时间已归位（0s）' : `当前${label}，点按归零`}">${label}</button>` +
    `<button type="button" class="mx-dmo-btn mx-dmo-plus" data-dmo="plus" aria-label="弹幕延后 2 秒" title="弹幕延后 2 秒（偏移加 2 秒）">+</button>` +
    `</span></span>`
  )
}

function syncDmDelayCtl(host: HTMLElement | null | undefined, sec: number): void {
  if (!host) return
  const v = clampDmDelay(sec)
  const label = dmDelayLabel(v)
  const pill = host.querySelector<HTMLElement>('.mx-dmo')
  if (pill) pill.classList.toggle('on', v !== 0)
  const mid = host.querySelector<HTMLElement>('.mx-dmo-mid')
  if (mid) {
    mid.textContent = label
    mid.setAttribute('aria-label', `弹幕时间校准：${label}，点按归零`)
    mid.setAttribute('title', v === 0 ? '弹幕时间已归位（0s）' : `当前${label}，点按归零`)
  }
  host.querySelector<HTMLElement>('.mx-dmo-minus')?.classList.toggle('at-limit', v <= -DM_DELAY_MAX)
  host.querySelector<HTMLElement>('.mx-dmo-plus')?.classList.toggle('at-limit', v >= DM_DELAY_MAX)
}

/** 面板里的数字输入：输入过程中保留草稿，避免 10~80 的 min 把「15」第一下就夹成 10 */
function DmxNumberInput(props: {
  value: number
  min: number
  max: number
  step?: number
  onChange: (v: number) => void
}): JSX.Element {
  const { value, min, max, step = 1, onChange } = props
  const [draft, setDraft] = useState(String(value))
  const focusedRef = useRef(false)
  useEffect(() => {
    if (!focusedRef.current) setDraft(String(value))
  }, [value])
  const clamp = (n: number): number => Math.max(min, Math.min(max, Math.round(n)))
  const push = (raw: string, final: boolean): void => {
    if (raw.trim() === '') {
      if (final) setDraft(String(clamp(value)))
      return
    }
    const n = Number(raw)
    if (!Number.isFinite(n)) return
    if (final) {
      const c = clamp(n)
      setDraft(String(c))
      if (c !== value) onChange(c)
      return
    }
    // 输入中途只提交已经落在合法区间的数，像先敲「1」再敲「5」不会被夹成 10
    if (n >= min && n <= max) {
      const c = Math.round(n)
      if (c !== value) onChange(c)
    }
  }
  return (
    <input
      className="dms-input dmx-num"
      type="number"
      min={min}
      max={max}
      step={step}
      value={draft}
      onFocus={(e) => {
        focusedRef.current = true
        setDraft(e.target.value)
      }}
      onChange={(e) => {
        setDraft(e.target.value)
        push(e.target.value, false)
      }}
      onBlur={(e) => {
        focusedRef.current = false
        push(e.target.value, true)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
      }}
    />
  )
}

/** 面板里的一条滑杆设置 */
function DmxSlider(props: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  unit?: string
  onChange: (v: number) => void
}): JSX.Element {
  const pct = Math.max(0, Math.min(100, ((props.value - props.min) / Math.max(1, props.max - props.min)) * 100))
  return (
    <div className="dmx-card">
      <div className="dmx-card-head">
        <span>{props.label}</span>
        <b className="dmx-pill">
          {props.value}
          {props.unit ?? ''}
        </b>
      </div>
      <div className="dmx-slider" style={{ '--pct': `${pct}%` } as CSSProperties}>
        <div className="dmx-ticks" />
        <div className="dmx-track" aria-hidden="true">
          <i />
        </div>
        <input
          type="range"
          min={props.min}
          max={props.max}
          step={props.step ?? 1}
          value={props.value}
          onChange={(e) => props.onChange(Number(e.target.value))}
        />
      </div>
    </div>
  )
}

export function Player(): JSX.Element {
  const { siteId = '', vodId = '', line = '0', ep = '0' } = useParams()
  const lineIndex = Number(line) || 0
  const epIndex = Number(ep) || 0
  const playRouteKey = `${siteId}|${vodId}|${lineIndex}|${epIndex}`
  const navigate = useNavigate()
  /** 片名可以从 URL 带过来：源站整个挂了也有名字去别的站找 */
  const nameFromUrl = new URLSearchParams(useLocation().search).get('n') ?? ''

  const history = useStore((s) => s.history)
  const settings = useStore((s) => s.settings)
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const autoNext = settings.autoNext
  const dmOn = settings.danmaku
  const dmOnlyDandan = settings.danmakuOnlyDandan === true

  const [payload, setPayload] = useState<PlayPayload | null>(null)
  const [others, setOthers] = useState<Vod[]>([])
  /** 换片源面板：各站点对当前集的实测结果，key 含当前站点/集数/候选站点 */
  const [sourceProbes, setSourceProbes] = useState<Record<string, SourceProbeInfo>>({})
  const [sourceProbeTick, setSourceProbeTick] = useState(0)
  /** 每打开一次换片源抽屉就开新一轮实时测速，不复用上一轮缓存 */
  const sourceProbeRunRef = useRef(0)
  const sourceProbeActiveRef = useRef<Set<string>>(new Set())
  const sourceProbeDoneRef = useRef<Set<string>>(new Set())
  const sourceProbeQueueRef = useRef<{ vod: Vod; key: string }[]>([])
  const sourceProbeWorkersRef = useRef(0)
  /** 起播浮层备选源的可播性探测结果，key = siteId|vodId|lineIndex */
  const [quickProbes, setQuickProbes] = useState<Record<string, SourceProbeInfo>>({})
  const quickProbeCacheRef = useRef<Map<string, { at: number; info: SourceProbeInfo }>>(new Map())
  /** 当前 payload 属于哪次路由请求，避免换站点时拿上一站的探测结果误切 */
  const payloadRouteRef = useRef('')
  /** 站点健康度账本：绿色候选排序时按站点健康度分排序 */
  const [siteHealth, setSiteHealth] = useState<Record<string, SiteHealth>>({})
  /** 3 秒宽限到点时读取最新最优的绿色候选 */
  const quickGreenRef = useRef<{ name: string; go: () => void; routeKey: string }[]>([])
  /** 当前路由已经自动切过一次，等换路由后重新获得机会 */
  const quickAutoSwappedRef = useRef(false)
  /** 同一轮卡顿里已经尝试过的线路，跨自动换源保留，避免几个慢源之间来回循环 */
  const quickAutoTriedRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    let alive = true
    void window.api.subs
      .health()
      .then((list) => {
        if (!alive) return
        const map: Record<string, SiteHealth> = {}
        for (const h of list || []) if (h?.id) map[h.id] = h
        setSiteHealth(map)
      })
      .catch(() => {
        /* 读不到健康度时按默认 0.6 排序 */
      })
    return () => {
      alive = false
    }
  }, [])
  const [art, setArt] = useState<Artplayer | null>(null)
  const [dm, setDm] = useState<DanmakuResult | null>(null)
  const [error, setError] = useState('')
  const [retryTick, setRetryTick] = useState(0)
  const [hint, setHint] = useState('')
  /** 自动换源时给 loading 页一句人话，别让人对着黑屏猜 */
  const [swapNote, setSwapNote] = useState('')
  const [drawer, setDrawer] = useState(false)
  const [tab, setTab] = useState<'ep' | 'src'>('ep')
  const [epAsc, setEpAsc] = useState(true)
  const [dmPanel, setDmPanel] = useState(false)
  /** 选集 / 弹幕设置两个底部浮层的下滑关闭：只认顶部标题条那一条，不抢内容区的滚动 */
  const sheetRef = useRef<HTMLElement | null>(null)
  const sheetGrabRef = useRef<HTMLDivElement | null>(null)
  const drawerBodyRef = useRef<HTMLDivElement | null>(null)
  const dmPanelRef = useRef<HTMLDivElement | null>(null)
  const dmGrabRef = useRef<HTMLDivElement | null>(null)
  useSwipeDismiss(sheetRef, () => setDrawer(false), { axis: 'y', handle: sheetGrabRef })
  useSwipeDismiss(dmPanelRef, () => setDmPanel(false), {
    axis: 'y',
    handle: dmGrabRef,
    animateOut: true,
    active: dmPanel
  })

  const [dmTab, setDmTab] = useState<'look' | 'play'>('look')
  /** 片名对不上时的手动搜索弹窗 */
  const [dmFind, setDmFind] = useState(false)
  const [findKw, setFindKw] = useState('')
  const [findHits, setFindHits] = useState<DanmakuHit[] | null>(null)
  const [findBusy, setFindBusy] = useState(false)
  const [findErr, setFindErr] = useState('')
  /** 播放页下载弹窗：和详情页一样按线路勾选集数 */
  const [dlOpen, setDlOpen] = useState(false)
  const [dlLineIdx, setDlLineIdx] = useState(0)
  const [dlSel, setDlSel] = useState<Set<number>>(new Set())
  const [dlBusy, setDlBusy] = useState(false)
  const [miniOn, setMiniOn] = useState(false)
  /** 后台播放：单击开启/关闭，双击立即退到后台并保持声音播放 */
  const [bgPlay, setBgPlay] = useState<boolean>(() => {
    try {
      return localStorage.getItem(BG_KEY) === '1'
    } catch {
      return false
    }
  })
  const bgRef = useRef(bgPlay)
  bgRef.current = bgPlay
  const bgTapRef = useRef<{ t: number; timer: number }>({ t: 0, timer: 0 })
  const bgWasPlayingRef = useRef(false)
  const bgManualPauseAtRef = useRef(0)
  const bgResumeTimerRef = useRef(0)
  /** 片头/片尾跳过点设置弹窗与自动跳过标记 */
  const [skipMenu, setSkipMenu] = useState(false)
  const skipLongAtRef = useRef(0)
  const introDoneRef = useRef(false)
  const outroDoneRef = useRef(false)
  const hintTimerRef = useRef(0)
  /** 弹幕时间校准偏移：正数=整体延后，负数=整体提前；不持久化，切集/线路/片源自动归零 */
  const [dmDelay, setDmDelay] = useState(0)
  const dmDelayRef = useRef(0)
  const dmDelayHintTimerRef = useRef(0)
  const applyDmDelay = (next: number, note = true): void => {
    const v = clampDmDelay(next)
    dmDelayRef.current = v
    setDmDelay(v)
    syncDmDelayCtl(ctlEl('mxDmOffset'), v)
    if (note) {
      const msg = v === 0 ? '弹幕时间已归位' : v > 0 ? `弹幕延后 ${v} 秒` : `弹幕提前 ${-v} 秒`
      window.clearTimeout(dmDelayHintTimerRef.current)
      window.clearTimeout(hintTimerRef.current)
      setHint(msg)
      dmDelayHintTimerRef.current = window.setTimeout(() => setHint(''), 3000)
    }
  }
  const nudgeDmDelay = (delta: number): void => {
    applyDmDelay(dmDelayRef.current + delta)
  }
  const resetDmDelay = (): void => {
    applyDmDelay(0)
  }
  useEffect(() => {
    dmDelayRef.current = 0
    setDmDelay(0)
    syncDmDelayCtl(ctlEl('mxDmOffset'), 0)
    window.clearTimeout(dmDelayHintTimerRef.current)
  }, [siteId, vodId, lineIndex, epIndex])
  const [titleMem, setTitleMem] = useState<TitleMem>({})  /** 悬浮齿轮：只收纳零碎播放按钮，固定在右下角 */
  const [gearOpen, setGearOpen] = useState(false)
  const [hiddenCtrls, setHiddenCtrls] = useState<Set<string>>(() => readHiddenCtrls())
  const hiddenCtrlsRef = useRef(hiddenCtrls)
  hiddenCtrlsRef.current = hiddenCtrls
  /** 实时信息八项独立开关（全局记忆，跨剧沿用） */
  const [statPrefs, setStatPrefs] = useState<StatPrefs>(readStatPrefs)
  const [statOpacity, setStatOpacity] = useState<number>(readStatOpacity)
  const statsRef = useRef<HTMLDivElement | null>(null)
  const anyStat = Object.values(statPrefs).some(Boolean)
  /** 外挂字幕 */
  const [subCues, setSubCues] = useState<SubtitleCue[]>([])
  const [subName, setSubName] = useState('')
  const [subPanel, setSubPanel] = useState(false)
  /** 当前播放倍速（点击倍速按钮弹出横向滑杆调整） */
  const [rate, setRate] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem(RATE_KEY))
      if (Number.isFinite(n) && n > 0) return clampPlaybackRate(n)
    } catch {
      /* ignore */
    }
    return 1
  })
  const rateRef = useRef(rate)
  rateRef.current = rate
  const [speedOpen, setSpeedOpen] = useState(false)
  const [speedPanelX, setSpeedPanelX] = useState(0)
  const speedTrackRef = useRef<HTMLDivElement>(null)
  const speedDragCleanupRef = useRef<(() => void) | null>(null)
  useEffect(() => {
    return () => {
      speedDragCleanupRef.current?.()
      speedDragCleanupRef.current = null
    }
  }, [])
  const measureSpeedPanelX = useCallback((): void => {
    const page = stageRef.current?.closest<HTMLElement>('.player-page')
    const btn = ctlEl('mxSpeed')
    if (!page || !btn) return
    const pr = page.getBoundingClientRect()
    const br = btn.getBoundingClientRect()
    if (pr.width <= 0 || br.width <= 0) return
    setSpeedPanelX(Math.round(br.left + br.width / 2 - pr.left))
  }, [])
  useEffect(() => {
    if (!speedOpen) return
    measureSpeedPanelX()
    window.addEventListener('resize', measureSpeedPanelX)
    window.addEventListener('orientationchange', measureSpeedPanelX)
    return () => {
      window.removeEventListener('resize', measureSpeedPanelX)
      window.removeEventListener('orientationchange', measureSpeedPanelX)
    }
  }, [speedOpen, measureSpeedPanelX])

  /* 缓冲档位改动同步到当前正在播的 Hls 实例，立即生效 */
  useEffect(() => {
    const sec = Math.max(20, Math.min(360, Number(settings.bufferSec) || 30))
    const hls = (art as unknown as { __hls?: Hls } | null)?.__hls
    if (hls) {
      try {
        hls.config.maxBufferLength = sec
        hls.config.maxMaxBufferLength = Math.max(sec * 2, 60)
        hls.config.backBufferLength = Math.min(30, sec)
      } catch {
        /* 播放器销毁中，忽略 */
      }
    }
  }, [settings.bufferSec, art])

  const toggleStat = (key: StatKey): void => {
    setStatPrefs((prev) => {
      const next = { ...prev, [key]: !prev[key] }
      try {
        localStorage.setItem(STAT_PREFS_KEY, JSON.stringify(next))
      } catch {
        /* 存不了就本次生效 */
      }
      return next
    })
  }

  const changeStatOpacity = (v: number): void => {
    const next = clampStatOpacity(Math.round(v / 5) * 5)
    setStatOpacity(next)
    try {
      localStorage.setItem(STAT_OPACITY_KEY, String(next))
    } catch {
      /* 存不了就本次生效 */
    }
  }

  /** 手势 HUD：横滑进度 / 左半屏亮度 / 右半屏音量 */
  const [gestureHud, setGestureHud] = useState<GestureHud | null>(null)
  /** 当前正在播放的直链，给横滑 / 进度条目标帧预览用 */
  const [playUrl, setPlayUrl] = useState('')
  /** 当前是否横屏：横屏和竖屏的手势灵敏度、横屏按钮文案分开处理 */
  const [landscape, setLandscape] = useState<boolean>(() => window.innerWidth > window.innerHeight)
  const landscapeRef = useRef(landscape)
  landscapeRef.current = landscape

  /** 顶部实时信息胶囊：居中夹在片名与右侧按钮之间，避免窄屏横屏压住标题；手机竖屏交给 CSS 放到顶栏下方 */
  useEffect(() => {
    const hud = statsRef.current
    if (!hud) return
    const page = hud.closest('.player-page') as HTMLElement | null
    const top = page?.querySelector('.player-top') as HTMLElement | null
    const title = page?.querySelector('.player-title') as HTMLElement | null
    const rightBtn = page?.querySelector('.player-refresh-btn') as HTMLElement | null
    if (!page || !top || !title || !rightBtn) return
    const portraitPhone = window.matchMedia('(orientation: portrait) and (max-width: 520px)')
    /** 手机横屏：固定在屏幕物理正中间，不按片名/按钮夹缝居中（左侧挖孔避让会把夹缝中心推右） */
    const landscapePhone = window.matchMedia('(orientation: landscape) and (max-height: 560px)')
    let raf = 0
    const update = (): void => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        if (portraitPhone.matches || landscapePhone.matches) {
          hud.style.removeProperty('left')
          hud.style.removeProperty('max-width')
          return
        }
        const pr = page.getBoundingClientRect()
        const tr = title.getBoundingClientRect()
        const rr = rightBtn.getBoundingClientRect()
        const gap = 10
        const left = tr.right + gap
        const right = rr.left - gap
        if (right - left < 80) return
        hud.style.left = `${Math.round((left + right) / 2 - pr.left)}px`
        hud.style.maxWidth = `${Math.max(0, Math.floor(right - left))}px`
      })
    }
    update()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null
    ro?.observe(top)
    ro?.observe(title)
    ro?.observe(rightBtn)
    window.addEventListener('resize', update)
    window.addEventListener('orientationchange', update)
    portraitPhone.addEventListener?.('change', update)
    landscapePhone.addEventListener?.('change', update)
    return () => {
      cancelAnimationFrame(raf)
      ro?.disconnect()
      window.removeEventListener('resize', update)
      window.removeEventListener('orientationchange', update)
      portraitPhone.removeEventListener?.('change', update)
      landscapePhone.removeEventListener?.('change', update)
    }
  }, [anyStat, statPrefs, landscape])

  const rotateLockedRef = useRef(false)
  const rotateBusyRef = useRef(false)
  const toggleLandscape = useCallback((): void => {
    if (rotateBusyRef.current) return
    rotateBusyRef.current = true
    const next = window.innerWidth > window.innerHeight ? 'portrait' : 'landscape'
    ScreenOrientation.lock({ orientation: next })
      .then(() => {
        rotateLockedRef.current = true
      })
      .catch(() => {
        setHint('当前设备不支持旋转屏幕')
      })
      .finally(() => {
        window.setTimeout(() => {
          rotateBusyRef.current = false
        }, 350)
      })
  }, [])
  const brightnessRef = useRef<number>(readStoredBrightness())
  /** 刷新片源：让播放器重新解析地址、重新连一次，不动选集和详情 */
  const [reloadTick, setReloadTick] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  /** 画面出第一帧之前一直盖着「正在加载此片源」，别对着黑屏发呆 */
  const [started, setStarted] = useState(false)
  /** 起播等了多久（秒），超过几秒才显示出来让人有底 */
  const [waited, setWaited] = useState(0)
  /** 控制条那行弹幕统计：控件比 React 生命周期长，重建控件时要从这里拿最新值 */
  const dmRef = useRef<DanmakuResult | null>(null)

  /** 起播看门狗：12 秒没画面就换源 */
  const watchdogRef = useRef(0)

  /* 监听屏幕方向：横屏/竖屏手势比例、横屏按钮文案跟着切；离开播放页时解除方向锁定 */
  useEffect(() => {
    const read = (): void => setLandscape(window.innerWidth > window.innerHeight)
    read()
    window.addEventListener('resize', read)
    window.addEventListener('orientationchange', read)
    let disposed = false
    let remove: (() => void) | undefined
    ScreenOrientation.addListener('screenOrientationChange', (res) => {
      setLandscape(res.type.startsWith('landscape'))
    })
      .then((h) => {
        if (disposed) h.remove()
        else remove = () => h.remove()
      })
      .catch(() => {})
    return () => {
      disposed = true
      window.removeEventListener('resize', read)
      window.removeEventListener('orientationchange', read)
      remove?.()
    }
  }, [])

  useEffect(() => {
    return () => {
      if (rotateLockedRef.current) {
        rotateLockedRef.current = false
        void ScreenOrientation.unlock().catch(() => {})
      }
    }
  }, [])

  /* 横竖屏切换后更新右下角按钮文案 */
  useEffect(() => {
    const wrap = ctlEl('mxRotate')
    if (!wrap) return
    const txt = wrap.querySelector<HTMLElement>('.mx-ctl-txt')
    if (txt) txt.textContent = landscape ? '竖屏' : '横屏'
    wrap.setAttribute('title', landscape ? '竖屏播放' : '横屏播放')
    wrap.setAttribute('aria-label', landscape ? '竖屏播放' : '横屏播放')
  }, [landscape, art])

  // 安卓返回键先关掉这一页的浮层，都关干净了才让 App 去退页面
  useEffect(() => {
    const onBack = (e: Event): void => {
      if (skipMenu) {
        e.preventDefault()
        setSkipMenu(false)
        return
      }
      if (dlOpen) {
        e.preventDefault()
        if (!dlBusy) setDlOpen(false)
        return
      }
      if (dmFind) {
        e.preventDefault()
        setDmFind(false)
        return
      }
      if (dmPanel) {
        e.preventDefault()
        setDmPanel(false)
        return
      }
      if (drawer) {
        e.preventDefault()
        setDrawer(false)
        return
      }
      if (subPanel) {
        e.preventDefault()
        setSubPanel(false)
        return
      }
      if (gearOpen) {
        e.preventDefault()
        setGearOpen(false)
        return
      }
      if (speedOpen) {
        e.preventDefault()
        setSpeedOpen(false)
      }
    }
    window.addEventListener('mx:back', onBack)
    return () => window.removeEventListener('mx:back', onBack)
  }, [dlBusy, dlOpen, dmFind, dmPanel, drawer, gearOpen, skipMenu, speedOpen, subPanel])

  /**
   * 播放页 = 沉浸全屏：进来收起系统栏（状态栏 + 任务栏 / 手势条），
   * 退出恢复。桌面版没有这个桥，可选调用即可。
   */
  useEffect(() => {
    const fn = (window as unknown as { __setImmersive?: (on: boolean) => void }).__setImmersive
    fn?.(true)
    return () => fn?.(false)
  }, [])
  const stageRef = useRef<HTMLDivElement>(null)
  const artRef = useRef<Artplayer | null>(null)
  /** 当前 art 对应的路由；换源后旧播放器还没销毁时，避免把进度带到旧 art 上消耗掉 */
  const artRouteRef = useRef('')
  /** 进换源前读历史进度的兜底，自动换源回调闭包不新鲜时也能拿到 */
  const savedPosRef = useRef(0)
  const lastSaveRef = useRef(0)
  /** 注入到 Artplayer 控制条里的四个按钮 */
  const ctlRef = useRef<Record<string, HTMLElement | undefined>>({})

  /** 横滑 / 拖动进度条时显示目标帧进度悬浮窗 */
  const seekHud = gestureHud?.kind === 'seek' ? gestureHud : null
  const seeking = Boolean(seekHud)
  const seekPreviewReferer = useMemo(() => {
    const api = payload?.siteApi ?? ''
    try {
      return api ? `${new URL(api).origin}/` : undefined
    } catch {
      return undefined
    }
  }, [payload?.siteApi])

  const detail = payload?.detail ?? null
  const lines = detail?.lines ?? []
  const titleForMem = detail?.name || nameFromUrl || ''
  const titleKeyNorm = useMemo(() => seriesKey(titleForMem), [titleForMem])
  const titleKeyRef = useRef(titleKeyNorm)
  titleKeyRef.current = titleKeyNorm
  const showNote = useCallback((msg: string, ms = 3200): void => {
    window.clearTimeout(hintTimerRef.current)
    setHint(msg)
    hintTimerRef.current = window.setTimeout(() => setHint(''), ms)
  }, [])
  const resSiteId = detail?.siteId || siteId
  const resVodId = detail?.vodId || vodId
  /** 把真实起播预检结果回写片源健康，用于命中率统计；同一集同一结果只记一次，失败后成功会各记一次 */
  const healthReportsRef = useRef<Set<string>>(new Set())
  const reportSourcePlay = useCallback(
    (ok: boolean, raw?: string, ms?: number): void => {
      if (!resSiteId || /^local/i.test(resSiteId) || resSiteId === 'direct') return
      const key = `${resSiteId}|${resVodId}|${lineIndex}|${epIndex}|${ok ? 'ok' : 'fail'}`
      if (healthReportsRef.current.has(key)) return
      healthReportsRef.current.add(key)
      if (healthReportsRef.current.size > 300) healthReportsRef.current.clear()
      try {
        void window.api.subs?.reportPlay?.(resSiteId, ok, raw, ms)
      } catch {
        /* 健康统计失败不影响播放 */
      }
    },
    [resSiteId, resVodId, lineIndex, epIndex]
  )
  const currentLine = lines[lineIndex]
  const episode = currentLine?.episodes[epIndex]
  /*
   * 起播到出第一帧之前都算准备中：包括详情还在加载、站点失效后正在自动找可播线路
   * （这时 payload 已有但还没有 episode）、以及解析/预检阶段。只要还没报错就盖着浮层，
   * 别让用户对着纯黑屏干等自动换源。
   */
  const preparing = !started && !error
  const prev = epIndex > 0 ? epIndex - 1 : -1
  const next = currentLine && epIndex < currentLine.episodes.length - 1 ? epIndex + 1 : -1
  const episodeGroups = useMemo(() => {
    const eps = currentLine?.episodes ?? []
    const ordered = eps.map((e, i) => ({ e, i }))
    if (!epAsc) ordered.reverse()
    const groups: { key: string; label: string; items: { e: (typeof eps)[number]; i: number }[] }[] = []
    for (let start = 0; start < ordered.length; start += 20) {
      const items = ordered.slice(start, start + 20)
      const first = Math.min(...items.map((x) => x.i)) + 1
      const last = Math.max(...items.map((x) => x.i)) + 1
      groups.push({
        key: `${first}-${last}`,
        label: first === last ? `第 ${first} 集` : `第 ${first}–${last} 集`,
        items
      })
    }
    return groups
  }, [currentLine, epAsc])

  useEffect(() => {
    if (!drawer || tab !== 'ep') return
    const timer = window.setTimeout(() => {
      const body = drawerBodyRef.current
      const active = body?.querySelector<HTMLElement>('.episode.active')
      if (!body || !active) return
      const bodyRect = body.getBoundingClientRect()
      const activeRect = active.getBoundingClientRect()
      if (activeRect.top >= bodyRect.top + 4 && activeRect.bottom <= bodyRect.bottom - 4) return
      const target = body.scrollTop + (activeRect.top - bodyRect.top) - 44
      body.scrollTo({ top: Math.max(0, target), behavior: 'smooth' })
    }, 80)
    return () => window.clearTimeout(timer)
  }, [drawer, tab, lineIndex, epIndex, epAsc])

  /** 按钮的回调要读最新状态，闭包存不住 */
  const live = useRef({ prev: -1, next: -1, dmOn, dm, drawer })
  live.current = { prev, next, dmOn, dm, drawer }

  /** 小窗开关状态：ref 给回调读，state 给界面用 */
  const miniState = useRef(false)
  const paintMini = (on: boolean): void => {
    miniState.current = on
    ctlEl('mxMini')?.classList.toggle('mx-on', on)
    setMiniOn(on)
  }

  const changeRate = (v: number): void => {
    const prev = rateRef.current
    const next = clampPlaybackRate(v)
    if (next === prev) return
    rateRef.current = next
    setRate(next)
    // 从其他倍速滑回 / 越过 1x 时轻微震一下，给归正手感
    const backToOne = prev !== 1 && (prev > 1 ? next <= 1 : next >= 1)
    if (backToOne) lightHaptic(10)
  }

  const stepRate = (delta: number): void => {
    changeRate(rateRef.current + delta)
  }

  /** 手柄 / 键盘热键 3 仍按离散档位循环，不弹出滑杆 */
  const cycleRate = (): void => {
    const cur = rateRef.current
    const next = PLAY_RATES.find((r) => r > cur + 0.001) ?? PLAY_RATES[0]
    changeRate(next)
  }

  const onSpeedTrackPointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    e.preventDefault()
    e.stopPropagation()
    const track = e.currentTarget
    speedDragCleanupRef.current?.()
    try {
      track.setPointerCapture(e.pointerId)
    } catch {
      /* ignore */
    }
    const applyX = (clientX: number): void => {
      const rail = track.querySelector<HTMLElement>('.psp-rail') ?? track
      const r = rail.getBoundingClientRect()
      if (r.width <= 0) return
      const ratio = (clientX - r.left) / r.width
      changeRate(rateFromSpeedRatio(ratio))
    }
    applyX(e.clientX)
    const onMove = (ev: PointerEvent): void => {
      ev.preventDefault()
      applyX(ev.clientX)
    }
    const cleanup = (): void => {
      track.removeEventListener('pointermove', onMove)
      track.removeEventListener('pointerup', cleanup)
      track.removeEventListener('pointercancel', cleanup)
      try {
        track.releasePointerCapture(e.pointerId)
      } catch {
        /* ignore */
      }
      if (speedDragCleanupRef.current === cleanup) speedDragCleanupRef.current = null
    }
    speedDragCleanupRef.current = cleanup
    track.addEventListener('pointermove', onMove)
    track.addEventListener('pointerup', cleanup)
    track.addEventListener('pointercancel', cleanup)
  }

  const openDl = (): void => {
    if (!detail) {
      toast('影片信息还没加载出来，稍等一下再试')
      return
    }
    const li = lines[lineIndex]?.episodes?.length
      ? lineIndex
      : lines.findIndex((l) => l.episodes?.length)
    if (li < 0 || !lines[li]?.episodes?.length) {
      toast('选集还没加载出来，稍等一下再试')
      return
    }
    const eps = lines[li].episodes
    const startEp = li === lineIndex ? Math.min(epIndex, eps.length - 1) : 0
    const next = new Set<number>()
    for (let i = Math.max(0, startEp); i < eps.length; i++) next.add(i)
    setDlLineIdx(li)
    setDlSel(next)
    setDrawer(false)
    setDmPanel(false)
    setDmFind(false)
    setDlOpen(true)
  }

  const toggleDlEp = (i: number): void => {
    setDlSel((prev) => {
      const next = new Set(prev)
      if (next.has(i)) next.delete(i)
      else next.add(i)
      return next
    })
  }

  const submitDl = async (): Promise<void> => {
    if (dlBusy || !detail) return
    const eps = lines[dlLineIdx]?.episodes ?? []
    const idxs = Array.from(dlSel)
      .filter((i) => i >= 0 && i < eps.length)
      .sort((a, b) => a - b)
    if (!idxs.length) {
      toast('先勾选要下载的集数')
      return
    }
    setDlBusy(true)
    try {
      const r = await window.api.downloads.enqueue({
        siteId: resSiteId,
        siteName: detail.siteName || '',
        vodId: resVodId,
        name: detail.name,
        pic: detail.pic || '',
        lineIndex: dlLineIdx,
        epIndexes: idxs,
        epNames: eps.map((e) => e.name)
      })
      if (!r.ok) {
        toast(r.error || '加入下载失败')
        return
      }
      toast(`已加入下载：${idxs.length} 集`)
      setDlOpen(false)
    } catch (e) {
      toast((e as Error)?.message || '加入下载失败')
    } finally {
      setDlBusy(false)
    }
  }

  const applyBgPlay = (on: boolean, announce = true): void => {
    bgRef.current = on
    setBgPlay(on)
    try {
      localStorage.setItem(BG_KEY, on ? '1' : '0')
    } catch {
      /* ignore */
    }
    try {
      void window.api.media.setBackgroundPlay?.(on)
    } catch {
      /* 桌面端没有这个接口时忽略 */
    }
    if (announce) setHint(on ? '后台播放已开启，双击按钮退到后台' : '后台播放已关闭')
  }

  const enterBackgroundPlay = async (): Promise<void> => {
    bgRef.current = true
    setBgPlay(true)
    try {
      localStorage.setItem(BG_KEY, '1')
    } catch {
      /* ignore */
    }
    const cur = artRef.current
    bgWasPlayingRef.current = Boolean(cur && !cur.video.paused)
    try {
      const a = artRef.current
      if (a?.video.paused) await a.video.play().catch(() => undefined)
    } catch {
      /* ignore */
    }
    try {
      await window.api.media.setBackgroundPlay?.(true)
      await window.api.media.background?.()
    } catch {
      /* ignore */
    }
  }

  /**
   * 单击延迟 260ms 生效，好区分双击；双击则直接开启后台播放并退到后台。
   * 触屏不会稳定触发 dblclick，所以自己按点击间隔判定。
   */
  const onBgClick = (): void => {
    const now = Date.now()
    const st = bgTapRef.current
    if (now - st.t < 340) {
      window.clearTimeout(st.timer)
      st.t = 0
      st.timer = 0
      void enterBackgroundPlay()
      return
    }
    st.t = now
    st.timer = window.setTimeout(() => {
      st.t = 0
      st.timer = 0
      applyBgPlay(!bgRef.current)
    }, 260)
  }

  useEffect(() => {
    try {
      void window.api.media.setBackgroundPlay?.(bgRef.current)
    } catch {
      /* ignore */
    }
    return () => {
      window.clearTimeout(bgTapRef.current.timer)
    }
  }, [])

  /**
   * 后台播放保活：WebView 切到后台后系统会在约 1 秒后把 <video> 暂停一次。
   * 只要开关开着且离开前台前正在播，就把这一下非用户暂停自动拉回播放；
   * 通知栏手动暂停会先打时间戳，这里不会跟用户抢。
   */
  useEffect(() => {
    const resume = (): void => {
      if (!bgRef.current || !document.hidden) return
      const v = document.querySelector('video') as HTMLVideoElement | null
      if (!v || !v.paused) return
      try {
        void v.play().catch(() => undefined)
      } catch {
        /* ignore */
      }
    }
    const onVis = (): void => {
      const v = document.querySelector('video') as HTMLVideoElement | null
      if (document.hidden) {
        if (bgRef.current && v && !v.paused) bgWasPlayingRef.current = true
      } else {
        bgWasPlayingRef.current = false
        window.clearTimeout(bgResumeTimerRef.current)
      }
    }
    const onPauseCap = (e: Event): void => {
      const v = e.target as HTMLVideoElement | null
      if (!v || v.tagName !== 'VIDEO') return
      if (!document.hidden || !bgRef.current || !bgWasPlayingRef.current) return
      if (Date.now() - bgManualPauseAtRef.current < 1500) return
      window.clearTimeout(bgResumeTimerRef.current)
      bgResumeTimerRef.current = window.setTimeout(resume, 80)
    }
    document.addEventListener('visibilitychange', onVis)
    document.addEventListener('pause', onPauseCap, true)
    return () => {
      document.removeEventListener('visibilitychange', onVis)
      document.removeEventListener('pause', onPauseCap, true)
      window.clearTimeout(bgResumeTimerRef.current)
    }
  }, [])

  /*
   * 鼠标停一会儿就只留画面：上边（返回键、剧集名、置顶/最小化/最大化/关闭）和下边
   * （播放、下一集、弹幕、设置这些）必须同一帧一起走，所以两边的计时都收在这儿一份。
   * 鼠标压在控制条或顶栏上就不收，免得正要按的那一下没了。
   */
  useEffect(() => {
    let timer = 0
    let lastX = -1
    let lastY = -1
    const IDLE = 2800
    const overUi = (): boolean => {
      if (lastX < 0) return false
      const el = document.elementFromPoint(lastX, lastY)
      return Boolean(
        el?.closest(
          '.art-bottom, .player-top, .win-bar, .art-settings, .art-contextmenus, .dmx-panel, .drawer, .player-gear-panel, .player-sub-panel'
        )
      )
    }
    const hide = (): void => {
      const v = document.querySelector('video')
      // 手还在按钮上、或者正暂停着、或者齿轮/字幕面板开着，就先不收
      if ((v && v.paused) || overUi() || document.querySelector('.player-gear-panel, .player-sub-panel')) {
        timer = window.setTimeout(hide, 800)
        return
      }
      document.body.classList.add('mx-idle')
    }
    const wake = (e?: MouseEvent): void => {
      if (e && e.clientX >= 0) {
        lastX = e.clientX
        lastY = e.clientY
      }
      document.body.classList.remove('mx-idle')
      window.clearTimeout(timer)
      timer = window.setTimeout(hide, IDLE)
    }
    wake()
    const onMove = (e: Event): void => wake(e as MouseEvent)
    const onAny = (): void => wake()
    window.addEventListener('mousemove', onMove)
    window.addEventListener('pointerdown', onAny)
    window.addEventListener('wheel', onAny, { passive: true })
    window.addEventListener('keydown', onAny)
    // 暂停/继续要立刻反映到界面：暂停就亮出来，继续再重新计时
    document.addEventListener('play', onAny, true)
    document.addEventListener('pause', onAny, true)
    return () => {
      window.clearTimeout(timer)
      document.body.classList.remove('mx-idle')
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('pointerdown', onAny)
      window.removeEventListener('wheel', onAny)
      window.removeEventListener('keydown', onAny)
      document.removeEventListener('play', onAny, true)
      document.removeEventListener('pause', onAny, true)
    }
  }, [])

  // 这次的进度记录（同一站点/影片/线路/集）
  const saved = useMemo(() => {
    for (const g of history) {
      const hit = g.items.find(
        (i) => i.siteId === resSiteId && i.vodId === resVodId && i.lineIndex === lineIndex && i.epIndex === epIndex
      )
      if (hit) return hit
    }
    return null
  }, [history, resSiteId, resVodId, lineIndex, epIndex])
  savedPosRef.current = Number(saved?.position) || 0

  /* ---------------- 自动换源 ----------------
   * 片源挂着不动是最难受的体验：进来先黑屏、等半天、再手动点重试、再手动去「换片源」。
   * 这里改成播不了就自己往后找：本机已经知道哪些站有这部片（others），
   * 逐个试过去，全部试完才把错误摆到脸上。
   */
  const triedRef = useRef<Set<string>>(new Set())
  const swapLock = useRef(false)
  /** 自动换源代次：起播浮层先挑到可播源后，作废还在慢速探测的 tryAutoSwap */
  const autoSwapAbortRef = useRef(0)
  /** 自动换源导致的跳转要保留 triedRef，手动换片才清空 */
  const autoSwapNavRef = useRef(false)
  /** 换源前记下播到第几秒，新源接着播 */
  const carryRef = useRef(0)
  /**
   * 手动换线路 / 换片源、起播页换线路、自动换源前调用：
   * - 能读到当前播放秒数就用当前秒数；
   * - 读不到（失败源 currentTime=0/NaN）时保留已经记下的进度，实在没有才退回历史记录里的旧进度；
   * - 绝不把已有进度覆盖成 0。
   */
  const rememberForSwitch = (): void => {
    const raw = Number(artRef.current?.video?.currentTime ?? NaN)
    if (Number.isFinite(raw) && raw > 1) {
      const pos = Math.floor(raw)
      carryRef.current = pos
      pendingSwitchCarry = { position: pos, at: Date.now() }
      return
    }
    const pendingPos =
      pendingSwitchCarry && Date.now() - pendingSwitchCarry.at < 30_000 ? pendingSwitchCarry.position : 0
    const existing = carryRef.current > 1 ? carryRef.current : pendingPos > 1 ? pendingPos : 0
    if (existing > 1) {
      carryRef.current = existing
      pendingSwitchCarry = { position: existing, at: Date.now() }
      return
    }
    const hist = Math.floor(savedPosRef.current || 0)
    if (hist > 5) {
      carryRef.current = hist
      pendingSwitchCarry = { position: hist, at: Date.now() }
    }
  }
  const switchLine = (li: number): void => {
    if (drawer) setDrawer(false)
    if (li === lineIndex) return
    const target = lines[li]
    if (!target || !target.episodes?.length) return
    const ei = Math.min(epIndex, Math.max(0, target.episodes.length - 1))
    rememberForSwitch()
    navigate(`/play/${encodeURIComponent(siteId)}/${encodeURIComponent(vodId)}/${li}/${ei}`, {
      replace: true
    })
  }
  const switchOtherSite = (o: Vod): void => {
    setDrawer(false)
    const nm = detail?.name || nameFromUrl
    rememberForSwitch()
    navigate(
      `/play/${encodeURIComponent(o.siteId)}/${encodeURIComponent(o.vodId)}/0/${epIndex}${
        nm ? `?n=${encodeURIComponent(nm)}` : ''
      }`,
      { replace: true }
    )
  }
  const resetSourceProbes = (): void => {
    sourceProbeRunRef.current += 1
    sourceProbeActiveRef.current.clear()
    sourceProbeDoneRef.current.clear()
    sourceProbeQueueRef.current = []
    sourceProbeWorkersRef.current = 0
    setSourceProbes({})
    setSourceProbeTick((n) => n + 1)
  }
  // 换片源排序：当前源单独置顶渲染；其余 可播（耗时从快到慢）→ 测速中 → 不可播，同档保持原顺序
  const orderedOthers = useMemo(() => {
    const seenKeys = new Set<string>()
    for (const g of history) {
      for (const it of g.items) seenKeys.add(`${it.siteId}|${it.vodId}`)
    }
    const rows = others
      .filter((o) => !(o.siteId === siteId && o.vodId === vodId))
      .map((o, i) => {
        const key = sourceProbeKey(siteId, vodId, lineIndex, epIndex, o)
        const info = sourceProbes[key]
        const status = info?.status ?? 'loading'
        const rank = status === 'ok' ? 0 : status === 'fail' ? 2 : 1
        const ms = status === 'ok' && typeof info?.ms === 'number' ? info.ms : Number.POSITIVE_INFINITY
        const hs = healthScoreOf(siteHealth, o.siteId)
        return { o, i, key, info, status, rank, ms, hs, seen: seenKeys.has(`${o.siteId}|${o.vodId}`) }
      })
    return rows.sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank
      // 可播档先按本次实时测速耗时；测速中/不可播档按上次测活的连通性与耗时参与排序
      if (a.rank === 0 && a.ms !== b.ms) return a.ms - b.ms
      if (a.rank !== 0 && b.hs !== a.hs) return b.hs - a.hs
      if (a.rank === 2) {
        const am = Number(a.info?.ms) || 0
        const bm = Number(b.info?.ms) || 0
        if (am !== bm) return am - bm
      }
      return a.i - b.i
    })
  }, [others, sourceProbes, history, siteId, vodId, lineIndex, epIndex, siteHealth])
  const srcProbedCount = orderedOthers.filter((x) => x.status !== 'loading').length
  const srcOkCount = orderedOthers.filter((x) => x.status === 'ok').length
  const srcProbing = srcProbedCount < orderedOthers.length
  const swapMeta = useRef({
    others: [] as Vod[],
    siteId,
    vodId,
    lineIndex,
    epIndex,
    name: '',
    navigate
  })
  swapMeta.current = {
    others,
    siteId,
    vodId,
    lineIndex,
    epIndex,
    name: detail?.name ?? saved?.name ?? nameFromUrl,
    navigate
  }

  // 从播放页直接换到另一部片时，别把上一部片「已经试过的片源」带过来
  useEffect(() => {
    if (autoSwapNavRef.current) autoSwapNavRef.current = false
    else triedRef.current.clear()
  }, [siteId, vodId])

  const tryAutoSwap = async (reason: string): Promise<boolean> => {
    if (swapLock.current) return false
    const m = swapMeta.current
    const gen = autoSwapAbortRef.current
    swapLock.current = true
    triedRef.current.add(m.siteId)
    try {
      rememberForSwitch()
      let list = m.others
      // 详情都没拿到（站整个挂了）时 others 是空的，这里拿历史里的片名现查一遍
      if (!list.length && m.name) {
        try {
          list = await window.api.others(m.siteId, m.vodId, m.name)
        } catch {
          list = []
        }
      }
      if (gen !== autoSwapAbortRef.current) return false
      const pool = list.filter((o) => !triedRef.current.has(o.siteId))
      if (!pool.length) return false
      pool.forEach((o) => triedRef.current.add(o.siteId))
      setError('')
      setSwapNote(`${reason}，正在找能播的线路…`)

      // 平板端：先实测谁能播，别一个个跳页试；桌面端没有 pick，退回原来的顺序跳
      const picker = extraApi().pick
      if (picker) {
        const picked = await picker(pool.slice(0, 12), m.lineIndex, m.epIndex)
        if (gen !== autoSwapAbortRef.current) return false
        if (!picked) {
          setSwapNote('')
          return false
        }
        setSwapNote(`已切到「${picked.siteName}」`)
        const q = m.name ? `?n=${encodeURIComponent(m.name)}` : ''
        autoSwapNavRef.current = true
        m.navigate(
          `/play/${encodeURIComponent(picked.siteId)}/${encodeURIComponent(picked.vodId)}/${picked.lineIndex}/${picked.epIndex}${q}`,
          { replace: true }
        )
        return true
      }

      const cand = pool[0]
      setSwapNote(`${reason}，正在自动切到「${cand.siteName || cand.siteId}」`)
      const q = m.name ? `?n=${encodeURIComponent(m.name)}` : ''
      autoSwapNavRef.current = true
      m.navigate(
        `/play/${encodeURIComponent(cand.siteId)}/${encodeURIComponent(cand.vodId)}/${m.lineIndex}/${m.epIndex}${q}`,
        { replace: true }
      )
      return true
    } catch {
      return false
    } finally {
      swapLock.current = false
    }
  }

  /* 取详情 + 同名片源 */
  useEffect(() => {
    let alive = true
    let othersSeq = 0
    payloadRouteRef.current = ''
    setPayload(null)
    setOthers([])
    setDm(null)
    setError('')
    /* 从历史/继续观看进来时 URL 里已经带片名，先并行查同名片源，别等详情回来才搜；首批结果到了就展示 */
    if (nameFromUrl) {
      const seq = ++othersSeq
      const apply = (list: Vod[]): void => {
        if (!alive || seq !== othersSeq) return
        setOthers((prev) => mergeOtherSources(prev, list))
      }
      void window.api
        .others(siteId, vodId, nameFromUrl, apply)
        .catch(() => [])
        .then(apply)
    }
    // 主进程那边有 8 秒超时，这里再兜一层：万一 IPC 卡住，页面也别一直转圈
    const guard = new Promise<never>((_, reject) => {
      window.setTimeout(() => reject(new Error('片源久久没响应，换个片源试试')), 12000)
    })
    Promise.race([window.api.play(siteId, vodId, nameFromUrl || ''), guard])
      .then((p) => {
        if (!alive) return
        payloadRouteRef.current = `${siteId}|${vodId}|${retryTick}`
        setPayload(p)
        if (p.error) {
          const info = classifyPlayFailure('api', p.error)
          reportSourcePlay(false, `${info.label}：${info.detail}`)
          void tryAutoSwap(info.label).then((swapped) => {
            if (!swapped && alive) setError(info.message)
          })
        } else if (p.detail && !p.detail.lines?.some((l) => l.episodes?.length)) {
          const info = classifyPlayFailure('resolve', '片源没返回选集')
          reportSourcePlay(false, `${info.label}：${info.detail}`)
          void tryAutoSwap(info.label).then((swapped) => {
            if (!swapped && alive) setError(info.message)
          })
        }
        if (p.detail?.name) {
          const srcSite = p.detail.siteId || siteId
          const srcVod = p.detail.vodId || vodId
          const seq = ++othersSeq
          const apply = (list: Vod[]): void => {
            if (!alive || seq !== othersSeq) return
            setOthers((prev) => mergeOtherSources(prev, list))
          }
          void window.api
            .others(srcSite, srcVod, p.detail.name, apply)
            .catch(() => [])
            .then(apply)
        }
      })
      .catch((e: Error) => {
        if (!alive) return
        const info = classifyPlayFailure('api', e.message || '片源没响应')
        reportSourcePlay(false, `${info.label}：${info.detail}`)
        void tryAutoSwap(info.label).then((swapped) => {
          if (!swapped && alive) setError(info.message)
        })
      })
    return () => {
      alive = false
    }
  }, [siteId, vodId, retryTick])

  /* 换片源面板：每次打开都实时重测所有候选站点当前集，并发 3 路，不用上一轮缓存 */
  const srcDrawerOpen = drawer && tab === 'src'
  useEffect(() => {
    sourceProbeRunRef.current += 1
    sourceProbeActiveRef.current.clear()
    sourceProbeDoneRef.current.clear()
    sourceProbeQueueRef.current = []
    sourceProbeWorkersRef.current = 0
    if (!srcDrawerOpen) return
    setSourceProbes({})
    return () => {
      sourceProbeRunRef.current += 1
      sourceProbeActiveRef.current.clear()
      sourceProbeDoneRef.current.clear()
      sourceProbeQueueRef.current = []
      sourceProbeWorkersRef.current = 0
    }
  }, [srcDrawerOpen, siteId, vodId, lineIndex, epIndex])

  useEffect(() => {
    if (!srcDrawerOpen) return
    const probe = extraApi().probeSource
    if (!probe) return
    const run = sourceProbeRunRef.current
    const fresh: Record<string, SourceProbeInfo> = {}
    for (const o of others) {
      if (o.siteId === siteId && o.vodId === vodId) continue
      const key = sourceProbeKey(siteId, vodId, lineIndex, epIndex, o)
      if (sourceProbeActiveRef.current.has(key) || sourceProbeDoneRef.current.has(key)) continue
      sourceProbeActiveRef.current.add(key)
      sourceProbeQueueRef.current.push({ vod: o, key })
      fresh[key] = { status: 'loading' }
    }
    if (Object.keys(fresh).length) setSourceProbes((prev) => ({ ...prev, ...fresh }))
    if (!sourceProbeQueueRef.current.length) return
    const worker = async (): Promise<void> => {
      try {
        for (;;) {
          if (run !== sourceProbeRunRef.current) return
          const item = sourceProbeQueueRef.current.shift()
          if (!item) return
          let res: { ok: boolean; ms?: number; error?: string; blocked?: boolean }
          try {
            res = await probe(item.vod, lineIndex, epIndex)
          } catch (e) {
            res = { ok: false, error: String((e as Error)?.message ?? e) }
          }
          if (run !== sourceProbeRunRef.current) return
          const info: SourceProbeInfo = res.ok
            ? { status: 'ok', ms: res.ms }
            : { status: 'fail', ms: res.ms, error: res.error || '不能播放' }
          sourceProbeActiveRef.current.delete(item.key)
          sourceProbeDoneRef.current.add(item.key)
          setSourceProbes((prev) => ({ ...prev, [item.key]: info }))
        }
      } finally {
        if (run === sourceProbeRunRef.current) {
          sourceProbeWorkersRef.current = Math.max(0, sourceProbeWorkersRef.current - 1)
          // 同轮里候选站点可能分批到达，空出并发槽就补上
          while (sourceProbeWorkersRef.current < 3 && sourceProbeQueueRef.current.length > 0) {
            sourceProbeWorkersRef.current += 1
            void worker()
          }
        }
      }
    }
    const need = Math.min(3 - sourceProbeWorkersRef.current, sourceProbeQueueRef.current.length)
    for (let i = 0; i < need; i++) {
      sourceProbeWorkersRef.current += 1
      void worker()
    }
  }, [srcDrawerOpen, others, siteId, vodId, lineIndex, epIndex, sourceProbeTick])

  /* 换片源过来时集数可能对不上（对面只有 12 集），越界就落到最后一集 */
  useEffect(() => {
    if (!detail) return
    if (lineIndex >= lines.length) {
      navigate(`/play/${encodeURIComponent(siteId)}/${encodeURIComponent(vodId)}/0/0`, { replace: true })
      return
    }
    const n = currentLine?.episodes.length ?? 0
    if (n && epIndex >= n) {
      navigate(`/play/${encodeURIComponent(siteId)}/${encodeURIComponent(vodId)}/${lineIndex}/${n - 1}`, {
        replace: true
      })
    }
  }, [detail, lines.length, lineIndex, currentLine, epIndex, navigate, siteId, vodId])

  /* 弹幕：跟着片名 + 集数去本机弹幕库找 */
  useEffect(() => {
    const name = detail?.name
    const epLabel = episode?.name
    if (!name || !epLabel) return
    let alive = true
    let timer = 0
    let tries = 0
    setDm(null)

    /**
     * 刚开软件那一会儿弹幕服务还在起，只有服务没响应/网络超时这类临时失败才退一会儿重来；
     * 明确查不到这部片就立即结束，别让人对着“加载中”白等几十秒。
     */
    const transientDmError = (msg: string): boolean =>
      /没响应|连不上|超时|timeout|timed out|abort|network|failed to fetch/i.test(msg)
    const pull = (): void => {
      window.api
        .danmaku(name, epLabel, epIndex, {
          year: detail?.year,
          typeName: detail?.typeName,
          classes: detail?.classes,
          alias: detail?.sub
        })
        .then((r) => {
          if (!alive) return
          if (r.ok) {
            setDm(r)
            return
          }
          if (transientDmError(String(r.error ?? '')) && tries < 2) {
            tries += 1
            timer = window.setTimeout(pull, 1500 * tries)
            return
          }
          setDm(r)
          // 开着弹幕却啥也没拿到时给一句人话，别让人以为是软件坏了
          if (dmOn) showNote(`没取到弹幕：${r.error ?? '弹幕库里没这部'}`, 5000)
        })
        .catch((e: Error) => {
          if (!alive) return
          if (tries < 2) {
            tries += 1
            timer = window.setTimeout(pull, 1500 * tries)
            return
          }
          setDm({ ok: false, count: 0, comments: [], error: e.message || '弹幕服务没响应' })
          if (dmOn) showNote(`没取到弹幕：${e.message || '弹幕服务没响应'}`, 5000)
        })
    }

    pull()
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
    // dmOn 只是给提示用的，不参与请求，别因为开关弹幕就重新拉一次
    // 弹幕来源模式切换后要按新模式重新取一次（本地聚合 / 仅弹弹 play 缓存也相互隔离）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.name, detail?.year, detail?.typeName, detail?.classes, detail?.sub, episode?.name, epIndex, dmOnlyDandan])

  /* 切集之后把滚动位置拉回顶部并收起抽屉 */
  useEffect(() => {
    setDrawer(false)
    document.body.classList.add('cinema')
    return () => document.body.classList.remove('cinema')
  }, [lineIndex, epIndex])

  /* 控制条那行弹幕统计：dm 回来了就地改 DOM，不必重建控件 */
  useEffect(() => {
    dmRef.current = dm
    const el = ctlEl('mxDmInfo')
    if (el) el.innerHTML = dmInfoHtml(dm, dmOn)
  }, [dm, dmOn])

  /* 倍速按钮：把当前档位同步到视频和按钮文字；长按手势期间先不覆盖临时倍速 */
  useEffect(() => {
    try {
      localStorage.setItem(RATE_KEY, String(rate))
    } catch {
      /* ignore */
    }
    const label = ctlEl('mxSpeed')?.querySelector<HTMLElement>('.mx-rate-txt')
    if (label) label.textContent = rateLabel(rate)
    const v = artRef.current?.video
    if (v) {
      try {
        v.playbackRate = rate
      } catch {
        /* 某些内核不支持极低倍速 */
      }
    }
  }, [rate, art])

  /* 播放区手势：
   * 横滑 → 调整播放进度，屏幕中间实时显示目标时间点，松手才真正跳转
   * 竖滑 → 屏幕左半边调设备亮度、右半边调音量
   * 长按 0.45s → 临时 2 倍速；按住期间左右滑动按档位调速，松手恢复原倍速
   * 系统手势区（底部回桌面 / 左右边缘返回 / 顶部状态栏）统一不接管
   */
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    let pid = -1
    let startX = 0
    let startY = 0
    let mode: 'seek' | 'brightness' | 'volume' | 'speed' | null = null
    let startTime = 0
    let startBright = brightnessRef.current
    let startVol = 0.8
    let pendingSeek: number | null = null
    let suppressUntil = 0
    let hudTimer = 0
    let longPressTimer = 0
    let active = false

    const videoEl = (): HTMLVideoElement | null => stage.querySelector('video')
    let brightnessNative = false
    try {
      brightnessNative = typeof window.api.media?.setScreenBrightness === 'function'
    } catch {
      brightnessNative = false
    }
    let writeSettingsAsked = false
    let systemSyncing = false
    let brightPoll = 0
    /** 从系统读回当前亮度，0~1 原样保留（0 不再被抬到 5%）；手势进行中不覆盖起始值 */
    const syncSystemBrightness = (): void => {
      if (!brightnessNative || systemSyncing || active || mode) return
      systemSyncing = true
      try {
        void window.api.media
          .getScreenBrightness?.()
          .then((n) => {
            if (typeof n === 'number' && Number.isFinite(n) && !active && !mode) {
              brightnessRef.current = clampNum(n, 0, 1)
            }
          })
          .catch(() => undefined)
          .finally(() => {
            systemSyncing = false
          })
      } catch {
        systemSyncing = false
      }
    }
    const onBrightnessWake = (): void => {
      if (!brightnessNative || active || mode) return
      try {
        // 回到播放页 / 授权返回后清掉窗口覆盖，保证画面亮度与系统值一致
        void window.api.media.resetScreenBrightness?.()
      } catch {
        /* ignore */
      }
      syncSystemBrightness()
    }
    if (brightnessNative) {
      // 进入播放页清掉可能残留的窗口亮度覆盖，画面严格跟随系统当前亮度
      try {
        void window.api.media.resetScreenBrightness?.()
      } catch {
        /* ignore */
      }
      syncSystemBrightness()
      const video = videoEl()
      if (video) video.style.filter = ''
      brightPoll = window.setInterval(syncSystemBrightness, 1500)
      document.addEventListener('visibilitychange', onBrightnessWake)
      window.addEventListener('focus', onBrightnessWake)
    }

    const applyRate = (v: number): void => {
      const video = videoEl()
      if (video) {
        try {
          video.playbackRate = v
        } catch {
          /* 某些内核不支持极低倍速 */
        }
      }
    }
    const setBrightness = (v: number): void => {
      const val = Math.round(clampNum(v, 0, 1) * 100) / 100
      brightnessRef.current = val
      if (brightnessNative) {
        try {
          const req = window.api.media.setScreenBrightness?.(val)
          if (req && typeof req.then === 'function') {
            void req
              .then((r) => {
                if (r && typeof r.value === 'number' && Number.isFinite(r.value) && !active && !mode) {
                  brightnessRef.current = clampNum(r.value, 0, 1)
                }
                if (r && r.synced === false) {
                  window.clearTimeout(hintTimerRef.current)
                  if (!writeSettingsAsked) {
                    writeSettingsAsked = true
                    setHint('请允许「修改系统设置」，亮度才能同步系统')
                    void window.api.media.openWriteSettings?.()
                  } else {
                    setHint('未授予「修改系统设置」，当前仅临时调窗口亮度')
                  }
                  hintTimerRef.current = window.setTimeout(() => setHint(''), 4500)
                }
              })
              .catch(() => undefined)
          }
        } catch {
          /* ignore */
        }
      } else {
        const video = videoEl()
        if (video) video.style.filter = `brightness(${(0.35 + val * 0.65).toFixed(3)})`
        try {
          localStorage.setItem(BRIGHT_KEY, String(val))
        } catch {
          /* ignore */
        }
      }
      setGestureHud({ kind: 'brightness', value: val })
    }
    const setVolume = (v: number): void => {
      const val = Math.round(clampNum(v, 0, 1) * 100) / 100
      const a = artRef.current
      if (a) {
        a.volume = val
        if (val > 0 && a.muted) a.muted = false
      } else {
        const video = videoEl()
        if (video) {
          video.volume = val
          if (val > 0) video.muted = false
        }
      }
      try {
        localStorage.setItem('smx.volume', String(val))
      } catch {
        /* ignore */
      }
      const k = titleKeyRef.current
      if (k) patchTitleMem(k, { volume: val })
      setGestureHud({ kind: 'volume', value: val })
    }
    const clearLongPress = (): void => {
      if (longPressTimer) {
        window.clearTimeout(longPressTimer)
        longPressTimer = 0
      }
    }
    const finish = (commit: boolean): void => {
      clearLongPress()
      if (mode === 'seek' && active && commit && pendingSeek !== null) {
        const a = artRef.current
        if (a) {
          try {
            a.currentTime = pendingSeek
          } catch {
            /* ignore */
          }
        }
      }
      if (mode === 'speed') applyRate(rateRef.current)
      if (active && commit) suppressUntil = Date.now() + 450
      if (active) {
        if (hudTimer) window.clearTimeout(hudTimer)
        const wasSpeed = mode === 'speed'
        hudTimer = window.setTimeout(() => setGestureHud(null), wasSpeed ? 180 : 560)
      } else {
        setGestureHud(null)
      }
      pid = -1
      mode = null
      active = false
      pendingSeek = null
    }
    const onDown = (e: PointerEvent): void => {
      if (!e.isPrimary) return
      if (e.pointerType === 'mouse' && e.button !== 0) return
      const t = e.target as Element | null
      if (
        t?.closest(
          '.art-bottom, .art-controls, .art-progress, .art-settings, .art-contextmenus, .player-top, .dmx-panel, .drawer, .dms-mask, .dms-panel, .player-gear-panel, .player-sub-panel, .player-gear-btn, .stage-load, button, input, textarea, a'
        )
      )
        return
      // 系统手势热区（底部回桌面、左右边缘返回、顶部状态栏下拉）不接管
      if (e.pointerType !== 'mouse' && inSystemGestureZone(e.clientX, e.clientY)) return
      if (hudTimer) {
        window.clearTimeout(hudTimer)
        hudTimer = 0
      }
      clearLongPress()
      setGestureHud(null)
      pid = e.pointerId
      startX = e.clientX
      startY = e.clientY
      mode = null
      active = false
      pendingSeek = null
      const downId = pid
      longPressTimer = window.setTimeout(() => {
        longPressTimer = 0
        if (pid !== downId || mode || active) return
        mode = 'speed'
        active = true
        applyRate(2)
        setGestureHud({ kind: 'speed', value: 2 })
      }, 460)
    }
    const onMove = (e: PointerEvent): void => {
      if (pid === -1 || e.pointerId !== pid) return
      const dx = e.clientX - startX
      const dy = e.clientY - startY
      if (mode === 'speed') {
        if (e.cancelable) e.preventDefault()
        e.stopPropagation()
        e.stopImmediatePropagation()
        const w = Math.max(240, window.innerWidth)
        const baseIdx = HOLD_SPEED_LEVELS.indexOf(2)
        const steps = Math.trunc(dx / Math.max(24, w * 0.1))
        const idx = Math.min(HOLD_SPEED_LEVELS.length - 1, Math.max(0, baseIdx + steps))
        const val = HOLD_SPEED_LEVELS[idx]
        applyRate(val)
        setGestureHud({ kind: 'speed', value: val })
        return
      }
      if (!mode) {
        if (Math.hypot(dx, dy) < 10) return
        clearLongPress()
        active = true
        if (Math.abs(dx) >= Math.abs(dy)) {
          mode = 'seek'
          const v = videoEl()
          const cur = v?.currentTime
          startTime = Number.isFinite(cur) ? Number(cur) : artRef.current?.currentTime ?? 0
        } else {
          startBright = brightnessRef.current
          startVol = artRef.current?.volume ?? videoEl()?.volume ?? 0.8
          mode = startX < window.innerWidth / 2 ? 'brightness' : 'volume'
        }
      }
      if (e.cancelable) e.preventDefault()
      e.stopPropagation()
      e.stopImmediatePropagation()
      if (mode === 'seek') {
        const v = videoEl()
        const d = v?.duration
        const duration = Number.isFinite(d) && Number(d) > 0 ? Number(d) : 0
        const w = Math.max(240, stage.clientWidth || window.innerWidth)
        const h = Math.max(240, stage.clientHeight || window.innerHeight)
        const isLandscape =
          w > h || (typeof window.matchMedia === 'function' && window.matchMedia('(orientation: landscape)').matches)
        // 横滑灵敏度按横竖屏分开：竖屏整屏约 40%（>1/3）进度，横屏整屏约 50% 进度
        const ratio = isLandscape ? 0.5 : 0.4
        const span = duration > 0 ? duration * ratio : isLandscape ? 420 : 240
        const baseTime = duration > 0 ? clampNum(startTime, 0, Math.max(0, duration - 0.2)) : startTime
        const raw = baseTime + (dx / w) * span
        pendingSeek = duration > 0 ? clampNum(raw, 0, Math.max(0, duration - 0.2)) : Math.max(0, raw)
        setGestureHud({
          kind: 'seek',
          target: pendingSeek,
          delta: pendingSeek - baseTime,
          total: duration
        })
      } else if (mode === 'brightness') {
        const h = Math.max(240, window.innerHeight)
        setBrightness(startBright + (-dy / (h * 0.55)))
      } else if (mode === 'volume') {
        const h = Math.max(240, window.innerHeight)
        setVolume(startVol + (-dy / (h * 0.55)))
      }
    }
    const onUp = (e: PointerEvent): void => {
      if (pid === -1 || e.pointerId !== pid) return
      if (active) {
        e.stopPropagation()
        finish(true)
      } else {
        finish(false)
      }
    }
    const onCancel = (e: PointerEvent): void => {
      if (e.pointerId === pid) finish(false)
    }
    const onClickCapture = (e: MouseEvent): void => {
      if (Date.now() < suppressUntil) {
        e.preventDefault()
        e.stopPropagation()
        suppressUntil = 0
      }
    }
    const onCtx = (e: Event): void => {
      if (active) e.preventDefault()
    }

    stage.addEventListener('pointerdown', onDown)
    window.addEventListener('pointermove', onMove, { passive: false, capture: true })
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onCancel, true)
    stage.addEventListener('click', onClickCapture, true)
    stage.addEventListener('contextmenu', onCtx)
    return () => {
      if (hudTimer) window.clearTimeout(hudTimer)
      if (brightPoll) window.clearInterval(brightPoll)
      document.removeEventListener('visibilitychange', onBrightnessWake)
      window.removeEventListener('focus', onBrightnessWake)
      clearLongPress()
      applyRate(rateRef.current)
      if (brightnessNative) {
        try {
          // 只清窗口覆盖；系统亮度保留手势调好的值，退出后继续与系统一致
          void window.api.media.resetScreenBrightness?.()
        } catch {
          /* ignore */
        }
      }
      stage.removeEventListener('pointerdown', onDown)
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onCancel, true)
      stage.removeEventListener('click', onClickCapture, true)
      stage.removeEventListener('contextmenu', onCtx)
    }
  }, [])

  /* Esc：先退出小窗，再收弹幕设置，再收抽屉，最后退回上一页 */
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (document.fullscreenElement) return
      if (dlOpen) {
        if (!dlBusy) setDlOpen(false)
        return
      }
      if (miniOn) {
        void window.api.win.mini().then(setMiniOn)
        return
      }
      if (dmPanel) {
        setDmPanel(false)
        return
      }
      if (drawer) {
        setDrawer(false)
        return
      }
      navigate(-1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [dlBusy, dlOpen, dmPanel, drawer, navigate, miniOn])

  /* 小窗状态跟着主进程走；离开播放页时一定收回正常窗口，否则按钮没了就卡在小窗里 */
  useEffect(() => window.api.win.onMini(paintMini), [])
  const miniRef = useRef(false)
  miniRef.current = miniOn
  useEffect(
    () => () => {
      if (miniRef.current) void window.api.win.mini()
    },
    []
  )

  /* 点空白处收掉弹幕设置 */
  useEffect(() => {
    if (!dmPanel) return
    const onDown = (e: MouseEvent): void => {
      const el = e.target as HTMLElement
      if (el.closest('.dmx-panel') || el.closest('.art-control') || el.closest('.player-gear-panel') || el.closest('.player-sub-panel')) return
      setDmPanel(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [dmPanel])

  const goTo = useCallback(
    (li: number, ei: number): void => {
      // 选集/上下集属于换集，不能把这一集的播放进度带到下一集
      carryRef.current = 0
      pendingSwitchCarry = null
      // 选集/上下集都在播放页内替换当前历史记录，不要压栈：
      // 否则返回时会沿着看过的集数一路倒退，而不是回到详情页/首页
      navigate(`/play/${encodeURIComponent(siteId)}/${encodeURIComponent(vodId)}/${li}/${ei}`, {
        replace: true
      })
    },
    [navigate, siteId, vodId]
  )

  /* 系统媒体控制：通知栏 / 锁屏卡片显示片名和集名，按钮回传 window.__mxMedia */
  useEffect(() => {
    const w = window as unknown as { __mxMedia?: (action: string) => string }
    w.__mxMedia = (action: string): string => {
      const a = artRef.current
      if (!a) return '0'
      if (action === 'toggle') {
        try {
          if (a.video.paused || a.video.ended) void a.play()
          else {
            // 记录这是通知栏 / 耳机 / 锁屏主动暂停，后台自动续播不要把它拉回来
            bgManualPauseAtRef.current = Date.now()
            a.pause()
          }
        } catch {
          /* ignore */
        }
        return '1'
      }
      if (action === 'next') {
        if (live.current.next >= 0) {
          goTo(lineIndex, live.current.next)
          return '1'
        }
        return '0'
      }
      if (action === 'prev') {
        if (live.current.prev >= 0) {
          goTo(lineIndex, live.current.prev)
          return '1'
        }
        return '0'
      }
      return '0'
    }
    return () => {
      delete w.__mxMedia
    }
  }, [goTo, lineIndex])

  useEffect(() => {
    if (!episode) return
    const push = (playing: boolean): void => {
      try {
        void window.api.media.set({
          title: detail?.name || '',
          subtitle: episode.name || `第 ${epIndex + 1} 集`,
          playing,
          hasNext: next >= 0,
          hasPrev: prev >= 0,
          autoPip: true
        })
      } catch {
        /* 桌面端没有这个接口时忽略 */
      }
    }
    push(art ? !art.video.paused : false)
    if (!art) return
    const onPlay = (): void => push(true)
    const onPause = (): void => push(false)
    art.on('video:play', onPlay)
    art.on('video:playing', onPlay)
    art.on('video:pause', onPause)
    return () => {
      art.off('video:play', onPlay)
      art.off('video:playing', onPlay)
      art.off('video:pause', onPause)
    }
  }, [art, episode, episode?.name, detail?.name, epIndex, next, prev])

  useEffect(
    () => () => {
      try {
        void window.api.media.clear()
      } catch {
        /* ignore */
      }
    },
    []
  )

  /* 起播计时：只是给浮层写一句「已等 N 秒」，详情还没回来/自动换源时也照常计时 */
  useEffect(() => {
    setWaited(0)
    if (started || error) return
    const t = window.setInterval(() => setWaited((n) => n + 1), 1000)
    return () => window.clearInterval(t)
  }, [started, error, episode?.url])

  /*
   * 起播浮层上的备选源：同站别的线路 + 别的站点。
   * 用户不用退出去重新搜片，在这儿点一下就地换。
   * 候选先取前 8 个（去重）并发探测能不能播，可播的排前面，列表最多显示 5 条。
   */
  const quickCandidates = ((): QuickSourceCandidate[] => {
    const arr: QuickSourceCandidate[] = []
    const seen = new Set<string>()
    const push = (draft: QuickSourceDraft): void => {
      const probeKey = `${draft.siteId}|${draft.vodId}|${draft.lineIndex}`
      if (seen.has(probeKey)) return
      seen.add(probeKey)
      arr.push({ ...draft, probeKey, order: arr.length })
    }
    lines.forEach((l, i) => {
      if (i === lineIndex || !l.episodes?.length) return
      const ei = Math.min(epIndex, Math.max(0, l.episodes.length - 1))
      push({
        key: `l${i}`,
        name: lineLabel(l.name, i),
        sub: `同一站点 · 第 ${ei + 1} 集`,
        claimed: claimedQuality(l.name) || undefined,
        go: () => switchLine(i),
        siteId: resSiteId,
        vodId: resVodId,
        lineIndex: i
      })
    })
    others.forEach((o) => {
      if (
        (o.siteId === siteId && o.vodId === vodId) ||
        (o.siteId === resSiteId && o.vodId === resVodId)
      ) {
        return
      }
      push({
        key: `s${o.siteId}-${o.vodId}`,
        name: o.siteName || o.siteId,
        sub: o.remarks || '换这个站点',
        claimed: claimedQuality(o.remarks) || undefined,
        go: () => switchOtherSite(o),
        siteId: o.siteId,
        vodId: o.vodId,
        lineIndex: 0
      })
    })
    return arr
  })()
  const quickProbeSig = quickCandidates
    .slice(0, 8)
    .map((c) => c.probeKey)
    .join(',')

  /* 起播准备态才探测；离开准备态、换集、切线路、换站点都会清理未完成的探测 */
  useEffect(() => {
    if (!preparing) {
      setQuickProbes((prev) => (Object.keys(prev).length ? {} : prev))
      return
    }
    const probe = extraApi().probeLine
    if (typeof probe !== 'function' || !quickProbeSig) return
    const cache = quickProbeCacheRef.current
    if (cache.size > 200) cache.clear()
    const now = Date.now()
    const initial: Record<string, SourceProbeInfo> = {}
    const pending: QuickSourceCandidate[] = []
    for (const t of quickCandidates.slice(0, 8)) {
      const hit = cache.get(t.probeKey)
      if (hit && now - hit.at < 90_000) {
        initial[t.probeKey] = hit.info
      } else {
        initial[t.probeKey] = { status: 'loading' }
        pending.push(t)
      }
    }
    setQuickProbes(initial)
    if (!pending.length) return
    let alive = true
    let cursor = 0
    const worker = async (): Promise<void> => {
      for (;;) {
        if (!alive) return
        const t = pending[cursor]
        cursor += 1
        if (!t) return
        let res: { ok: boolean; reason?: string; width?: number; height?: number }
        const t0 = performance.now()
        try {
          res = await probe(t.siteId, t.vodId, t.lineIndex)
        } catch (e) {
          res = { ok: false, reason: String((e as Error)?.message ?? e) }
        }
        const ms = Math.max(0, Math.round(performance.now() - t0))
        if (!alive) return
        const info: SourceProbeInfo = res.ok
          ? { status: 'ok', ms, width: res.width, height: res.height }
          : { status: 'fail', ms, error: res.reason || '不可播' }
        cache.set(t.probeKey, { at: Date.now(), info })
        setQuickProbes((prev) => ({ ...prev, [t.probeKey]: info }))
      }
    }
    void Promise.all(Array.from({ length: Math.min(3, pending.length) }, () => worker()))
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preparing, quickProbeSig, siteId, vodId, lineIndex, epIndex])

  /* 可播(0) → 检测中/未探测(1) → 不可播(2)；绿色候选按 分辨率面积最大 → 站点健康度 → 探测耗时 → 原顺序 */
  const quickRanked = quickCandidates
    .map((c) => {
      const info = quickProbes[c.probeKey]
      const rank = info?.status === 'ok' ? 0 : info?.status === 'fail' ? 2 : 1
      return {
        c,
        info,
        rank,
        area: (info?.width ?? 0) * (info?.height ?? 0),
        hs: healthScoreOf(siteHealth, c.siteId),
        ms: info?.ms ?? Number.POSITIVE_INFINITY
      }
    })
    .sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank
      if (a.rank === 0) {
        if (b.area !== a.area) return b.area - a.area
        if (b.hs !== a.hs) return b.hs - a.hs
        if (a.ms !== b.ms) return a.ms - b.ms
      }
      return a.c.order - b.c.order
    })
  const quickSources = quickRanked.slice(0, 5)

  const quickPrepKey = `${siteId}|${vodId}|${lineIndex}|${epIndex}|${episode?.url ?? ''}`
  const quickRouteKey = `${siteId}|${vodId}|${retryTick}`
  const payloadFresh = Boolean(payload) && payloadRouteRef.current === quickRouteKey

  /* 换路由/换集后重新给一次自动切换机会；把当前线路记入本轮已尝试，避免循环切回死源 */
  useEffect(() => {
    quickAutoSwappedRef.current = false
    quickAutoTriedRef.current.add(`${siteId}|${vodId}|${lineIndex}|${epIndex}`)
  }, [siteId, vodId, lineIndex, epIndex, retryTick])

  /* 当前源已经出画面或已报错后结束本轮卡顿，清掉已尝试记录，下一次卡顿可重新自动切源 */
  useEffect(() => {
    if (started || error) {
      quickAutoSwappedRef.current = false
      quickAutoTriedRef.current.clear()
    }
  }, [started, error])

  /** 已有绿色可播备选后，当前源最多再宽限 3 秒；只切到本轮没试过的绿色源，避免在慢源间死循环 */
  const quickGreens = quickRanked.filter((x) => x.rank === 0)
  const greenQuick = quickGreens[0]?.c ?? null
  const quickGreenRefList = quickGreens.map((x) => ({
    name: x.c.name,
    go: x.c.go,
    routeKey: `${x.c.siteId}|${x.c.vodId}|${x.c.lineIndex}|${epIndex}`
  }))
  quickGreenRef.current = quickGreenRefList
  const quickCurrentRoute = `${siteId}|${vodId}|${lineIndex}|${epIndex}`
  const quickHasUntriedGreen = quickGreens.some((x) => {
    const rk = `${x.c.siteId}|${x.c.vodId}|${x.c.lineIndex}|${epIndex}`
    return rk !== quickCurrentRoute && !quickAutoTriedRef.current.has(rk)
  })
  useEffect(() => {
    if (!preparing || error || !quickHasUntriedGreen) return
    const targetRoute = quickRouteKey
    const timer = window.setTimeout(() => {
      if (payloadRouteRef.current !== targetRoute || quickAutoSwappedRef.current) return
      const curKey = `${siteId}|${vodId}|${lineIndex}|${epIndex}`
      const target = quickGreenRef.current.find(
        (x) => x.routeKey !== curKey && !quickAutoTriedRef.current.has(x.routeKey)
      )
      if (!target) return
      quickAutoSwappedRef.current = true
      quickAutoTriedRef.current.add(curKey)
      quickAutoTriedRef.current.add(target.routeKey)
      autoSwapAbortRef.current += 1
      autoSwapNavRef.current = true
      triedRef.current.add(siteId)
      pendingQuickPickNote = `已自动切到可播线路「${target.name}」`
      target.go()
    }, 3000)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preparing, error, quickHasUntriedGreen, quickRouteKey, siteId, vodId, lineIndex, epIndex])

  /* 控制条按钮的开关态：首/末集变暗，选集开着时高亮，弹幕开关换角标 */
  useEffect(() => {
    const mark = (el: HTMLElement | null, on: boolean, off: boolean): void => {
      if (!el) return
      el.classList.toggle('mx-on', on)
      el.classList.toggle('mx-off', off)
    }
    mark(ctlEl('mxPrev'), false, prev < 0)
    mark(ctlEl('mxNext'), false, next < 0)
    mark(ctlEl('mxEp'), drawer, false)
    mark(ctlEl('mxMini'), miniOn, false)
    // 弹幕开关关掉时只变淡，不能变成不可点
    const dmHost = ctlEl('mxDm')
    dmHost?.classList.remove('mx-on', 'mx-off')
    dmHost?.classList.toggle('mx-dm-off', !dmOn)
    // 控件节点可能被 Artplayer 重建过，按名字现取，别用旧引用
    dmHost?.querySelector('.mx-dm-ic')?.classList.toggle('on', dmOn)
    const flag = dmHost?.querySelector('.mx-dm-flag')
    // 关掉时把角标整个清空，交给 .mx-dm-flag:empty 隐藏，别留灰勾或斜杠
    if (flag) flag.innerHTML = dmOn ? dmFlagSvg() : ''
  }, [art, prev, next, dmOn, drawer, miniOn])

  /* 接着上次的进度播：历史是异步来的，等它到了再 seek */
  const seekedRef = useRef(false)
  useEffect(() => {
    // 手动换线路 / 换片源带来的进度：只在紧接着的新播放页消费一次
    if (pendingSwitchCarry) {
      const fresh = Date.now() - pendingSwitchCarry.at < 30_000
      if (fresh && pendingSwitchCarry.position > 1) carryRef.current = pendingSwitchCarry.position
      pendingSwitchCarry = null
    } else {
      carryRef.current = 0
    }
    seekedRef.current = false
  }, [siteId, vodId, lineIndex, epIndex])

  useEffect(() => {
    if (!art || seekedRef.current) return
    const a = art
    // 换源时旧 art 可能还没销毁，别把带过来的进度消费在旧播放器上
    if (artRouteRef.current !== playRouteKey) return
    // 刚换过源就优先接着上一个源播到的位置；正常进入则用本线路的历史进度
    const pos = Math.floor(Number(carryRef.current || saved?.position || 0) || 0)
    if (pos <= 5) return
    let timer = 0
    let finished = false
    function detach(): void {
      if (timer) {
        window.clearTimeout(timer)
        timer = 0
      }
      a.off('video:loadedmetadata', onMeta)
      a.off('video:canplay', onMeta)
      a.off('video:timeupdate', onMeta)
    }
    function trySeek(): boolean {
      if (finished) return true
      const v = a.video
      const d = Number(v?.duration)
      if (!Number.isFinite(d) || d <= 0) return false
      finished = true
      if (pos >= d - 15) {
        // 已经看到尾巴了，从头放；临时进度也清掉，别带到下一部 / 下一集
        seekedRef.current = true
        carryRef.current = 0
        pendingSwitchCarry = null
        detach()
        return true
      }
      try {
        a.currentTime = pos
      } catch {
        /* ignore */
      }
      seekedRef.current = true
      carryRef.current = 0
      pendingSwitchCarry = null
      setHint(`已从 ${fmtTime(pos)} 继续播放`)
      window.setTimeout(() => setHint(''), 4000)
      detach()
      return true
    }
    function onMeta(): void {
      trySeek()
    }
    if (trySeek()) return
    a.on('video:loadedmetadata', onMeta)
    a.on('video:canplay', onMeta)
    a.on('video:timeupdate', onMeta)
    timer = window.setTimeout(() => {
      if (trySeek()) return
      // 最多等 15 秒元数据，超时才放弃，别 3 秒就把进度扔掉
      finished = true
      seekedRef.current = true
      carryRef.current = 0
      pendingSwitchCarry = null
      detach()
    }, 15_000)
    return () => {
      finished = true
      detach()
    }
  }, [art, saved, playRouteKey])

  /* 亮度按本机记忆应用：安卓走原生窗口亮度，桌面 / 浏览器兜底才用画面滤镜 */
  useEffect(() => {
    if (!art) return
    try {
      const hasNative = typeof window.api.media?.setScreenBrightness === 'function'
      if (hasNative) {
        art.video.style.filter = ''
      } else {
        art.video.style.filter = `brightness(${(0.35 + brightnessRef.current * 0.65).toFixed(3)})`
      }
    } catch {
      /* ignore */
    }
  }, [art])

  /* 出错时把刷新按钮的转动状态收回来 */
  useEffect(() => {
    if (error) setRefreshing(false)
  }, [error])

  /** 卡顿或黑屏时点顶端刷新：保留当前秒数，重新解析并重连当前片源 */
  const refreshSource = (): void => {
    if (!episode || refreshing) return
    const a = artRef.current
    const t = a?.video?.currentTime ?? 0
    if (Number.isFinite(t) && t > 1) carryRef.current = Math.floor(t)
    pendingSwitchCarry = null
    seekedRef.current = false
    triedRef.current.clear()
    swapLock.current = false
    setError('')
    setSwapNote('')
    setRefreshing(true)
    setStarted(false)
    setHint('正在刷新片源，重新连接…')
    window.setTimeout(() => setHint(''), 2600)
    window.setTimeout(() => setRefreshing(false), 20000)
    setReloadTick((n) => n + 1)
  }

  /* 每部剧的播放偏好：音量按剧记忆；片头/片尾点由下面的自动跳过逻辑使用 */
  useEffect(() => {
    introDoneRef.current = false
    outroDoneRef.current = false
    const mem = getTitleMem(titleKeyNorm)
    setTitleMem(mem)
    if (!art || !titleKeyNorm) return
    if (typeof mem.volume === 'number' && Number.isFinite(mem.volume)) {
      const nv = Math.min(1, Math.max(0, mem.volume))
      try {
        art.volume = nv
        if (nv > 0 && art.muted) art.muted = false
      } catch {
        /* ignore */
      }
    }
  }, [art, titleKeyNorm])

  /* 自动跳过片头/片尾：复用 titleMem 里已读出的跳过点，不在 450ms 定时器里反复读 localStorage */
  const { intro, outro } = titleMem
  useEffect(() => {
    if (!art || !titleKeyNorm) return
    const hasIntro = typeof intro === 'number' && intro > 0
    const hasOutro = typeof outro === 'number' && outro > 0
    if (!hasIntro && !hasOutro) return
    const check = (): void => {
      if ((!hasIntro || introDoneRef.current) && (!hasOutro || outroDoneRef.current)) return
      try {
        if (!art.playing) return
        const v = art.video
        const t = v.currentTime || 0
        const d = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : art.duration || 0
        if (hasIntro && !introDoneRef.current && d > intro + 3 && t >= 0.25 && t < intro - 0.5) {
          introDoneRef.current = true
          art.currentTime = intro
          showNote(`已跳过片头至 ${fmtTime(intro)}`)
        }
        if (hasOutro && !outroDoneRef.current && d > 0 && outro < d - 1 && t >= outro && t < d - 0.3) {
          outroDoneRef.current = true
          art.currentTime = Math.max(outro, d - 0.08)
          showNote('已跳过片尾')
        }
      } catch {
        /* ignore */
      }
    }
    const timer = window.setInterval(check, 450)
    return () => window.clearInterval(timer)
  }, [art, titleKeyNorm, intro, outro, showNote])

  const changeSkipPoint = (
    kind: 'intro' | 'outro' | 'clearIntro' | 'clearOutro'
  ): void => {
    const a = artRef.current
    const r = applySkipPoint(kind, titleKeyNorm, a?.currentTime || 0, titleMem)
    showNote(r.note)
    if (!r.ok) return
    setTitleMem(r.mem ?? getTitleMem(titleKeyNorm))
    if (kind === 'intro') introDoneRef.current = true
    else if (kind === 'clearIntro' || kind === 'clearOutro') {
      if (kind === 'clearIntro') introDoneRef.current = false
      else outroDoneRef.current = false
    } else {
      outroDoneRef.current = false
    }
    setSkipMenu(false)
  }

  /* 起播放器 */
  useEffect(() => {
    if (!episode || !stageRef.current) return
    const stage = stageRef.current
    let alive = true
    let art: Artplayer | null = null
    let unbindProgressHud: (() => void) | null = null
    let unbindPlayGuards: (() => void) | null = null
    /** 慢源宽限只给一次，别一直等下去 */
    let watchdogGrace = false
    setError('')
    setHint('')
    const autoPickNote = pendingQuickPickNote
    pendingQuickPickNote = ''
    if (autoPickNote) {
      setSwapNote(autoPickNote)
      window.setTimeout(() => {
        if (alive) setSwapNote((cur) => (cur === autoPickNote ? '' : cur))
      }, 2600)
    } else {
      setSwapNote('')
    }
    setStarted(false)
    setPlayUrl('')

    const referer = (() => {
      const api = payload?.siteApi ?? ''
      try {
        return api ? `${new URL(api).origin}/` : undefined
      } catch {
        return undefined
      }
    })()

    const save = (force = false): void => {
      if (!art) return
      const { currentTime, duration } = art.video
      // 元数据还没来、或者还停在第 0 秒，别把之前的进度覆盖成 0
      if (!Number.isFinite(currentTime) || !Number.isFinite(duration) || duration <= 0) return
      if (currentTime < 1) return
      const now = Date.now()
      if (!force && now - lastSaveRef.current < 5000) return
      lastSaveRef.current = now
      void recordHistory({
        siteId: resSiteId,
        siteName: detail?.siteName ?? '',
        vodId: resVodId,
        name: detail?.name ?? '',
        pic: detail?.pic ?? '',
        typeName: detail?.typeName ?? '',
        lineIndex,
        epIndex,
        epName: episode.name,
        position: Math.floor(currentTime),
        duration: Number.isFinite(duration) ? Math.floor(duration) : 0,
        updatedAt: now
      })
    }

    const mount = (url: string, extraHeaders?: Record<string, string>): void => {
      setPlayUrl(url)
      const isHls = /\.m3u8(\?|$)/i.test(url)
      const localNode = /^https?:\/\/localhost\/_capacitor_(file|content)_\//i.test(url)
      art = new Artplayer({
        container: stage,
        url,
        ...(isHls
          ? {
              type: 'm3u8' as const,
              customType: {
                m3u8: hlsLoader(
                  referer,
                  (reason) => {
                    const info = classifyPlayFailure('player', reason)
                    reportSourcePlay(false, `${info.label}：${info.detail}`)
                    void tryAutoSwap(info.label).then((swapped) => {
                      if (!swapped && alive) setError(info.message)
                    })
                  },
                  { bufferSec: settingsRef.current.bufferSec, local: localNode, decodeMode: settingsRef.current.decodeMode ?? 'hw' },
                  extraHeaders
                )
              }
            }
          : {}),
        autoplay: true,
        volume: Number(localStorage.getItem('smx.volume') ?? 0.8) || 0.8,
        pip: false,
        /*
         * 平板关掉全屏：Artplayer 双击画面就是切全屏（它自己的 dblclick 处理），
         * 在 WebView 里一进全屏画面就会跳一下，看着像「按钮缩放」。
         * 播放页本来就铺满整屏，全屏按钮也没意义，这里一并关掉。
         */
        fullscreen: false,
        fullscreenWeb: false,
        // 手机端去掉内置设置齿轮：控制条上用自定义倍速按钮替代
        setting: false,
        hotkey: true,
        // 长按左右滑动调速走自定义手势；关掉 Artplayer 自带横滑 seek，否则会同时拖走进度条
        gesture: false,
        playbackRate: false,
        aspectRatio: false,
        miniProgressBar: true,
        theme: '#3b82f6',
        lang: 'zh-CN',
        moreVideoAttr: referer ? { crossOrigin: 'anonymous' } : {}
      })
      artRef.current = art
      artRouteRef.current = playRouteKey
      setArt(art)
      // 起播 / 缓冲时底栏播放暂停按钮统一走 video.paused / video.ended 判断，不走 art.toggle
      const ppControl = stage.querySelector<HTMLElement>('.art-control-playAndPause')
      const onPlayPauseClickCapture = (e: Event): void => {
        e.preventDefault()
        e.stopPropagation()
        togglePlayPause(artRef.current)
      }
      ppControl?.addEventListener('click', onPlayPauseClickCapture, true)
      unbindPlayGuards = () => {
        ppControl?.removeEventListener('click', onPlayPauseClickCapture, true)
      }
      try {
        art.video.playbackRate = rateRef.current
      } catch {
        /* ignore */
      }

      /*
       * 底部按钮全部挂进 Artplayer 自己的控制条，高度自动跟播放键一致，也会
       * 跟着控制条一起淡出。样式见 .mx-ctl / .mx-dm-ic：透明底，只有图标和字形。
       *
       * 左区：上一集(5) 播放(10) 下一集(15) 音量(20) 时间(30)
       * 右区：弹幕统计(9) 弹幕开关(10) 弹幕设置(11) 设置(30) 选集(40)
       */
      const ctl = art.controls
      ctlRef.current = {}
      const mountCtl = (
        name: string,
        index: number,
        position: 'left' | 'right',
        html: string,
        tooltip: string,
        onClick: () => void
      ): void => {
        const el = ctl.add({
          name,
          position,
          index,
          html,
          tooltip,
          click: () => onClick()
        })
        if (el) ctlRef.current[name] = el
      }
      mountCtl('mxPrev', 5, 'left', ctlIcon('skipPrev'), '上一集', () => {
        if (live.current.prev >= 0) goTo(lineIndex, live.current.prev)
      })
      mountCtl('mxNext', 15, 'left', ctlIcon('skipNext'), '下一集', () => {
        if (live.current.next >= 0) goTo(lineIndex, live.current.next)
      })
      // 快进 80 秒 / 17 秒（17 秒是采集站片头广告的常见时长），与 PC 底栏一致
      const skip = (sec: number): void => skipBySeconds(artRef.current, sec)
      mountCtl('mxFwd80', 17, 'left', fwdGlyphHtml(80), '快进 80 秒（长按设片头/片尾跳过点）', () => {
        if (Date.now() - skipLongAtRef.current < 700) {
          skipLongAtRef.current = 0
          return
        }
        skip(80)
      })
      mountCtl('mxFwd17', 18, 'left', fwdGlyphHtml(17), '快进 17 秒', () => skip(17))
      // 选集放最右：index 越大越靠右，设置是 30，所以给它 40
      // 手机屏幕上选集抽屉几乎铺满，跟弹幕设置面板会互相盖住，开一个就收另一个
      mountCtl('mxEp', 40, 'right', ctlTextHtml('选集/片源'), '选集/片源', () => {
        setDmPanel(false)
        setSpeedOpen(false)
        setDrawer((v) => !v)
      })
      // 横屏按钮放最最右下角：index 50 比选集(40) 更靠右；横屏时切回竖屏
      mountCtl(
        'mxRotate',
        50,
        'right',
        ctlHtml('rotate', landscapeRef.current ? '竖屏' : '横屏'),
        landscapeRef.current ? '竖屏播放' : '横屏播放',
        () => toggleLandscape()
      )
      // 弹幕信息只做展示，不能接触摸，否则拖进度条会误触弹幕设置
      mountCtl('mxDmInfo', 8, 'right', dmInfoHtml(dmRef.current, live.current.dmOn), '', () => {
        /* pointer-events: none，不会触发 */
      })
      // 弹幕时间校准胶囊：位于弹幕开关左边，三段共用底栏容器，内层按钮单独处理点击
      mountCtl('mxDmOffset', 9, 'right', dmDelayHtml(dmDelayRef.current), '弹幕时间校准', () => {
        /* 点击由内部 − / 0s / + 三段按钮分别处理 */
      })
      {
        const offsetHost = ctlEl('mxDmOffset')
        syncDmDelayCtl(offsetHost, dmDelayRef.current)
        offsetHost?.querySelector<HTMLElement>('.mx-dmo')?.addEventListener('click', (e) => {
          const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-dmo]')
          if (!btn) return
          e.preventDefault()
          e.stopPropagation()
          const act = btn.dataset.dmo
          if (act === 'minus') nudgeDmDelay(-DM_DELAY_STEP)
          else if (act === 'plus') nudgeDmDelay(DM_DELAY_STEP)
          else resetDmDelay()
        })
      }
      mountCtl('mxDm', 10, 'right', dmCtlHtml('switch', live.current.dmOn), '弹幕开关', () => {
        updateSettings({ danmaku: !live.current.dmOn })
      })
      mountCtl('mxDmSet', 11, 'right', dmCtlHtml('gear', false), '弹幕设置', () => {
        setDrawer(false)
        setSpeedOpen(false)
        setDmPanel((v) => !v)
      })
      // 倍速按钮：点击弹出横向滑杆（0.1x ~ 5x，1x 磁吸归正并轻振）
      mountCtl('mxSpeed', 30, 'right', ctlRateHtml(rateRef.current), '播放速度', () => {
        setDrawer(false)
        setDmPanel(false)
        setGearOpen(false)
        setSubPanel(false)
        measureSpeedPanelX()
        setSpeedOpen((v) => !v)
      })
      // 下载：和详情页共用同一套下载队列与弹窗
      mountCtl('mxDl', 25, 'right', ctlIcon('download'), '下载', () => {
        openDl()
      })
      // 平板上去掉「小窗」和「全屏」：小窗是 Electron 的窗口缩小，安卓没有对应动作；
      // 全屏的 WebView requestFullscreen 也不生效，播放页本来就铺满整屏。

      // 两个弹幕按钮都吃右键：开关右键直接跳设置面板
      const bindCtx = (name: string, fn: () => void): void => {
        // 绑在内层节点上，别让 Artplayer 自己的右键菜单先吃掉
        const el = ctlRef.current[name] ?? ctlEl(name)?.querySelector<HTMLElement>('.mx-ctl')
        if (!el) return
        el.addEventListener('contextmenu', (e) => {
          e.preventDefault()
          e.stopPropagation()
          fn()
        })
      }
      bindCtx('mxDmSet', () => setDmPanel((v) => !v))
      bindCtx('mxDm', () => setDmPanel(true))

      /* 横滑 / 拖动进度条统一使用缩略图进度悬浮窗（见 gestureHud.kind === 'seek'） */

      /* 拖动进度条时显示目标时间/快进秒数：Artplayer 本身只有细小 tooltip，触摸时看不到 */
      const bindProgressHud = (): (() => void) => {
        const progress = stage.querySelector<HTMLElement>('.art-progress')
        if (!progress) return () => {}
        let dragId = -1
        let dragStart = 0
        let hideTimer = 0
        const show = (clientX: number): void => {
          const a = artRef.current
          const video = a?.video
          const duration = Number(video?.duration)
          if (!a || !Number.isFinite(duration) || duration <= 0) return
          const rail = progress.querySelector<HTMLElement>('.art-control-progress') ?? progress
          const rect = rail.getBoundingClientRect()
          if (rect.width <= 0) return
          const ratio = clampNum((clientX - rect.left) / rect.width, 0, 1)
          const target = clampNum(ratio * duration, 0, Math.max(0, duration - 0.2))
          const base = clampNum(dragStart, 0, Math.max(0, duration - 0.2))
          setGestureHud({ kind: 'seek', target, delta: target - base, total: duration })
        }
        const down = (e: PointerEvent): void => {
          if (e.pointerType === 'mouse' && e.button !== 0) return
          if (hideTimer) {
            window.clearTimeout(hideTimer)
            hideTimer = 0
          }
          dragId = e.pointerId
          const cur = Number(artRef.current?.video?.currentTime ?? artRef.current?.currentTime ?? 0)
          dragStart = Number.isFinite(cur) ? cur : 0
          show(e.clientX)
        }
        const move = (e: PointerEvent): void => {
          if (e.pointerId !== dragId) return
          show(e.clientX)
        }
        const up = (e: PointerEvent): void => {
          if (e.pointerId !== dragId) return
          dragId = -1
          if (hideTimer) window.clearTimeout(hideTimer)
          hideTimer = window.setTimeout(() => {
            hideTimer = 0
            setGestureHud((prev) => (prev?.kind === 'seek' ? null : prev))
          }, 650)
        }
        progress.addEventListener('pointerdown', down)
        window.addEventListener('pointermove', move, true)
        window.addEventListener('pointerup', up, true)
        window.addEventListener('pointercancel', up, true)
        return () => {
          if (hideTimer) window.clearTimeout(hideTimer)
          progress.removeEventListener('pointerdown', down)
          window.removeEventListener('pointermove', move, true)
          window.removeEventListener('pointerup', up, true)
          window.removeEventListener('pointercancel', up, true)
        }
      }
      unbindProgressHud = bindProgressHud()

      // 快进 80 秒按钮：长按（或鼠标右键）打开片头/片尾跳过点设置
      const fwdEl = ctlRef.current.mxFwd80 ?? ctlEl('mxFwd80')?.querySelector<HTMLElement>('.mx-ctl')
      if (fwdEl) {
        let holdTimer = 0
        let sx = 0
        let sy = 0
        const clearHold = (): void => {
          if (holdTimer) {
            window.clearTimeout(holdTimer)
            holdTimer = 0
          }
        }
        fwdEl.addEventListener('pointerdown', (e) => {
          sx = e.clientX
          sy = e.clientY
          clearHold()
          holdTimer = window.setTimeout(() => {
            holdTimer = 0
            skipLongAtRef.current = Date.now()
            setSkipMenu(true)
            try {
              navigator.vibrate?.(18)
            } catch {
              /* ignore */
            }
          }, 520)
        })
        fwdEl.addEventListener('pointermove', (e) => {
          if (Math.abs(e.clientX - sx) > 8 || Math.abs(e.clientY - sy) > 8) clearHold()
        })
        fwdEl.addEventListener('pointerup', clearHold)
        fwdEl.addEventListener('pointercancel', clearHold)
        fwdEl.addEventListener('pointerleave', clearHold)
        fwdEl.addEventListener('contextmenu', (e) => {
          e.preventDefault()
          e.stopPropagation()
          setSkipMenu(true)
        })
      }

      art.on('video:timeupdate', () => save())
      art.on('video:pause', () => save(true))
      art.on('video:error', () => {
        const code = art?.video?.error?.code
        const decodeFail = code === 3 || code === 4
        const raw = decodeFail
          ? code === 4
            ? 'MEDIA_ERR_SRC_NOT_SUPPORTED（播放器不支持该编码）'
            : 'MEDIA_ERR_DECODE（播放器解码失败）'
          : `视频加载失败${code ? `（错误码 ${code}）` : ''}：地址可能失效、需要 Referer 或 CDN 拒绝`
        const info = classifyPlayFailure(decodeFail ? 'decode' : 'player', raw)
        reportSourcePlay(false, `${info.label}：${info.detail}`)
        void tryAutoSwap(info.label).then((swapped) => {
          if (!swapped) setError(info.message)
        })
      })
      art.on('volumeChange', () => {
        const nv = art?.volume ?? 0.8
        try {
          localStorage.setItem('smx.volume', String(nv))
        } catch {
          /* ignore */
        }
        const k = titleKeyRef.current
        if (k) patchTitleMem(k, { volume: nv })
      })
      art.on('video:ended', () => {
        save(true)
        // 播完了清掉换源临时进度，避免把片尾秒数带到下一集 / 下一个源
        carryRef.current = 0
        pendingSwitchCarry = null
        if (autoNext && next >= 0) {
          setHint('本集播完，2 秒后自动下一集')
          window.setTimeout(() => {
            if (alive) goTo(lineIndex, next)
          }, 2000)
        }
      })

      /*
       * 最难处理的一种「卡」不是报错，是一直转圈：
       * 地址解析出来了、播放器也挂上了，但读不出数据，界面就永远停在加载动画上。
       * 给它 12 秒，还没有一帧画面就换下一个源。
       *
       * 但「慢」和「死」要分开：metadata 已经读到（readyState ≥ 1）说明地址是活的，
       * 只是分片慢，这时候再宽限一轮，否则会把能播的源一个个换掉，永远起不来。
       */
      const stopWatchdog = (): void => {
        if (watchdogRef.current) {
          window.clearTimeout(watchdogRef.current)
          watchdogRef.current = 0
        }
      }
      const armWatchdog = (): void => {
        stopWatchdog()
        watchdogRef.current = window.setTimeout(() => {
          watchdogRef.current = 0
          const v = art?.video
          // 续播 seek 会把 currentTime 提前设到历史进度，不能据此判断已经出画面；只认 readyState 足够
          if (!v || v.readyState >= 3) return
          if (!watchdogGrace && v.readyState >= 1) {
            watchdogGrace = true
            armWatchdog()
            return
          }
          const info = classifyPlayFailure('timeout', '12 秒未出画面')
          reportSourcePlay(false, `${info.label}：${info.detail}`)
          void tryAutoSwap(info.label).then((swapped) => {
            if (!swapped && alive) setError(info.message)
          })
        }, 12000)
      }
      /*
       * Artplayer 的转圈经常赖着不走：HLS 流常停在 readyState 2，
       * 它就一直认为还在加载，画面明明已经在放了，中间还挂个圈。
       * 播起来就在根元素上打个标记，CSS 里把那个圈压掉；暂停再放开。
       */
      const playerEl = (): Element | null => stage.querySelector('.art-video-player')
      const markPlaying = (): void => {
        playerEl()?.classList.add('mx-playing')
      }
      const unmarkPlaying = (): void => {
        playerEl()?.classList.remove('mx-playing')
      }
      /*
       * 网速波动进入缓冲时，视频本身并没有被用户暂停；左下角按钮继续保持
       * 「正在播放」的样子（暂停条），不要切成播放三角，免得用户以为误触了暂停。
       */
      const markBuffering = (): void => {
        if (art?.video && !art.video.paused) playerEl()?.classList.add('mx-buffering')
      }
      const clearBuffering = (): void => {
        playerEl()?.classList.remove('mx-buffering')
      }
      // 慢源晚一步出画面时，把之前挂出的「加载不出画面」错误条收掉，别盖着正在播的视频
      const clearPlaybackError = (): void => setError((prev) => (prev ? '' : prev))

      art.on('video:playing', () => {
        watchdogGrace = false
        stopWatchdog()
        clearBuffering()
        markPlaying()
        setStarted(true)
        setRefreshing(false)
        clearPlaybackError()
        reportSourcePlay(true)
      })
      art.on('video:waiting', markBuffering)
      art.on('video:stalled', markBuffering)
      art.on('video:timeupdate', () => {
        stopWatchdog()
        markPlaying()
        setStarted(true)
        if (art?.video.currentTime && art.video.currentTime > 0.2) clearPlaybackError()
      })
      // 有画面了就直接上屏，不用等 playing 事件（有的源第一帧来了不给事件）
      art.on('video:canplay', () => {
        stopWatchdog()
        if ((art?.video.readyState ?? 0) >= 3) {
          setStarted(true)
          clearPlaybackError()
          reportSourcePlay(true)
        }
      })
      art.on('video:pause', () => {
        clearBuffering()
        unmarkPlaying()
      })
      armWatchdog()
    }

    window.api
      .resolve(episode.url, referer)
      .then(async (r) => {
        if (!alive) return
        if (!r.ok || !r.url) {
          const info = classifyPlayFailure('resolve', r.error ?? '这个地址没能解析出可播地址')
          reportSourcePlay(false, `${info.label}：${info.detail}`)
          void tryAutoSwap(info.label).then((swapped) => {
            if (!swapped && alive) setError(info.message)
          })
          return
        }
        // 平板端：先拉一次播放列表，确认这条线路没被 CDN 按区域拒掉，再交给播放器
        const check = extraApi().check
        if (check && settingsRef.current.preflight !== false) {
          const c = await check(r.url, referer, r.headers)
          if (!alive) return
          if (!c.ok) {
            const raw = c.blocked
              ? `m3u8 403：CDN 拒绝本机 IP（${c.error || '连接被重置'}）`
              : c.error || '这条线路连不上（网络异常）'
            const info = classifyPlayFailure('preflight', raw)
            reportSourcePlay(false, `${info.label}：${info.detail}`)
            void tryAutoSwap(info.label).then((swapped) => {
              if (!swapped && alive) setError(info.message)
            })
            return
          }
        }
        mount(r.url, r.headers)
      })
      .catch((err: Error) => {
        if (!alive) return
        const info = classifyPlayFailure('resolve', err.message || '播放地址解析失败')
        reportSourcePlay(false, `${info.label}：${info.detail}`)
        void tryAutoSwap(info.label).then((swapped) => {
          if (!swapped && alive) setError(info.message)
        })
      })

    return () => {
      alive = false
      if (watchdogRef.current) {
        window.clearTimeout(watchdogRef.current)
        watchdogRef.current = 0
      }
      unbindProgressHud?.()
      unbindProgressHud = null
      unbindPlayGuards?.()
      unbindPlayGuards = null
      save(true)
      artRef.current = null
      artRouteRef.current = ''
      setArt(null)
      if (art) {
        try {
          art.destroy()
        } catch {
          /* 已经销毁过 */
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [episode?.url, reloadTick])

  const quickLabel = '不想等就换一个：'
  const quickFoot = '3 秒没画面会自动切到绿色可播源，不用退出去重新找片'
  const loadTitle =
    swapNote ||
    (refreshing
      ? '正在刷新片源，重新连接…'
      : greenQuick && preparing
        ? `3 秒没画面就自动切到「${greenQuick.name}」`
        : payloadFresh
          ? '正在加载此片源…'
          : '正在准备播放…')
  const loadSub = [
    payloadFresh ? detail?.siteName : '',
    episode?.name,
    !detail ? nameFromUrl : '',
    waited >= 3 ? `已等 ${waited} 秒` : ''
  ]
    .filter(Boolean)
    .join(' · ')
  const errInfo = error ? parsePlayFailure(error) : null

  /* 手动搜弹幕：先按名字搜候选，用户挑一个就直接用它的弹幕，并把选择记住 */
  const doFind = useCallback(async (): Promise<void> => {
    const kw = findKw.trim()
    if (!kw) return
    setFindBusy(true)
    setFindErr('')
    setFindHits(null)
    try {
      setFindHits(await window.api.danmakuSearch(kw))
    } catch (e) {
      setFindErr(`搜索失败：${(e as Error).message}`)
    } finally {
      setFindBusy(false)
    }
  }, [findKw])

  const doPick = useCallback(
    async (hit: DanmakuHit): Promise<void> => {
      setFindBusy(true)
      setFindErr('')
      try {
        const r = await window.api.danmakuPick(
          hit.animeId,
          detail?.name ?? '',
          hit.animeTitle,
          episode?.name ?? '正片',
          epIndex,
          hit.provider
        )
        if (r.ok) {
          setDm(r)
          setDmFind(false)
          setHint(`已换成「${hit.animeTitle}」的弹幕，共 ${r.count} 条，以后这部片自动用它`)
          window.setTimeout(() => setHint(''), 4500)
        } else {
          setFindErr(r.error ?? '这个条目没取到弹幕')
        }
      } catch (e) {
        setFindErr(`取弹幕失败：${(e as Error).message}`)
      } finally {
        setFindBusy(false)
      }
    },
    [detail?.name, episode?.name, epIndex]
  )

  /* 撤销手动指定，回到按片名自动匹配 */
  const doForget = useCallback(async (): Promise<void> => {
    const name = detail?.name ?? ''
    if (!name) return
    setFindBusy(true)
    try {
      await window.api.danmakuForget(name)
      const r = await window.api.danmaku(name, episode?.name ?? '正片', epIndex, {
        year: detail?.year,
        typeName: detail?.typeName,
        classes: detail?.classes,
        alias: detail?.sub
      })
      if (r.ok) {
        setDm(r)
        setHint(`已恢复自动匹配，当前 ${r.count} 条弹幕`)
      } else {
        // 自动匹配这步没结果就别把屏幕上现有的弹幕一起清掉，看着像点坏了
        setHint('已恢复自动匹配，但这部片没匹配到弹幕')
      }
      window.setTimeout(() => setHint(''), 4000)
    } finally {
      setFindBusy(false)
    }
  }, [detail?.name, detail?.year, detail?.typeName, detail?.classes, detail?.sub, episode?.name, epIndex])

  /* 弹幕过滤：关键词屏蔽 + 片头 N 秒屏蔽（在播放页统一过滤，两种聚合结果都生效） */
  const dmItems = useMemo(() => {
    const list = dm?.comments ?? []
    const raw = (settings.danmakuBlockKeywords ?? '').trim()
    const words = raw
      ? raw.split(/[,，\s]+/).map((x) => x.trim().toLowerCase()).filter(Boolean)
      : []
    const introSec = Math.max(0, Number(settings.danmakuBlockIntroSec ?? 0) || 0)
    if (!words.length && !introSec) return list
    return list.filter((it) => {
      if (introSec && it.time < introSec) return false
      if (words.length) {
        const tx = it.text.toLowerCase()
        if (words.some((w) => tx.includes(w))) return false
      }
      return true
    })
  }, [dm, settings.danmakuBlockKeywords, settings.danmakuBlockIntroSec])

  /* 外挂字幕：本地选择 .srt/.vtt 文件 */
  const pickSub = useCallback(async (): Promise<void> => {
    const f = await pickSubtitleFile()
    if (!f) return
    const cues = parseSubtitle(f.text)
    if (!cues.length) {
      setHint('这个字幕文件没有解析到台词（支持 SRT / VTT）')
      window.setTimeout(() => setHint(''), 3500)
      return
    }
    setSubCues(cues)
    setSubName(f.name)
    setHint(`已加载字幕：${f.name}（${cues.length} 条）`)
    window.setTimeout(() => setHint(''), 3500)
  }, [])

  /* 悬浮齿轮里勾选/取消底部按钮显示，配置写 localStorage 持久化 */
  const toggleCtrl = useCallback((name: string): void => {
    setHiddenCtrls((prev) => {
      const next = new Set(prev)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      saveHiddenCtrls(next)
      return next
    })
  }, [])
  useEffect(() => {
    for (const it of PLAYER_CTRL_ITEMS) {
      const sel = it.selector ?? `.art-control-${it.name}`
      const hide = hiddenCtrls.has(it.name)
      document.querySelectorAll<HTMLElement>(sel).forEach((el) => {
        el.style.display = hide ? 'none' : ''
      })
    }
  }, [hiddenCtrls, art, reloadTick, retryTick])

  /* 键鼠 / 手柄：方向键或手柄控制进度、音量、播放与选集 */
  useEffect(() => {
    const isTyping = (t: EventTarget | null): boolean => {
      const el = t as HTMLElement | null
      return Boolean(el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))
    }
    const onKey = (e: KeyboardEvent): void => {
      if (isTyping(e.target) || dmFind || skipMenu || gearOpen) return
      const a = artRef.current
      if (!a) return
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        skipBySeconds(a, e.key === 'ArrowLeft' ? -10 : 10)
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault()
        const v = Math.min(1, Math.max(0, a.volume + (e.key === 'ArrowUp' ? 0.05 : -0.05)))
        a.volume = v
      } else if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault()
        togglePlayPause(a)
      } else if (e.key.toLowerCase() === 'n') {
        if (live.current.next >= 0) goTo(lineIndex, live.current.next)
      } else if (e.key.toLowerCase() === 'p') {
        if (live.current.prev >= 0) goTo(lineIndex, live.current.prev)
      }
    }
    window.addEventListener('keydown', onKey)
    let prev: boolean[] = []
    let raf = 0
    let lastPad = 0
    const poll = (ts: number): void => {
      raf = requestAnimationFrame(poll)
      if (ts - lastPad < 110) return
      lastPad = ts
      const pads = navigator.getGamepads?.() ?? []
      const pad = Array.from(pads).find((p): p is Gamepad => Boolean(p && p.connected))
      const a = artRef.current
      if (!pad || !a) {
        prev = []
        return
      }
      const b = pad.buttons.map((x) => x.pressed)
      const hit = (i: number): boolean => Boolean(b[i] && !prev[i])
      prev = b
      if (hit(0)) togglePlayPause(a)
      if (hit(1)) {
        try {
          a.video.pause()
        } catch {
          /* ignore */
        }
        navigate(-1)
      }
      if (hit(14)) skipBySeconds(a, -10)
      if (hit(15)) skipBySeconds(a, 10)
      if (hit(12)) a.volume = Math.min(1, Math.max(0, a.volume - 0.05))
      if (hit(13)) a.volume = Math.min(1, Math.max(0, a.volume + 0.05))
      if (hit(4)) {
        if (live.current.prev >= 0) goTo(lineIndex, live.current.prev)
      }
      if (hit(5)) {
        if (live.current.next >= 0) goTo(lineIndex, live.current.next)
      }
      if (hit(3)) cycleRate()
      if (hit(9)) setDrawer((v) => !v)
    }
    raf = requestAnimationFrame(poll)
    return () => {
      window.removeEventListener('keydown', onKey)
      cancelAnimationFrame(raf)
    }
  }, [dmFind, skipMenu, gearOpen, lineIndex, navigate, cycleRate])

  const rateRatio = speedRatioFromRate(rate)

  return (
    <div className="player-page">
      <div className="player-stage" ref={stageRef} />
      <SubtitleLayer
        art={art}
        cues={subCues}
        offsetSec={settings.subtitleOffsetSec ?? 0}
        fontSize={settings.subtitleFontSize ?? 22}
      />

      {/*
       * 起播浮层：解析完地址、播放器挂上了，但还没出画面的那几秒原来是纯黑的。
       * 盖一张小卡片说清楚在等哪个源、等了几秒，顺手把别的线路/站点摆出来。
       */}
      {preparing ? (
        <div className="stage-load">
          <div className="sl-card">
            <div className="sl-head">
              <span className="sl-spin" />
              <div className="sl-text">
                <div className="sl-title">{loadTitle}</div>
                <div className="sl-sub">{loadSub}</div>
              </div>
            </div>
            {quickSources.length ? (
              <>
                <div className="sl-label">{quickLabel}</div>
                <div className="sl-list">
                  {quickSources.map(({ c, info }) => {
                    const state =
                      info?.status === 'ok'
                        ? 'ok'
                        : info?.status === 'fail'
                          ? 'fail'
                          : info?.status === 'loading'
                            ? 'checking'
                            : 'idle'
                    const realRes = info?.width && info?.height ? `${info.width}×${info.height}` : ''
                    const shortRes = realRes
                      ? qualityLabel(info?.width, info?.height)
                      : c.claimed
                        ? `标称 ${c.claimed}`
                        : '清晰度未知'
                    const fullRes = realRes
                      ? `${qualityLabel(info?.width, info?.height)}（${realRes}）`
                      : c.claimed
                        ? `标称 ${c.claimed}（未测出实际分辨率）`
                        : '清晰度未知'
                    const probeMs = info?.ms !== undefined ? `验证 ${(info.ms / 1000).toFixed(1)}s` : ''
                    const sub =
                      state === 'ok'
                        ? [shortRes, '可播', probeMs, c.sub].filter(Boolean).join(' · ')
                        : state === 'fail'
                          ? `不可播 · ${c.sub}`
                          : c.sub
                    const tip =
                      state === 'ok'
                        ? [fullRes, '可播', probeMs, c.sub].filter(Boolean).join(' · ')
                        : state === 'fail'
                          ? `不可播：${info?.error || '线路不可用'}`
                          : state === 'checking'
                            ? '正在检测能否播放'
                            : '未检测'
                    return (
                      <button
                        type="button"
                        key={`${c.order}|${c.key}|${c.siteId}|${c.vodId}|${c.lineIndex}`}
                        className={`sl-item${state === 'fail' ? ' is-fail' : ''}`}
                        onClick={() => {
                          quickAutoTriedRef.current.clear()
                          quickAutoSwappedRef.current = false
                          c.go()
                        }}
                        title={state === 'ok' ? `${c.name} · ${tip}` : `${c.name} · ${sub} · ${tip}`}
                      >
                        <span className="sl-item-main">
                          <i className={`sl-dot is-${state}`} aria-hidden="true" />
                          <span className="sl-item-name">{c.name}</span>
                        </span>
                        <span className="sl-item-sub">{sub}</span>
                      </button>
                    )
                  })}
                </div>
              </>
            ) : null}
            {payloadFresh ? <div className="sl-foot">{quickFoot}</div> : null}
          </div>
        </div>
      ) : null}
      <Danmaku
        art={art}
        items={dmItems}
        enabled={dmOn && Boolean(dm?.ok)}
        opacity={settings.danmakuOpacity ?? 0.85}
        area={settings.danmakuArea ?? 0.25}
        top={settings.danmakuTop ?? 8}
        fontSize={settings.danmakuFontSize ?? 20}
        lineGap={settings.danmakuLineGap ?? 1.6}
        speed={settings.danmakuSpeed ?? 100}
        noOverlap={settings.danmakuNoOverlap ?? true}
        maxOnScreen={settings.danmakuMaxOnScreen ?? 80}
        avoidStats={anyStat}
        delay={dmDelay}
      />

      <div className="player-top">
        <button type="button" className="player-back" title="返回（Esc）" onClick={() => navigate(-1)}>
          <Icon name="left" size={20} />
        </button>
        <button
          type="button"
          className="player-title"
          title="查看影片详情"
          aria-label="查看影片详情"
          onClick={() => navigate(`/detail/${encodeURIComponent(siteId)}/${encodeURIComponent(vodId)}`)}
        >
          <span className="pt-name">{detail?.name ?? nameFromUrl ?? (error ? '加载失败' : '加载中')}</span>
          <span className="pt-sub">{episode?.name ?? ''}</span>
          <Icon name="chevron-right" size={14} className="pt-arrow" />
        </button>
        <button
          type="button"
          className={`player-mini-btn player-refresh-btn${refreshing ? ' refreshing' : ''}`}
          title="刷新片源（卡顿时重新连接）"
          aria-label="刷新片源"
          disabled={refreshing}
          onClick={refreshSource}
        >
          <Icon name="refresh" size={17} className="mx-refresh-ico" />
        </button>
        <button
          type="button"
          className={`player-mini-btn${miniOn ? ' on' : ''}`}
          title="画中画"
          aria-label="画中画"
          onClick={() => void window.api.win.mini()}
        >
          <Icon name="window-mini" size={17} />
        </button>
        <button
          type="button"
          className={`bg-play-btn${bgPlay ? ' on' : ''}`}
          title="单击开启/关闭后台播放，双击直接退到后台"
          aria-pressed={bgPlay}
          onClick={onBgClick}
        >
          后台播放
        </button>
      </div>

      {anyStat ? (
        <PlayerStats art={art} prefs={statPrefs} opacity={statOpacity / 100} hudRef={statsRef} />
      ) : null}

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
                <b>{typeof titleMem.intro === 'number' ? fmtTime(titleMem.intro) : '未设置'}</b> · 片尾开始点{' '}
                <b>{typeof titleMem.outro === 'number' ? fmtTime(titleMem.outro) : '未设置'}</b>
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
              <div className="dms-ep">正在看：{titleForMem || '未知片名'}</div>
            </div>
          </div>
        </div>
      ) : null}

      {dmFind ? (
        <div
          className="dms-mask"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setDmFind(false)
          }}
        >
          <div className="dms-panel" role="dialog" aria-label="手动搜索弹幕">
            <div className="dms-head">
              <span>手动找弹幕</span>
              <button type="button" className="dms-x" onClick={() => setDmFind(false)} title="关闭">
                <Icon name="close" size={13} />
              </button>
            </div>
            <div className="dms-body">
              <div className="dms-tip">片名打错字、或者弹幕库里叫法不一样时，填个准确名字再搜一次。</div>
              <div className="dms-row">
                <input
                  className="dms-input"
                  value={findKw}
                  placeholder="片名，比如 超人：钢铁之躯"
                  onChange={(e) => setFindKw(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void doFind()
                  }}
                />
                <button
                  type="button"
                  className="btn btn-sm dms-go"
                  disabled={findBusy || !findKw.trim()}
                  onClick={() => void doFind()}
                >
                  {findBusy ? '搜索中…' : '搜索'}
                </button>
              </div>
              <div className="dms-ep">
                正在看：{detail?.name ?? ''}
                {episode?.name ? ` · ${episode.name}` : ''}
              </div>
              {dm?.picked ? (
                <div className="dms-picked">
                  <span>当前手动指定：{dm.picked}</span>
                  <button
                    type="button"
                    className="dms-clear"
                    disabled={findBusy}
                    onClick={() => void doForget()}
                  >
                    恢复自动匹配
                  </button>
                </div>
              ) : null}
              {findErr ? <div className="dms-err">{findErr}</div> : null}
              {findHits ? (
                findHits.length ? (
                  <div className="dms-list">
                    {findHits.map((h) => (
                      <button
                        type="button"
                        key={h.animeId}
                        className="dms-item"
                        disabled={findBusy}
                        onClick={() => void doPick(h)}
                      >
                        <span className="dms-item-name">{h.animeTitle}</span>
                        <span className="dms-item-sub">
                          {[h.typeDescription, h.episodeCount ? `${h.episodeCount} 集` : '', hitSourceLabel(h)]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="dms-empty">没搜到，换个写法再试（比如去掉副标题、只留主名）</div>
                )
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {dmPanel ? (
        <div className="dmx-panel" role="dialog" aria-label="弹幕设置" ref={dmPanelRef}>
          <div className="sheet-grab" ref={dmGrabRef} aria-hidden>
            <span />
          </div>
          <div className="dmx-head">
            <span>弹幕设置</span>
            <button type="button" className="dmx-close" onClick={() => setDmPanel(false)} title="关闭">
              <Icon name="close" size={13} />
            </button>
          </div>

          <div className="dmx-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              className={dmTab === 'look' ? 'on' : ''}
              aria-selected={dmTab === 'look'}
              onClick={() => setDmTab('look')}
            >
              外观
            </button>
            <button
              type="button"
              role="tab"
              className={dmTab === 'play' ? 'on' : ''}
              aria-selected={dmTab === 'play'}
              onClick={() => setDmTab('play')}
            >
              播放
            </button>
          </div>

          {dmTab === 'look' ? (
            <>
              <div className="dmx-label">显示效果</div>
              <DmxSlider
                label="字体大小"
                value={settings.danmakuFontSize ?? 20}
                min={16}
                max={40}
                unit="px"
                onChange={(v) => updateSettings({ danmakuFontSize: v })}
              />
              <DmxSlider
                label="不透明度"
                value={Math.round((settings.danmakuOpacity ?? 0.85) * 100)}
                min={20}
                max={100}
                step={5}
                unit="%"
                onChange={(v) => updateSettings({ danmakuOpacity: v / 100 })}
              />
              <DmxSlider
                label="显示区域"
                value={dmAreaPct(settings.danmakuArea)}
                min={10}
                max={100}
                step={5}
                unit="%"
                onChange={(v) => updateSettings({ danmakuArea: v / 100 })}
              />
              <DmxSlider
                label="垂直位置"
                value={dmTopPct(settings.danmakuTop)}
                min={0}
                max={40}
                step={1}
                unit="%"
                onChange={(v) => updateSettings({ danmakuTop: v })}
              />
              <DmxSlider
                label="行间距"
                value={Number((settings.danmakuLineGap ?? 1.6).toFixed(1))}
                min={1.2}
                max={3}
                step={0.1}
                onChange={(v) => updateSettings({ danmakuLineGap: v })}
              />
              <DmxSlider
                label="滚动速度"
                value={settings.danmakuSpeed ?? 100}
                min={60}
                max={300}
                step={10}
                onChange={(v) => updateSettings({ danmakuSpeed: v })}
              />
              <div className="dmx-delay">
                <span className="dmx-delay-label">弹幕时间校准</span>
                <span
                  className={`dmx-dmo${dmDelay !== 0 ? ' on' : ''}`}
                  role="group"
                  aria-label="弹幕时间校准"
                >
                  <button
                    type="button"
                    className="dmx-dmo-btn dmx-dmo-minus"
                    aria-label="弹幕提前 2 秒"
                    title="弹幕提前 2 秒（偏移减 2 秒）"
                    onClick={() => nudgeDmDelay(-DM_DELAY_STEP)}
                  >
                    −
                  </button>
                  <button
                    type="button"
                    className="dmx-dmo-btn dmx-dmo-mid"
                    aria-label={`弹幕时间校准：${dmDelayLabel(dmDelay)}，点按归零`}
                    title={dmDelay === 0 ? '弹幕时间已归位（0s）' : `当前${dmDelayLabel(dmDelay)}，点按归零`}
                    onClick={resetDmDelay}
                  >
                    {dmDelayLabel(dmDelay)}
                  </button>
                  <button
                    type="button"
                    className="dmx-dmo-btn dmx-dmo-plus"
                    aria-label="弹幕延后 2 秒"
                    title="弹幕延后 2 秒（偏移加 2 秒）"
                    onClick={() => nudgeDmDelay(DM_DELAY_STEP)}
                  >
                    +
                  </button>
                </span>
              </div>
            </>
          ) : (
            <>
              <div className="dmx-label">播放</div>
              <div className="dmx-card dmx-row">
                <span>显示弹幕</span>
                <button
                  type="button"
                  className={`toggle${dmOn ? ' on' : ''}`}
                  onClick={() => updateSettings({ danmaku: !dmOn })}
                  aria-pressed={dmOn}
                >
                  <span />
                </button>
              </div>
              <div className="dmx-card dmx-row">
                <span>
                  防止重叠
                  <i className="dmx-hint">没空位就等一等，不让字叠在一起</i>
                </span>
                <button
                  type="button"
                  className={`toggle${(settings.danmakuNoOverlap ?? true) ? ' on' : ''}`}
                  onClick={() =>
                    updateSettings({ danmakuNoOverlap: !(settings.danmakuNoOverlap ?? true) })
                  }
                  aria-pressed={settings.danmakuNoOverlap ?? true}
                >
                  <span />
                </button>
              </div>
              <div className="dmx-card dmx-row">
                <span>
                  仅使用弹弹 play
                  <i className="dmx-hint">
                    {dmOnlyDandan
                      ? '只请求弹弹 play，不请求本地多平台聚合'
                      : '关闭时融合本地多平台聚合与弹弹 play，开启后只走弹弹 play'}
                  </i>
                </span>
                <button
                  type="button"
                  className={`toggle${dmOnlyDandan ? ' on' : ''}`}
                  onClick={() => updateSettings({ danmakuOnlyDandan: !dmOnlyDandan })}
                  aria-pressed={dmOnlyDandan}
                >
                  <span />
                </button>
              </div>
              <div className="dmx-card dmx-col">
                <span>屏蔽关键词（弹幕包含任意一个词就不显示）</span>
                <input
                  className="dms-input"
                  value={settings.danmakuBlockKeywords ?? ''}
                  placeholder="多个词用逗号或空格隔开，如：剧透 广告 打卡"
                  onChange={(e) => updateSettings({ danmakuBlockKeywords: e.target.value })}
                />
              </div>
              <div className="dmx-card dmx-row">
                <span>
                  屏蔽片头 N 秒弹幕
                  <i className="dmx-hint">0 表示不屏蔽；片头刷屏严重可设 30~90 秒</i>
                </span>
                <DmxNumberInput
                  value={settings.danmakuBlockIntroSec ?? 0}
                  min={0}
                  max={600}
                  step={5}
                  onChange={(n) => updateSettings({ danmakuBlockIntroSec: n })}
                />
              </div>
              <div className="dmx-card dmx-row">
                <span>
                  同屏最多弹幕数
                  <i className="dmx-hint">默认 80 条；嫌太密可以调低，最高 80 条</i>
                </span>
                <DmxNumberInput
                  value={settings.danmakuMaxOnScreen || 80}
                  min={10}
                  max={80}
                  step={5}
                  onChange={(n) => updateSettings({ danmakuMaxOnScreen: n })}
                />
              </div>
              <div className="dmx-note">
                {dm ? (dm.ok ? `本集共 ${dm.count} 条弹幕` : dm.error || '这一集没找到弹幕') : '弹幕加载中…'}
              </div>
              <button
                type="button"
                className="dmx-find"
                onClick={() => {
                  setFindKw((v) => v || detail?.name || '')
                  setFindErr('')
                  setFindHits([])
                  setDmPanel(false)
                  setDmFind(true)
                }}
              >
                <Icon name="search" size={13} />
                片名对不上？手动搜一次弹幕
              </button>
            </>
          )}
        </div>
      ) : null}

      {dlOpen && detail ? (
        <div
          className="dl-mask"
          onClick={() => {
            if (!dlBusy) setDlOpen(false)
          }}
        >
          <div
            className="dl-modal"
            role="dialog"
            aria-modal="true"
            aria-label="选择下载集数"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="dl-modal-head">
              <div>
                <div className="dl-modal-title">下载 · {detail.name}</div>
                <div className="dl-modal-sub">
                  {lineLabel(lines[dlLineIdx]?.name, dlLineIdx)} · {lines[dlLineIdx]?.episodes?.length ?? 0} 集 · 离线保存到手机
                </div>
              </div>
              <button
                type="button"
                className="dl-modal-close"
                aria-label="关闭"
                disabled={dlBusy}
                onClick={() => setDlOpen(false)}
              >
                <Icon name="close" size={18} />
              </button>
            </div>

            {lines.filter((l) => l.episodes?.length).length > 1 ? (
              <div className="chip-row dl-line-row">
                {lines.map((l, i) =>
                  l.episodes?.length ? (
                    <button
                      type="button"
                      key={`${l.name}-${i}`}
                      className={`chip${i === dlLineIdx ? ' active' : ''}`}
                      disabled={dlBusy}
                      onClick={() => {
                        setDlLineIdx(i)
                        setDlSel(new Set(l.episodes.map((_e, k) => k)))
                      }}
                    >
                      {lineLabel(l.name, i)}
                      {l.episodes.length > 1 ? <span className="chip-count">{l.episodes.length}</span> : null}
                    </button>
                  ) : null
                )}
              </div>
            ) : null}

            <div className="dl-tools">
              <span className="muted">已选 {dlSel.size} 集</span>
              <div className="dl-tools-actions">
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => setDlSel(new Set((lines[dlLineIdx]?.episodes ?? []).map((_e, i) => i)))}
                >
                  全选
                </button>
                <button type="button" className="link-btn" onClick={() => setDlSel(new Set())}>
                  清空
                </button>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => {
                    const eps = lines[dlLineIdx]?.episodes ?? []
                    const start = dlLineIdx === lineIndex ? epIndex : 0
                    setDlSel(new Set(eps.map((_e, i) => i).filter((i) => i >= start)))
                  }}
                >
                  当前及后续
                </button>
              </div>
            </div>

            <div className="dl-ep-grid">
              {(lines[dlLineIdx]?.episodes ?? []).map((ep, i) => {
                const on = dlSel.has(i)
                return (
                  <button
                    type="button"
                    key={`${ep.url}-${i}`}
                    className={`dl-ep${on ? ' on' : ''}`}
                    title={ep.name}
                    onClick={() => toggleDlEp(i)}
                  >
                    <span className="dl-ep-check">{on ? <Icon name="check" size={12} /> : null}</span>
                    <span className="dl-ep-name">{ep.name}</span>
                  </button>
                )
              })}
            </div>

            <div className="dl-modal-foot">
              <span className="muted">下载后可到「我的下载」离线播放</span>
              <div className="dl-modal-actions">
                <button type="button" className="btn" disabled={dlBusy} onClick={() => setDlOpen(false)}>
                  取消
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={dlBusy || !dlSel.size}
                  onClick={() => void submitDl()}
                >
                  {dlBusy ? <span className="spin" /> : <Icon name="download" size={15} />} 开始下载（{dlSel.size}）
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* 点播放设置面板外的任意位置关闭，且不把这次点击传给播放器 */}
      {gearOpen ? (
        <div
          className="player-gear-mask"
          aria-hidden="true"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            setGearOpen(false)
          }}
        />
      ) : null}

      {/* 悬浮齿轮：随播放 UI 显隐；固定在右下角，不响应拖动 */}
      <button
        type="button"
        className={`player-gear-btn${gearOpen ? ' open' : ''}`}
        aria-label="播放设置"
        title="播放设置"
        onClick={(e) => {
          e.stopPropagation()
          setGearOpen((v) => !v)
          setDrawer(false)
          setDmPanel(false)
          setSpeedOpen(false)
        }}
      >
        <Icon name="settings" size={21} strokeWidth={2.5} />
      </button>
      {gearOpen ? (
        <div
          className="player-gear-panel"
          onClick={(e) => e.stopPropagation()}
          role="dialog"
          aria-label="播放设置"
        >
          <div className="pgp-head">
            <span>播放设置</span>
            <button type="button" className="dms-x" onClick={() => setGearOpen(false)} aria-label="关闭">
              <Icon name="close" size={13} />
            </button>
          </div>
          <div className="pgp-sub">底栏按钮与实时信息可勾选/取消，缓冲时间点选即生效；播放、上一集、下一集、弹幕设置固定保留。</div>
          <div className="pgp-scroll">
            <div className="pgp-section-title">底栏按钮</div>
            <div className="pgp-list pgp-grid">
              {PLAYER_CTRL_ITEMS.map((it) => {
                const on = !hiddenCtrls.has(it.name)
                return (
                  <button
                    type="button"
                    key={it.name}
                    className={`pgp-item${on ? ' on' : ''}`}
                    title={it.desc || it.label}
                    onClick={() => toggleCtrl(it.name)}
                    aria-pressed={on}
                  >
                    <span className="pgp-check">{on ? <Icon name="check" size={12} /> : null}</span>
                    <span className="pgp-text">
                      <b>{it.label}</b>
                    </span>
                  </button>
                )
              })}
            </div>
            <div className="pgp-section-title pgp-section-title-buf">
              <span>缓冲时间</span>
              <span className="pgp-count">{settings.bufferSec ?? 30} 秒</span>
            </div>
            <div className="pgp-buf-grid">
              {BUF_OPTIONS.map((o) => {
                const on = (settings.bufferSec ?? 30) === o.sec
                return (
                  <button
                    type="button"
                    key={o.sec}
                    className={`pgp-chip${on ? ' on' : ''}`}
                    title={o.desc}
                    onClick={() => updateSettings({ bufferSec: o.sec })}
                    aria-pressed={on}
                  >
                    {o.label}
                  </button>
                )
              })}
            </div>
            <div className="pgp-buf-desc">
              分片流（m3u8）向前预缓冲的秒数，改动后立即生效；4K 高码率卡顿可调大，网络不稳时别选太大
            </div>
            <div className="pgp-section-title pgp-section-title-stats">
              实时信息{' '}
              <span className="pgp-count">
                {Object.values(statPrefs).filter(Boolean).length
                  ? `已开启 ${Object.values(statPrefs).filter(Boolean).length} 项`
                  : '全部关闭'}
              </span>
            </div>
            <div className="pgp-chip-grid">
              {STAT_OPTIONS.map((opt) => {
                const on = statPrefs[opt.key]
                return (
                  <button
                    type="button"
                    key={opt.key}
                    className={`pgp-chip${on ? ' on' : ''}`}
                    title={opt.desc}
                    onClick={() => toggleStat(opt.key)}
                    aria-pressed={on}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>
            <div className="pgp-opacity">
              <div className="pgp-opacity-head">
                <span>不透明度</span>
                <span className="pgp-count">{statOpacity}%</span>
              </div>
              <input
                type="range"
                className="pgp-opacity-range"
                min={10}
                max={100}
                step={5}
                value={statOpacity}
                style={{ '--pct': `${((statOpacity - 10) / 90) * 100}%` } as CSSProperties}
                onChange={(e) => changeStatOpacity(Number(e.currentTarget.value))}
                aria-label="实时信息不透明度"
                title={`实时信息不透明度 ${statOpacity}%`}
              />
            </div>
          </div>
          <div className="pgp-extra">
            <button
              type="button"
              className="btn btn-sm pgp-reset"
              onClick={() => {
                const empty = new Set<string>()
                saveHiddenCtrls(empty)
                setHiddenCtrls(empty)
              }}
            >
              恢复默认
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => {
                setGearOpen(false)
                setSubPanel(true)
              }}
            >
              字幕与解码…
            </button>
          </div>
        </div>
      ) : null}

      {speedOpen ? (
        <>
          <div
            className="player-speed-mask"
            aria-hidden="true"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.preventDefault()
              e.stopPropagation()
              setSpeedOpen(false)
            }}
          />
          <div
            className="player-speed-panel"
            style={{ '--speed-x': `${speedPanelX}px` } as CSSProperties}
            role="dialog"
            aria-label="播放速度"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="psp-rate" aria-live="polite">
              {rateLabel(rate)}
            </div>
            <div className="psp-bar">
              <button
                type="button"
                className="psp-step psp-minus"
                aria-label="减速 0.1 倍"
                title="减速 0.1x"
                disabled={rate <= RATE_MIN + 0.001}
                onClick={() => stepRate(-RATE_STEP)}
              >
                −
              </button>
              <div
                ref={speedTrackRef}
                className="psp-track"
                role="slider"
                aria-label="播放速度"
                aria-orientation="horizontal"
                aria-valuemin={RATE_MIN}
                aria-valuemax={RATE_MAX}
                aria-valuenow={rate}
                aria-valuetext={rateLabel(rate)}
                onPointerDown={onSpeedTrackPointerDown}
              >
                <div className="psp-rail" aria-hidden="true">
                  <div className="psp-fill" style={{ width: `${rateRatio * 100}%` }} />
                  <div className="psp-one" style={{ left: `${speedRatioFromRate(1) * 100}%` }} />
                  <div className="psp-knob" style={{ left: `${rateRatio * 100}%` }} />
                </div>
              </div>
              <button
                type="button"
                className="psp-step psp-plus"
                aria-label="加速 0.1 倍"
                title="加速 0.1x"
                disabled={rate >= RATE_MAX - 0.001}
                onClick={() => stepRate(RATE_STEP)}
              >
                +
              </button>
            </div>
          </div>
        </>
      ) : null}

      {subPanel ? (
        <div
          className="player-sub-panel"
          role="dialog"
          aria-label="字幕与解码设置"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSubPanel(false)
          }}
        >
          <div className="psp-card">
            <div className="dms-head">
              <span>字幕与解码</span>
              <button type="button" className="dms-x" onClick={() => setSubPanel(false)} aria-label="关闭">
                <Icon name="close" size={13} />
              </button>
            </div>
            <div className="dms-body">
              <div className="dms-tip">
                支持加载本地 .srt / .vtt 外挂字幕，可调字号与时间偏移。{subName ? `当前：${subName}` : '当前未加载字幕。'}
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
              <div className="dmx-card dmx-row" style={{ marginTop: 10 }}>
                <span>字幕字号：{settings.subtitleFontSize ?? 22}px</span>
                <div className="psp-ops">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => updateSettings({ subtitleFontSize: Math.max(14, (settings.subtitleFontSize ?? 22) - 2) })}
                  >
                    小一点
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => updateSettings({ subtitleFontSize: Math.min(40, (settings.subtitleFontSize ?? 22) + 2) })}
                  >
                    大一点
                  </button>
                </div>
              </div>
              <div className="dmx-card dmx-row" style={{ marginTop: 8 }}>
                <span>
                  字幕偏移：{(settings.subtitleOffsetSec ?? 0) > 0 ? '+' : ''}
                  {(settings.subtitleOffsetSec ?? 0).toFixed(1)} 秒
                </span>
                <div className="psp-ops">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      updateSettings({
                        subtitleOffsetSec: Math.round(((settings.subtitleOffsetSec ?? 0) - 0.5) * 10) / 10
                      })
                    }
                  >
                    提前 0.5s
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      updateSettings({
                        subtitleOffsetSec: Math.round(((settings.subtitleOffsetSec ?? 0) + 0.5) * 10) / 10
                      })
                    }
                  >
                    延后 0.5s
                  </button>
                </div>
              </div>
              <div className="dmx-card dmx-row" style={{ marginTop: 12 }}>
                <span>
                  解码模式
                  <i className="dmx-hint">
                    {settings.decodeMode === 'sw'
                      ? '兼容模式：切换片源/刷新后生效，关闭多线程预取，老设备或奇怪编码更稳'
                      : '自动（硬件优先）：切换片源/刷新后生效；遇到花屏、卡顿可切兼容模式'}
                  </i>
                </span>
                <button
                  type="button"
                  className={`toggle${settings.decodeMode === 'sw' ? ' on' : ''}`}
                  aria-pressed={settings.decodeMode === 'sw'}
                  onClick={() => updateSettings({ decodeMode: settings.decodeMode === 'sw' ? 'hw' : 'sw' })}
                >
                  <span />
                </button>
              </div>
              <div className="dms-tip" style={{ marginTop: 8 }}>
                正数偏移表示字幕整体往后延，负数表示提前。
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* 横滑 / 拖动进度条：统一的缩略图进度悬浮窗，画面跟随目标时间点 */}
      <div className={`player-seek-preview${seeking ? '' : ' is-off'}`} aria-hidden="true">
        <SeekFramePreview
          url={playUrl}
          referer={seekPreviewReferer}
          active={seeking}
          time={seekHud?.target ?? 0}
        />
        <div className="pspv-body">
          <div className="pspv-bar">
            <span
              style={{
                width: `${seekHud && seekHud.total > 0 ? clampNum((seekHud.target / seekHud.total) * 100, 0, 100) : 0}%`
              }}
            />
            <i
              style={{
                left: `${seekHud && seekHud.total > 0 ? clampNum((seekHud.target / seekHud.total) * 100, 0, 100) : 0}%`
              }}
            />
          </div>
          <div className="pspv-foot">
            <div className="pspv-row">
              <b className="pspv-time">{fmtTime(seekHud?.target ?? 0)}</b>
              {seekHud && seekHud.total > 0 ? <span className="pspv-total">/ {fmtTime(seekHud.total)}</span> : null}
            </div>
            <div className="pspv-row">
              <span className="pspv-delta">
                {seekHud ? `${seekHud.delta >= 0 ? '快进' : '快退'} ${fmtTime(Math.abs(seekHud.delta))}` : ''}
              </span>
            </div>
          </div>
        </div>
      </div>

      {gestureHud && gestureHud.kind !== 'seek' ? (
        <div className={`player-gesture-hud pgh-${gestureHud.kind}`} aria-live="polite">
          {gestureHud.kind === 'speed' ? (
            <>
              <b className="pgh-main">{gestureHud.value.toFixed(2).replace(/\.?0+$/, '')}x</b>
              <span className="pgh-label">长按倍速</span>
            </>
          ) : (
            <>
              <span className="pgh-label">{gestureHud.kind === 'brightness' ? '亮度' : '音量'}</span>
              <b className="pgh-main">{Math.round(gestureHud.value * 100)}%</b>
            </>
          )}
        </div>
      ) : null}
      {hint ? <div className="player-hint">{hint}</div> : null}
      {error && errInfo ? (
        <div className="player-error">
          <div className="pe-reason">
            <span className="pe-kind">{errInfo.label}</span>
            <span className="pe-detail">{errInfo.detail}</span>
          </div>
          {errInfo.hint ? <div className="pe-hint">{errInfo.hint}</div> : null}
          <span className="pe-row">
            <button
              type="button"
              className="pe-retry"
              onClick={() => {
                // 手动重试等于把自动换源的次数重新算一遍
                triedRef.current.clear()
                healthReportsRef.current.clear()
                setError('')
                setRetryTick((n) => n + 1)
              }}
            >
              重试
            </button>
            {others.length > 1 ? (
              <button
                type="button"
                className="pe-retry"
                onClick={() => {
                  setTab('src')
                  setDrawer(true)
                }}
              >
                换片源
              </button>
            ) : null}
          </span>
          {triedRef.current.size > 1 ? (
            <span className="pe-note">已经自动试过 {triedRef.current.size} 个片源</span>
          ) : null}
        </div>
      ) : null}

      <aside className={`drawer${drawer ? ' open' : ''}`} ref={sheetRef}>
        <div className="sheet-grab" ref={sheetGrabRef} aria-hidden>
          <span />
        </div>
        <div className="drawer-head">
          <div className="drawer-title">
            {tab === 'ep'
              ? `选集 · 共 ${currentLine?.episodes.length ?? 0} 集`
              : `换片源 · ${1 + others.length} 个站点`}
          </div>
          <button type="button" className="drawer-x" aria-label="关闭" onClick={() => setDrawer(false)}>
            <Icon name="close" size={16} />
          </button>
        </div>
        <div className="drawer-tabs">
          <button
            type="button"
            className={tab === 'ep' ? 'on' : ''}
            onClick={() => setTab('ep')}
          >
            选集
          </button>
          <button
            type="button"
            className={tab === 'src' ? 'on' : ''}
            onClick={() => setTab('src')}
          >
            换片源
          </button>
        </div>

        {tab === 'ep' ? (
          <>
            <div className="drawer-lines">
              <div className="drawer-label">线路</div>
              <div className="chip-row drawer-line-row">
                {lines.map((l, i) => (
                  <button
                    type="button"
                    key={`${l.name}-${i}`}
                    className={`chip${i === lineIndex ? ' active' : ''}`}
                    onClick={() => switchLine(i)}
                  >
                    {lineLabel(l.name, i)}
                  </button>
                ))}
              </div>
            </div>
            <div className="drawer-ep-head">
              <div className="drawer-label">分集</div>
              <div className="drawer-sort" role="group" aria-label="选集排序">
                <button
                  type="button"
                  className={epAsc ? 'on' : ''}
                  aria-pressed={epAsc}
                  onClick={() => setEpAsc(true)}
                >
                  正序
                </button>
                <button
                  type="button"
                  className={!epAsc ? 'on' : ''}
                  aria-pressed={!epAsc}
                  onClick={() => setEpAsc(false)}
                >
                  倒序
                </button>
              </div>
            </div>
            <div className="drawer-body" ref={drawerBodyRef}>
              {episodeGroups.map((group) => (
                <section className="ep-group" key={group.key}>
                  {episodeGroups.length > 1 ? <div className="ep-group-label">{group.label}</div> : null}
                  <div className="episode-grid">
                    {group.items.map(({ e, i }) => (
                      <button
                        type="button"
                        key={`${e.url}-${i}`}
                        className={`episode${i === epIndex ? ' active' : ''}${i < epIndex ? ' watched' : ''}`}
                        onClick={() => goTo(lineIndex, i)}
                      >
                        {e.name}
                      </button>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          </>
        ) : (
          <div className="drawer-body" ref={drawerBodyRef}>
            <div className="drawer-label source-probe-head">
              <span>
                同一部片 · {1 + orderedOthers.length} 个站点
                {orderedOthers.length > 0
                  ? srcProbing
                    ? ` · 测速中 ${srcProbedCount}/${orderedOthers.length}`
                    : ` · 可播 ${srcOkCount} 个`
                  : ''}
              </span>
              {orderedOthers.length > 0 && typeof extraApi().probeSource === 'function' ? (
                <button type="button" className="source-probe-reset" onClick={resetSourceProbes}>
                  重新检测
                </button>
              ) : null}
            </div>
            <div className="source-list">
              <div className="source-item active">
                <div className="source-main">
                  <div className="source-name">{detail?.siteName || siteId}</div>
                  <div className="source-sub">当前正在播</div>
                </div>
                <Icon name="check" size={15} />
              </div>
              {orderedOthers.map(({ o, key, info, status, seen }) => {
                const healthText = healthStatText(siteHealth[o.siteId])
                const resText = qualityLabel(info?.width, info?.height)
                const reason = describeProbeReason(info?.error)
                const msText = info?.status === 'ok' && typeof info.ms === 'number' && info.ms > 0 ? fmtProbeMs(info.ms) : ''
                const okText = msText ? `可播 · ${msText}` : '可播'
                const slow = status === 'ok' && typeof info?.ms === 'number' && info.ms > 2000
                const sub =
                  status === 'fail'
                    ? [`不可播：${reason}`, healthText].filter(Boolean).join(' · ')
                    : [resText, healthText, o.remarks || '换这个站点播'].filter(Boolean).join(' · ')
                return (
                  <button
                    type="button"
                    className="source-item"
                    key={key}
                    onClick={() => switchOtherSite(o)}
                  >
                    <div className="source-main">
                      <div className="source-name source-name-row">
                        <span className="source-site-name">{o.siteName}</span>
                        {seen ? <span className="source-badge is-seen">已看过</span> : null}
                      </div>
                      <div className="source-sub">{sub}</div>
                    </div>
                    <div className="source-tail">
                      {status === 'loading' ? (
                        <span className="source-probe is-loading">
                          <i className="sp-dot" />
                          测速中…
                        </span>
                      ) : null}
                      {status === 'ok' ? (
                        <span
                          className={`source-probe ${slow ? 'is-slow' : 'is-good'}`}
                          title={slow ? '可以播放，但响应偏慢' : '可以播放'}
                        >
                          <i className="sp-dot" />
                          {okText}
                        </span>
                      ) : null}
                      {status === 'fail' ? (
                        <span className="source-probe is-bad" title={`不可播：${reason}`}>
                          <i className="sp-dot" />
                          不可播
                        </span>
                      ) : null}
                      <Icon name="right" size={15} />
                    </div>
                  </button>
                )
              })}
            </div>
            <p className="muted fs-12" style={{ marginTop: 14 }}>
              换源会停在同一集、同一播放进度；每个站点的进度分开记。
            </p>
          </div>
        )}
      </aside>

      {drawer ? <div className="drawer-mask" onClick={() => setDrawer(false)} /> : null}
    </div>
  )
}








