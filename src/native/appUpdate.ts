import { Capacitor, registerPlugin } from '@capacitor/core'
import type { UpdateInfo } from '@shared/types'
import { APP_VERSION } from './version'
import { PATCH_MAX_RATIO } from './update'

/**
 * App 内更新：多线路下载 APK / 增量补丁 + 装包。
 *
 * 为什么不用 WebView 里 fetch：60MB 的包走 WebView 全进内存，还绕不开国内直连
 * GitHub 只有几十 KB/s 的问题。原生侧用 HttpURLConnection 落盘，边下边报进度，
 * 慢线自动换下一条，下完直接用 FileProvider 拉系统安装器。
 *
 * 增量更新：Release 里同时挂了 `MovieSMX-Android-v旧-to-v新.patch` 时，优先只下
 * 几 MB 的补丁；原生侧用已安装 APK 合成新包并校验签名，任何一步失败自动回退完整包。
 */

export interface DlLine {
  name: string
  url: string
}

/**
 * 线路顺序即优先级。不翻墙时 GitHub 直连经常连不上/很慢，所以把国内能通的镜像放前面，
 * 直连放最后兜底；原生侧「连接 6 秒超时、8 秒后平均速度不到 200KB/s」会自动换下一条。
 */
const MIRRORS: { name: string; wrap: (u: string) => string }[] = [
  { name: 'hk.gh-proxy', wrap: (u) => `https://hk.gh-proxy.com/${u}` },
  { name: 'cdn.gh-proxy', wrap: (u) => `https://cdn.gh-proxy.com/${u}` },
  { name: 'gh-proxy.org', wrap: (u) => `https://gh-proxy.org/${u}` },
  { name: 'gh.dpik', wrap: (u) => `https://gh.dpik.top/${u}` },
  { name: 'gh-proxy.com', wrap: (u) => `https://gh-proxy.com/${u}` },
  { name: 'GitHub 直连', wrap: (u) => u }
]

/** 按优先级生成线路表；rotate>0 时把前 rotate 条挪到末尾（手动换线用） */
export function linesFor(assetUrl: string, rotate = 0): DlLine[] {
  const all = MIRRORS.map((m) => ({ name: m.name, url: m.wrap(assetUrl) }))
  if (!rotate) return all
  const k = ((rotate % all.length) + all.length) % all.length
  return [...all.slice(k), ...all.slice(0, k)]
}

/** 当前更新是否有值得走的增量补丁；没有或差分包太大就返回 null */
export function deltaInfo(info: UpdateInfo | null): { patchSize: number; fullSize: number } | null {
  if (!info?.assetUrl || !info.patchUrl || !info.patchSize || !info.size) return null
  if (info.patchSize <= 0 || info.size <= 0) return null
  if (info.patchSize >= info.size * PATCH_MAX_RATIO) return null
  return { patchSize: info.patchSize, fullSize: info.size }
}

/* ------------------------------------------------------------------ 原生桥 */

interface AppUpdateApi {
  download(o: { lines: string[]; names: string[]; fileName: string; expectedSize?: number }): Promise<{ ok: boolean; error?: string; path?: string }>
  downloadPatch(o: {
    lines: string[]
    names: string[]
    fileName: string
    expectedSize?: number
    fallbackLines: string[]
    fallbackNames: string[]
    targetFileName: string
    targetSize?: number
  }): Promise<{ ok: boolean; error?: string; path?: string }>
  cancel(): Promise<void>
  pause(): Promise<void>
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

export type DlPhase = 'idle' | 'running' | 'paused' | 'done' | 'error'
export type DlMode = 'full' | 'patch'

export interface DlState {
  phase: DlPhase
  /** 本次下载走完整包还是差分包；原生回退后会自动改成 full */
  mode: DlMode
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
  /** 完整包总大小，增量失败回退时用 */
  fullTotal: number
  /** 差分包大小 */
  patchTotal: number
  /** 增量更新回退完整包时的提示 */
  fallbackNote: string
  /** 系统没给「安装未知应用」权限 */
  needPermission: boolean
  /** 下完是否直接弹居中「安装」确认层；App 冷启动恢复上次下载的包时不弹 */
  autoSheet: boolean
}

const INIT: DlState = {
  phase: 'idle',
  mode: 'full',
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
  fullTotal: 0,
  patchTotal: 0,
  fallbackNote: '',
  needPermission: false,
  autoSheet: true
}

let state: DlState = INIT

/** 原生索引属于这次传入的（可能已轮转的）列表；按线路名映射回固定顺序。 */
function canonicalLineIndex(name: string | undefined, fallback = state.lineIndex): number {
  const index = MIRRORS.findIndex((line) => line.name === name)
  return index >= 0 ? index : fallback
}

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
/** 下到一半的进度记一笔，关弹窗 / 重开 App 都能接着下 */
const PARTIAL_KEY = 'mx.update.partial'
let lastPartialSave = 0

function clearPartial(): void {
  try {
    localStorage.removeItem(PARTIAL_KEY)
  } catch {
    /* ignore */
  }
}

function savePartial(force = false): void {
  if (state.phase !== 'running' && state.phase !== 'paused') return
  const now = Date.now()
  if (!force && now - lastPartialSave < 800) return
  lastPartialSave = now
  try {
    localStorage.setItem(
      PARTIAL_KEY,
      JSON.stringify({
        version: state.version,
        mode: state.mode,
        percent: state.percent,
        received: state.received,
        total: state.total,
        lineName: state.lineName,
        lineIndex: state.lineIndex,
        lineCount: state.lineCount,
        path: state.path,
        fullTotal: state.fullTotal,
        patchTotal: state.patchTotal,
        fallbackNote: state.fallbackNote
      })
    )
  } catch {
    /* 存不进去不影响下载 */
  }
}

function persistDone(): void {
  clearPartial()
  if (!state.path) return
  try {
    localStorage.setItem(
      LAST_KEY,
      JSON.stringify({
        path: state.path,
        version: state.version,
        size: state.received,
        line: state.lineName,
        mode: state.mode
      })
    )
  } catch {
    /* 存不进去不影响安装 */
  }
}

/** 比较形如 1.0.7 的版本号：a>b 返回 1，相等返回 0，a<b 返回 -1 */
function compareVersion(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split(/[.+-]/).map((n) => parseInt(n, 10) || 0)
  const pb = b.replace(/^v/i, '').split(/[.+-]/).map((n) => parseInt(n, 10) || 0)
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const x = pa[i] ?? 0
    const y = pb[i] ?? 0
    if (x > y) return 1
    if (x < y) return -1
  }
  return 0
}

function modeOf(v: unknown): DlMode | null {
  return v === 'patch' || v === 'full' ? v : null
}

/** App 启动时调一次：缓存里还有下好的包就把「安装」条挂回去 */
export async function restoreDownloaded(): Promise<void> {
  if (state.phase !== 'idle' || !isNative()) return
  let rec: { path?: string; version?: string; size?: number; line?: string; mode?: string } | null = null
  try {
    rec = JSON.parse(localStorage.getItem(LAST_KEY) ?? 'null')
  } catch {
    rec = null
  }
  if (!rec?.path) return
  // 这个包已经装上（或比当前版本还旧）就别再挂「已下载」的条/弹层了
  if (!rec.version || compareVersion(rec.version, APP_VERSION) <= 0) {
    localStorage.removeItem(LAST_KEY)
    return
  }
  try {
    const r = await AppUpdate.exists({ path: rec.path })
    if (!r.exists || !r.size) {
      localStorage.removeItem(LAST_KEY)
      return
    }
    set({
      ...INIT,
      phase: 'done',
      mode: rec.mode === 'patch' ? 'patch' : 'full',
      percent: 100,
      path: rec.path,
      version: rec.version ?? '',
      received: r.size,
      total: r.size,
      fullTotal: r.size,
      lineName: rec.line ?? '',
      // 冷启动不砸一个弹窗糊用户一脸，只在底部条上留个「安装」
      autoSheet: false
    })
  } catch {
    /* 查不到就当没有 */
  }
}

/** App 启动时：上次暂停的半成品还在就把 paused 状态挂回来 */
export async function restorePartial(): Promise<void> {
  if (state.phase !== 'idle' || !isNative()) return
  let rec: {
    version?: string
    mode?: string
    percent?: number
    received?: number
    total?: number
    lineName?: string
    lineIndex?: number
    lineCount?: number
    path?: string
    fullTotal?: number
    patchTotal?: number
    fallbackNote?: string
  } | null = null
  try {
    rec = JSON.parse(localStorage.getItem(PARTIAL_KEY) ?? 'null')
  } catch {
    rec = null
  }
  if (!rec?.version || !rec.path) return
  if (compareVersion(rec.version, APP_VERSION) <= 0) {
    clearPartial()
    return
  }
  try {
    const r = await AppUpdate.exists({ path: rec.path })
    if (!r.exists || !r.size || r.size < 1024) {
      clearPartial()
      return
    }
    const total = rec.total || 0
    set({
      ...INIT,
      phase: 'paused',
      mode: rec.mode === 'full' ? 'full' : 'patch',
      percent: total > 0 ? Math.min(99, Math.max(1, Math.round((r.size * 100) / total))) : rec.percent || 0,
      received: r.size,
      total,
      lineName: rec.lineName ?? '',
      lineIndex: canonicalLineIndex(rec.lineName, rec.lineIndex ?? 0),
      lineCount: rec.lineCount ?? 0,
      path: rec.path,
      version: rec.version,
      fullTotal: rec.fullTotal ?? 0,
      patchTotal: rec.patchTotal ?? 0,
      fallbackNote: rec.fallbackNote ?? '',
      autoSheet: false
    })
  } catch {
    clearPartial()
  }
}

let bound = false
let binding: Promise<void> | null = null

async function bind(): Promise<void> {
  if (bound || !isNative()) return
  if (binding) return binding
  binding = (async () => {
    await AppUpdate.addListener('switched', (e: { line?: string; mode?: string }) => {
      const m = modeOf(e.mode)
      set({
        lineName: e.line ?? state.lineName,
        lineIndex: canonicalLineIndex(e.line),
        ...(m ? { mode: m } : {})
      })
    })
    await AppUpdate.addListener(
      'progress',
      (e: {
        percent?: number
        received?: number
        total?: number
        speed?: number
        line?: string
        mode?: string
      }) => {
        const m = modeOf(e.mode)
        set({
          phase: 'running',
          percent: Math.max(0, Math.min(100, Math.round(e.percent ?? 0))),
          received: e.received ?? 0,
          total: e.total ?? 0,
          speed: e.speed ?? 0,
          lineName: e.line ?? state.lineName,
          lineIndex: canonicalLineIndex(e.line),
          ...(m ? { mode: m } : {})
        })
        savePartial()
      }
    )
    await AppUpdate.addListener(
      'paused',
      (e: { path?: string; size?: number; line?: string; mode?: string; lineCount?: number }) => {
        const m = modeOf(e.mode)
        const received = e.size ?? state.received
        const total = state.total || 0
        set({
          phase: 'paused',
          percent: total > 0 ? Math.min(99, Math.round((received * 100) / total)) : state.percent,
          received,
          speed: 0,
          path: e.path ?? state.path,
          lineName: e.line ?? state.lineName,
          lineIndex: canonicalLineIndex(e.line),
          lineCount: e.lineCount ?? state.lineCount,
          ...(m ? { mode: m } : {})
        })
        savePartial(true)
      }
    )
    await AppUpdate.addListener(
      'fallback',
      (e: { reason?: string; lineCount?: number; total?: number }) => {
        set({
          phase: 'running',
          mode: 'full',
          percent: 0,
          received: 0,
          total: e.total ?? state.fullTotal,
          speed: 0,
          lineIndex: 0,
          lineCount: e.lineCount ?? state.lineCount,
          lineName: '',
          fallbackNote: e.reason ?? '增量更新不可用，已自动切换完整包'
        })
      }
    )
    await AppUpdate.addListener('done', (e: { path?: string; size?: number; line?: string; mode?: string }) => {
      const m = modeOf(e.mode)
      set({
        phase: 'done',
        percent: 100,
        path: e.path ?? '',
        received: e.size ?? state.received,
        total: e.size ?? state.total,
        speed: 0,
        lineName: e.line ?? state.lineName,
        lineIndex: canonicalLineIndex(e.line),
        needPermission: false,
        ...(m ? { mode: m } : {})
      })
      persistDone()
    })
    await AppUpdate.addListener('failed', (e: { message?: string }) => {
      if (state.phase === 'idle' && e.message === '已取消下载') return
      set({ phase: 'error', error: e.message ?? '下载失败', speed: 0 })
    })
    bound = true
  })()
  return binding
}

/* --------------------------------------------------------------- 对外动作 */

/**
 * 下载状态切换锁：开始 / 暂停 / 继续 / 换线 / 取消这类会动原生任务的操作用它串起来，
 * 连点按钮时只有第一次生效，后一次直接忽略，避免并发 cancel/start 把进度条来回闪。
 */
let transition = false

/** 开始下载；rotate 用于手动换线（跳过前 N 条已经试过的） */
export async function startUpdateDownload(
  info: UpdateInfo,
  rotate = 0,
  opts?: { forceFull?: boolean; notice?: string }
): Promise<void> {
  if (transition) return
  if (state.phase === 'running' || state.phase === 'paused') return
  transition = true
  try {
    await startUpdateDownloadCore(info, rotate, opts)
  } finally {
    transition = false
  }
}

async function startUpdateDownloadCore(
  info: UpdateInfo,
  rotate = 0,
  opts?: { forceFull?: boolean; notice?: string }
): Promise<void> {
  lastInfo = info
  const version = String(info.latest ?? '').replace(/^v/i, '')
  const delta = deltaInfo(info)
  const usePatch = !opts?.forceFull && !!delta
  if (!usePatch && !info.assetUrl) {
    set({ ...INIT, phase: 'error', error: '这个版本没挂 APK', version })
    return
  }
  if (state.phase === 'running' || state.phase === 'paused') return
  clearPartial()

  const sourceUrl = usePatch ? (info.patchUrl as string) : (info.assetUrl as string)
  const lines = linesFor(sourceUrl, rotate)
  set({
    ...INIT,
    phase: 'running',
    mode: usePatch ? 'patch' : 'full',
    version,
    lineName: lines[0]?.name ?? '',
    lineIndex: canonicalLineIndex(lines[0]?.name, 0),
    lineCount: lines.length,
    total: usePatch ? (info.patchSize ?? 0) : (info.size ?? 0),
    fullTotal: info.size ?? 0,
    patchTotal: info.patchSize ?? 0,
    fallbackNote: opts?.notice ?? ''
  })
  if (!isNative()) {
    set({ phase: 'error', error: '只有 App 内才能下载安装' })
    return
  }
  await bind()
  try {
    if (usePatch) {
      const fullLines = linesFor(info.assetUrl as string, 0)
      const res = await AppUpdate.downloadPatch({
        lines: lines.map((l) => l.url),
        names: lines.map((l) => l.name),
        fileName: `MovieSMX-Android-v${version || 'update'}-delta.patch`,
        expectedSize: info.patchSize ?? 0,
        fallbackLines: fullLines.map((l) => l.url),
        fallbackNames: fullLines.map((l) => l.name),
        targetFileName: `MovieSMX-Android-v${version || 'update'}.apk`,
        targetSize: info.size ?? 0
      })
      if (!res.ok) set({ phase: 'error', error: res.error ?? '增量更新没能开始' })
      else if (res.path) set({ path: res.path })
    } else {
      const res = await AppUpdate.download({
        lines: lines.map((l) => l.url),
        names: lines.map((l) => l.name),
        fileName: `MovieSMX-Android-v${version || 'update'}.apk`,
        expectedSize: info.size ?? 0
      })
      if (!res.ok) set({ phase: 'error', error: res.error ?? '下载没能开始' })
      else if (res.path) set({ path: res.path })
    }
  } catch (err) {
    // 旧壳没有 downloadPatch（例如开发时热更新到旧 APK）直接退回完整包
    if (usePatch && dlState().phase === 'running') {
      set({ ...INIT })
      await startUpdateDownloadCore(info, 0, {
        forceFull: true,
        notice: '当前环境不支持增量更新，已改用完整包'
      })
      return
    }
    set({ phase: 'error', error: (err as Error)?.message ?? '下载没能开始' })
  }
}

/** 暂停当前下载：保留已下好的部分，稍后点「继续更新」用 Range 续传 */
export async function pauseUpdate(): Promise<void> {
  if (transition || state.phase !== 'running') return
  transition = true
  try {
    if (isNative()) {
      try {
        await AppUpdate.pause()
      } catch {
        /* 原生没接住就只改界面状态 */
      }
    }
    set({ phase: 'paused', speed: 0 })
    savePartial(true)
  } finally {
    transition = false
  }
}

/** 从暂停状态继续：按当前模式（增量 / 完整包）和线路接着下 */
export async function resumeUpdate(): Promise<void> {
  if (transition || state.phase !== 'paused') return
  transition = true
  try {
    let info = lastInfo
    const ver = state.version
    if (!info || String(info.latest ?? '').replace(/^v/i, '') !== ver) {
      try {
        info = (await window.api.update.check()) as UpdateInfo
        lastInfo = info
      } catch {
        info = null
      }
    }
    if (!info?.assetUrl) {
      set({ phase: 'error', error: '拿不到更新地址，请连网后重新检查更新' })
      return
    }
    const delta = deltaInfo(info)
    const useFull = state.mode === 'full' || !delta
    if (!useFull && !info.patchUrl) {
      set({ phase: 'error', error: '这个版本没有增量包，请重新检查更新' })
      return
    }
    if (!isNative()) {
      set({ phase: 'error', error: '只有 App 内才能继续下载' })
      return
    }
    await bind()
    const sourceUrl = useFull ? info.assetUrl : (info.patchUrl as string)
    const lines = linesFor(sourceUrl, state.lineIndex)
    set({
      phase: 'running',
      mode: useFull ? 'full' : 'patch',
      speed: 0,
      error: '',
      lineName: lines[0]?.name ?? '',
      lineIndex: canonicalLineIndex(lines[0]?.name, 0),
      lineCount: lines.length
    })
    try {
      if (useFull) {
        const res = await AppUpdate.download({
          lines: lines.map((l) => l.url),
          names: lines.map((l) => l.name),
          fileName: `MovieSMX-Android-v${ver || 'update'}.apk`,
          expectedSize: info.size ?? 0
        })
        if (!res.ok) set({ phase: 'error', error: res.error ?? '续传没能开始' })
        else if (res.path) set({ path: res.path })
      } else {
        const fullLines = linesFor(info.assetUrl as string, 0)
        const res = await AppUpdate.downloadPatch({
          lines: lines.map((l) => l.url),
          names: lines.map((l) => l.name),
          fileName: `MovieSMX-Android-v${ver || 'update'}-delta.patch`,
          expectedSize: info.patchSize ?? 0,
          fallbackLines: fullLines.map((l) => l.url),
          fallbackNames: fullLines.map((l) => l.name),
          targetFileName: `MovieSMX-Android-v${ver || 'update'}.apk`,
          targetSize: info.size ?? 0
        })
        if (!res.ok) set({ phase: 'error', error: res.error ?? '续传没能开始' })
        else if (res.path) set({ path: res.path })
      }
    } catch (err) {
      set({ phase: 'error', error: (err as Error)?.message ?? '续传没能开始' })
    }
  } finally {
    transition = false
  }
}

/** 换下一条线路重下 */
export async function retryWithNextLine(): Promise<void> {
  if (!lastInfo || transition) return
  const target = lastInfo
  transition = true
  try {
    const wasFull = state.mode === 'full'
    const notice = state.fallbackNote
    const next = state.lineCount ? state.lineIndex + 1 : 1
    await cancelUpdateInternal()
    await startUpdateDownloadCore(target, next, { forceFull: wasFull, notice })
  } finally {
    transition = false
  }
}

/** 把上次的更新信息还给界面（重开更新弹窗时不必再查） */
export function lastUpdateInfo(): UpdateInfo | null {
  return lastInfo
}

export async function cancelUpdate(): Promise<void> {
  if (transition) return
  transition = true
  try {
    await cancelUpdateInternal()
  } finally {
    transition = false
  }
}

async function cancelUpdateInternal(): Promise<void> {
  if (isNative()) {
    try {
      await AppUpdate.cancel()
    } catch {
      /* 没在下载就算了 */
    }
  }
  clearPartial()
  if (state.phase === 'running' || state.phase === 'paused') set({ phase: 'idle', speed: 0 })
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
  if (state.phase === 'running' || state.phase === 'paused') return
  clearPartial()
  if (state.phase === 'done') {
    try {
      localStorage.removeItem(LAST_KEY)
    } catch {
      /* ignore */
    }
  }
  set({ ...INIT })
}