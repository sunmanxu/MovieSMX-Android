import { useSyncExternalStore } from 'react'
import {
  cancelUpdate,
  dismissDownload,
  dlState,
  installDownloaded,
  openInstallPermission,
  retryWithNextLine,
  subscribeDl
} from '@native/appUpdate'
import { toast } from '@/store'
import { Icon } from './Icon'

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

/**
 * 下载进度条：钉在底部导航上方、跨页面常驻。
 *
 * 更新弹窗关掉它也不走 —— 这是老大明确要的：点了下载去干别的，
 * 回来还能看见进度，不至于「不知道下到哪了」。下完这一条自己变成「安装」按钮。
 */
export function UpdateBar(): JSX.Element | null {
  const st = useSyncExternalStore(subscribeDl, dlState, dlState)

  if (st.phase === 'idle') return null

  const speed = fmtSpeed(st.speed)
  const size = st.total ? fmtMb(st.total) : ''
  const got = fmtMb(st.received)

  async function onInstall(): Promise<void> {
    const err = await installDownloaded()
    if (err) toast(err)
  }

  return (
    <div className={`upd-bar upd-bar-${st.phase}`} role="status">
      <div className="upd-bar-track">
        <span style={{ width: `${st.phase === 'done' ? 100 : Math.max(1, st.percent)}%` }} />
      </div>

      <div className="upd-bar-head">
        <span className="upd-bar-title">
          {st.phase === 'running'
            ? `正在下载 v${st.version || ''}`
            : st.phase === 'done'
              ? `v${st.version || ''} 已下载`
              : '下载失败'}
        </span>
        <span className="upd-bar-pct">
          {st.phase === 'running'
            ? st.received > 0
              ? `${st.percent}%`
              : '连接中…'
            : st.phase === 'done'
              ? size || ''
              : ''}
        </span>
        <button
          type="button"
          className="upd-bar-x"
          aria-label="收起"
          onClick={() => dismissDownload()}
          disabled={st.phase === 'running'}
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
          </>
        ) : null}
        {st.phase === 'done' ? (
          <span>{st.needPermission ? '要装得先允许 MovieSMX 安装应用' : '下好了，点安装'}</span>
        ) : null}
        {st.phase === 'error' ? <span>{st.error}</span> : null}
      </div>

      <div className="upd-bar-actions">
        {st.phase === 'running' ? (
          <>
            <button type="button" className="upd-bar-btn" onClick={() => void cancelUpdate()}>
              取消
            </button>
            <button type="button" className="upd-bar-btn" onClick={() => void retryWithNextLine()}>
              换线路
            </button>
          </>
        ) : null}

        {st.phase === 'done' ? (
          <>
            {st.needPermission ? (
              <button
                type="button"
                className="upd-bar-btn"
                onClick={() => void openInstallPermission()}
              >
                允许安装
              </button>
            ) : null}
            <button type="button" className="upd-bar-btn" onClick={() => dismissDownload()}>
              稍后
            </button>
            <button type="button" className="upd-bar-btn is-primary" onClick={() => void onInstall()}>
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
              onClick={() => void retryWithNextLine()}
            >
              换线重试
            </button>
          </>
        ) : null}
      </div>
    </div>
  )
}
