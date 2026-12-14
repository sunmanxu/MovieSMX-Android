import { Capacitor, registerPlugin } from '@capacitor/core'
import type { UpdateInfo } from '@shared/types'

/**
 * App 内更新：多线路下载 APK + 装包。
 *
 * 为什么不用 WebView 里 fetch：60MB 的包走 WebView 全进内存，还绕不开国内直连
 * GitHub 只有几十 KB/s 的问题。原生侧用 HttpURLConnection 落盘，边下边报进度，
 * 慢线自动换下一条，下完直接用 FileProvider 拉系统安装器。
 */

export interface DlLine {
  name: string
  url: string
}

/**
 * 线路顺序即优先级。国内直连 GitHub release 资产大多几十 KB/s，
 * 原生侧「8 秒后平均速度还不到 200KB/s」就自动换下一条，所以直连放第一个不亏。
 */
const MIRRORS: { name: string; wrap: (u: string) => string }[] = [
  { name: 'GitHub 直连', wrap: (u) => u },
  { name: 'gh-proxy', wrap: (u) => `https://gh-proxy.com/${u}` },
  { name: 'ghfast', wrap: (u) => `https://ghfast.top/${u}` },
  { name: 'ghproxy.net', wrap: (u) => `https://ghproxy.net/${u}` },
  { name: 'moeyy', wrap: (u) => `https://github.moeyy.xyz/${u}` }
]

/** 按优先级生成线路表；rotate>0 时把前 rotate 条挪到末尾（手动换线用） */
export function linesFor(assetUrl: string, rotate = 0): DlLine[] {
  const all = MIRRORS.map((m) => ({ name: m.name, url: m.wrap(assetUrl) }))
  if (!rotate) return all
  const k = ((rotate % all.length) + all.length) % all.length
  return [...all.slice(k), ...all.slice(0, k)]
}

/* ------------------------------------------------------------------ 原生桥 */

interface AppUpdateApi {
  download(o: { lines: string[]; names: string[]; fileName: string; expectedSize?: number }): Promise<{ ok: boolean; error?: string }>
  cancel(): Promise<void>
  install(o: { path: string }): Promise<{ ok: boolean; error?: string; needPermission?: boolean }>
  openInstallSettings(): Promise<void>
  exists(o: { path: string }): Promise<{ exists: boolean; size?: number }>
  openUrl(o: { url: string }): Promise<void>
  addListener<T = unknown>(event: string, cb: (data: T) => void): Promise<{ remove: () => Promise<void> }>
}

const AppUpdate = registerPlugin<AppUpdateApi>('AppUpdate')

/** 外链一律丢给系统浏览器：WebView 里 window.open 多半吞掉，还挡下载 */
export async function openInBrowser(url: string): Promise<void> {
  if (!/^https?:\/\//i.test(url)) return
  try {
    await AppUpdate.openUrl({ url })
  } catch {
    window.open(url, '_blank')
  }
}

/* ------------------------------------------------------------------ 状态 */

export type DlPhase = 'idle' | 'running' | 'done' | 'error'

export interface DlState {
  phase: DlPhase
  /** 0–100，total 未知时为 0 */
  percent: number
  received: number
  total: number
  /** 字节/秒 */
  speed: number
  lineName: string
  lineIndex: number
  lineCount: number
  /** 下完的本地路径 */
  path: string
  error: string
  /** 要装的版本号 */
  version: string
  /** 系统没给「安装未知应用」权限 */
  needPermission: boolean
  /** 下完是否直接弹居中「安装」确认层；App 冷启动恢复上次下载的包时不弹 */
  autoSheet: boolean
}

const INIT: DlState = {
  phase: 'idle',
  percent: 0,
  received: 0,
  total: 0,
  speed: 0,
  lineName: '',
  lineIndex: 0,
  lineCount: 0,
  path: '',
  error: '',
  version: '',
  needPermission: false,
  autoSheet: true
}

let state: DlState = INIT
const listeners = new Set<() => void>()
/** 最近一次更新信息，换线重下时不用再查一遍 */
let lastInfo: UpdateInfo | null = null

function set(patch: Partial<DlState>): void {
  state = { ...state, ...patch }
  for (const fn of listeners) fn()
}

export function dlState(): DlState {
  return state
}

export function subscribeDl(fn: () => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function isNative(): boolean {
  return Capacitor.isNativePlatform()
}

/* --------------------------------------------------------------- 事件绑定 */

/** 下完的包记一笔，App 被杀掉重开还能接着装 */
const LAST_KEY = 'mx.update.lastApk'

function persistDone(): void {
  if (!state.path) return
  try {
    localStorage.setItem(
      LAST_KEY,
      JSON.stringify({ path: state.path, version: state.version, size: state.received, line: state.lineName })
    )
  } catch {
    /* 存不进去不影响安装 */
  }
}

/** App 启动时调一次：缓存里还有下好的包就把「安装」条挂回去 */
export async function restoreDownloaded(): Promise<void> {
  if (state.phase !== 'idle' || !isNative()) return
  let rec: { path?: string; version?: string; size?: number; line?: string } | null = null
  try {
    rec = JSON.parse(localStorage.getItem(LAST_KEY) ?? 'null')
  } catch {
    rec = null
  }
  if (!rec?.path) return
  try {
    const r = await AppUpdate.exists({ path: rec.path })
    if (!r.exists || !r.size) {
      localStorage.removeItem(LAST_KEY)
      return
    }
    set({
      ...INIT,
      phase: 'done',
      percent: 100,
      path: rec.path,
      version: rec.version ?? '',
      received: r.size,
      total: r.size,
      lineName: rec.line ?? '',
      // 冷启动不砸一个弹窗糊用户一脸，只在底部条上留个「安装」
      autoSheet: false
    })
  } catch {
    /* 查不到就当没有 */
  }
}

let bound = false
let binding: Promise<void> | null = null

async function bind(): Promise<void> {
  if (bound || !isNative()) return
  if (binding) return binding
  binding = (async () => {
    await AppUpdate.addListener('switched', (e: { line?: string; lineIndex?: number }) => {
      set({ lineName: e.line ?? '', lineIndex: e.lineIndex ?? 0 })
    })
    await AppUpdate.addListener(
      'progress',
      (e: {
        percent?: number
        received?: number
        total?: number
        speed?: number
        line?: string
        lineIndex?: number
      }) => {
        set({
          phase: 'running',
          percent: Math.max(0, Math.min(100, Math.round(e.percent ?? 0))),
          received: e.received ?? 0,
          total: e.total ?? 0,
          speed: e.speed ?? 0,
          lineName: e.line ?? state.lineName,
          lineIndex: e.lineIndex ?? state.lineIndex
        })
      }
    )
    await AppUpdate.addListener('done', (e: { path?: string; size?: number; line?: string }) => {
      set({
        phase: 'done',
        percent: 100,
        path: e.path ?? '',
        received: e.size ?? state.received,
        total: e.size ?? state.total,
        speed: 0,
        lineName: e.line ?? state.lineName,
        needPermission: false
      })
      persistDone()
    })
    await AppUpdate.addListener('failed', (e: { message?: string }) => {
      set({ phase: 'error', error: e.message ?? '下载失败', speed: 0 })
    })
    bound = true
  })()
  return binding
}

/* --------------------------------------------------------------- 对外动作 */

/** 开始下载；rotate 用于手动换线（跳过前 N 条已经试过的） */
export async function startUpdateDownload(info: UpdateInfo, rotate = 0): Promise<void> {
  lastInfo = info
  if (!info.assetUrl) {
    set({ ...INIT, phase: 'error', error: '这个版本没挂 APK', version: info.latest ?? '' })
    return
  }
  if (state.phase === 'running') return
  const lines = linesFor(info.assetUrl, rotate)
  const version = String(info.latest ?? '').replace(/^v/i, '')
  set({
    ...INIT,
    phase: 'running',
    version,
    lineName: lines[0]?.name ?? '',
    lineCount: lines.length,
    total: info.size ?? 0
  })
  if (!isNative()) {
    set({ phase: 'error', error: '只有 App 内才能下载安装' })
    return
  }
  await bind()
  try {
    const res = await AppUpdate.download({
      lines: lines.map((l) => l.url),
      names: lines.map((l) => l.name),
      fileName: `MovieSMX-Android-v${version || 'update'}.apk`,
      expectedSize: info.size ?? 0
    })
    if (!res.ok) set({ phase: 'error', error: res.error ?? '下载没能开始' })
  } catch (err) {
    set({ phase: 'error', error: (err as Error)?.message ?? '下载没能开始' })
  }
}

/** 换下一条线路重下 */
export async function retryWithNextLine(): Promise<void> {
  if (!lastInfo) return
  const next = state.lineCount ? state.lineIndex + 1 : 1
  await cancelUpdate()
  await startUpdateDownload(lastInfo, next)
}

/** 把上次的更新信息还给界面（重开更新弹窗时不必再查） */
export function lastUpdateInfo(): UpdateInfo | null {
  return lastInfo
}

export async function cancelUpdate(): Promise<void> {
  if (isNative()) {
    try {
      await AppUpdate.cancel()
    } catch {
      /* 没在下载就算了 */
    }
  }
  if (state.phase === 'running') set({ phase: 'idle', speed: 0 })
}

/** 拉起系统安装器 */
export async function installDownloaded(): Promise<string> {
  if (!state.path) return '安装包还没下完'
  if (!isNative()) return '只有 App 内才能安装'
  try {
    const r = await AppUpdate.install({ path: state.path })
    if (r.ok) {
      set({ needPermission: false })
      return ''
    }
    if (r.needPermission) {
      set({ needPermission: true })
      return '需要先允许 MovieSMX 安装应用'
    }
    return r.error ?? '安装器没打开'
  } catch (err) {
    return (err as Error)?.message ?? '安装器没打开'
  }
}

export async function openInstallPermission(): Promise<void> {
  if (!isNative()) return
  try {
    await AppUpdate.openInstallSettings()
  } catch {
    /* 打不开设置页就等用户自己去系统设置 */
  }
}

export function dismissDownload(): void {
  if (state.phase === 'running') return
  if (state.phase === 'done') {
    try {
      localStorage.removeItem(LAST_KEY)
    } catch {
      /* ignore */
    }
  }
  set({ ...INIT })
}
