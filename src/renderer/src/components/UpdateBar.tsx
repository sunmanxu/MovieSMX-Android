import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  dismissDownload,
  dlState,
  installDownloaded,
  openInstallPermission,
  pauseUpdate,
  resumeUpdate,
  retryWithNextLine,
  subscribeDl
} from '@native/appUpdate'
import { toast } from '@/store'
import { Icon } from './Icon'
import { InstallSheet } from './InstallSheet'

/** 「12.3 MB/s」/「860 KB/s」 */
export function fmtSpeed(bps: number): string {
  if (!bps || bps < 1) return ''
  const kb = bps / 1024
  return kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB/s` : `${Math.round(kb)} KB/s`
}

export function fmtMb(bytes: number): string {
  if (!bytes) return ''
  return `${(bytes / 1048576).toFixed(1)} MB`
}

/** 已经问过「装不装」的那个包；用户选过「稍后」就别在切页回来时又砸一次 */
let askedPath = ''

/**
 * 下载进度条：钉在底部导航上方、跨页面常驻。
 *
 * 更新弹窗关掉它也不走 —— 这是老大明确要的：点了下载去干别的，
 * 回来还能看见进度，不至于「不知道下到哪了」。下完自己变成「安装」按钮，
 * 并且先浮一个居中的确认层问一句，别让人去屏幕最下面找。
 */
export function UpdateBar(): JSX.Element | null {
  const st = useSyncExternalStore(subscribeDl, dlState, dlState)
  /** 下完自动浮出居中安装确认层；用户选「稍后」就不再冒头，底部条还留着随时装 */
  const [sheet, setSheet] = useState(false)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)

  /** 连点保护：底部条上的暂停/继续/换线/安装也只认第一次点击 */
  async function runAction(fn: () => Promise<void>): Promise<void> {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      await fn()
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  useEffect(() => {
    if (st.phase === 'done') {
      if (st.autoSheet && askedPath !== st.path) {
        askedPath = st.path
        setSheet(true)
      }
    } else {
      askedPath = ''
      setSheet(false)
    }
  }, [st.phase, st.autoSheet, st.path])

  if (st.phase === 'idle') return null
  // 居中弹层在的时候，底部那条就别再冒出来，两层叠着看着乱
  if (sheet && st.phase === 'done') return <InstallSheet open onClose={() => setSheet(false)} />

  const speed = fmtSpeed(st.speed)
  const size = st.total ? fmtMb(st.total) : ''
  const got = fmtMb(st.received)

  async function onInstall(): Promise<void> {
    await runAction(async () => {
      const err = await installDownloaded()
      if (err) toast(err)
    })
  }

  return (
    <div className={`upd-bar upd-bar-${st.phase}`} role="status">
      <div className="upd-bar-track">
        <span style={{ width: `${st.phase === 'done' ? 100 : Math.max(1, st.percent)}%` }} />
      </div>

      <div className="upd-bar-head">
        <span className="upd-bar-title">
          {st.phase === 'running'
            ? `${st.mode === 'patch' ? '正在增量更新' : '正在下载'} v${st.version || ''}`
            : st.phase === 'paused'
              ? `已暂停更新 v${st.version || ''}`
              : st.phase === 'done'
                ? `v${st.version || ''} 已下载`
                : '下载失败'}
        </span>
        <span className="upd-bar-pct">
          {st.phase === 'running'
            ? st.received > 0
              ? `${st.percent}%`
              : '连接中…'
            : st.phase === 'paused'
              ? `${st.percent}%`
              : st.phase === 'done'
                ? size || ''
                : ''}
        </span>
        <button
          type="button"
          className="upd-bar-x"
          aria-label="收起"
          onClick={() => dismissDownload()}
          disabled={st.phase === 'running' || st.phase === 'paused'}
        >
          <Icon name="close" size={13} />
        </button>
      </div>

      <div className="upd-bar-sub">
        {st.phase === 'running' ? (
          <>
            <span>
              {got}
              {size ? ` / ${size}` : ''}
            </span>
            {speed ? <span className="upd-bar-dot">·</span> : null}
            {speed ? <span>{speed}</span> : null}
            {st.lineName ? <span className="upd-bar-dot">·</span> : null}
            {st.lineName ? <span className="upd-bar-line">{st.lineName}</span> : null}
            {st.mode === 'patch' ? <span className="upd-bar-dot">·</span> : null}
            {st.mode === 'patch' ? <span>增量更新</span> : null}
            {st.fallbackNote ? <span className="upd-bar-dot">·</span> : null}
            {st.fallbackNote ? <span>{st.fallbackNote}</span> : null}
          </>
        ) : null}
        {st.phase === 'paused' ? (
          <span>
            {got}
            {size ? ` / ${size}` : ''} · 进度已保留，点继续更新接着下
          </span>
        ) : null}
        {st.phase === 'done' ? (
          <span>
            {st.needPermission
              ? '要装得先允许 MovieSMX 安装应用'
              : st.mode === 'patch'
                ? '已通过增量更新合成，点安装'
                : '下好了，点安装'}
          </span>
        ) : null}
        {st.phase === 'error' ? <span>{st.error}</span> : null}
      </div>

      <div className="upd-bar-actions">
        {st.phase === 'running' ? (
          <>
            <button
              type="button"
              className="upd-bar-btn"
              disabled={busy}
              onClick={() => void runAction(pauseUpdate)}
            >
              暂停
            </button>
            <button
              type="button"
              className="upd-bar-btn"
              disabled={busy}
              onClick={() => void runAction(retryWithNextLine)}
            >
              换线路
            </button>
          </>
        ) : null}

        {st.phase === 'paused' ? (
          <>
            <button
              type="button"
              className="upd-bar-btn is-primary"
              disabled={busy}
              onClick={() => void runAction(resumeUpdate)}
            >
              继续更新
            </button>
          </>
        ) : null}

        {st.phase === 'done' ? (
          <>
            {st.needPermission ? (
              <button
                type="button"
                className="upd-bar-btn"
                disabled={busy}
                onClick={() => void runAction(openInstallPermission)}
              >
                允许安装
              </button>
            ) : null}
            <button type="button" className="upd-bar-btn" onClick={() => dismissDownload()}>
              稍后
            </button>
            <button type="button" className="upd-bar-btn is-primary" disabled={busy} onClick={() => void onInstall()}>
              安装
            </button>
          </>
        ) : null}

        {st.phase === 'error' ? (
          <>
            <button type="button" className="upd-bar-btn" onClick={() => dismissDownload()}>
              关掉
            </button>
            <button
              type="button"
              className="upd-bar-btn is-primary"
              disabled={busy}
              onClick={() => void runAction(retryWithNextLine)}
            >
              换线重试
            </button>
          </>
        ) : null}
      </div>
    </div>
  )
}
