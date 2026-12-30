import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { UpdateInfo } from '@shared/types'
import {
  deltaInfo,
  dismissDownload,
  dlState,
  installDownloaded,
  isNative,
  openInstallPermission,
  pauseUpdate,
  resumeUpdate,
  retryWithNextLine,
  startUpdateDownload,
  subscribeDl
} from '@native/appUpdate'
import { RELEASES_URL } from '@native/update'
import { Icon } from './Icon'
import { fmtMb, fmtSpeed } from './UpdateBar'

type LocalPhase = 'checking' | 'latest' | 'available' | 'error'
type Phase = LocalPhase | 'running' | 'paused' | 'done'

/** 把 Release 正文里的简单 Markdown（标题 / 列表 / 加粗）渲染成正常排版，避免直接露出 # 和 ** */
function Notes({ text }: { text: string }): JSX.Element {
  const renderInline = (line: string): ReactNode[] =>
    line.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
      part.startsWith('**') && part.endsWith('**') && part.length > 4 ? (
        <strong key={i}>{part.slice(2, -2)}</strong>
      ) : (
        <span key={i}>{part}</span>
      )
    )
  const blocks: JSX.Element[] = []
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  let list: string[] = []
  const flushList = (key: string): void => {
    if (!list.length) return
    blocks.push(
      <ul key={key}>
        {list.map((item, i) => (
          <li key={i}>{renderInline(item)}</li>
        ))}
      </ul>
    )
    list = []
  }
  lines.forEach((raw, i) => {
    const line = raw.trim()
    if (!line) {
      flushList(`ul-${i}`)
      return
    }
    const heading = line.match(/^#{1,4}\s+(.+)$/)
    if (heading) {
      flushList(`ul-${i}`)
      blocks.push(<h4 key={`h-${i}`}>{renderInline(heading[1])}</h4>)
      return
    }
    const bullet = line.match(/^[-*]\s+(.+)$/)
    if (bullet) {
      list.push(bullet[1])
      return
    }
    flushList(`ul-${i}`)
    blocks.push(<p key={`p-${i}`}>{renderInline(line)}</p>)
  })
  flushList('ul-end')
  return <div className="upd-notes">{blocks}</div>
}

/**
 * 更新弹窗。安卓上不跳站外：点「立即更新」直接在 App 里下、下完拉起系统安装器。
 * 关掉弹窗下载不停（暂停也会保留进度），底部进度条和再次打开弹窗都会接着上次状态。
 */
export function UpdateDialog({ onClose }: { onClose: () => void }): JSX.Element {
  const [localPhase, setLocalPhase] = useState<LocalPhase>('checking')
  const [info, setInfo] = useState<UpdateInfo | null>(null)
  const [msg, setMsg] = useState('')
  const [acting, setActing] = useState(false)
  const actingRef = useRef(false)
  const dl = useSyncExternalStore(subscribeDl, dlState, dlState)
  const dlRef = useRef(dl)
  dlRef.current = dl
  const wasRunning = useRef(false)

  /** 连点保护：一次只允许一个下载/暂停/换线动作在跑，处理完才放开按钮 */
  async function runAction(fn: () => Promise<void>): Promise<void> {
    if (actingRef.current) return
    actingRef.current = true
    setActing(true)
    try {
      await fn()
    } finally {
      actingRef.current = false
      setActing(false)
    }
  }

  const globalActive = dl.phase === 'running' || dl.phase === 'paused' || dl.phase === 'done'
  const phase: Phase =
    dl.phase === 'running' || dl.phase === 'paused' || dl.phase === 'done' ? dl.phase : localPhase

  async function check(): Promise<void> {
    if (!globalActive) setLocalPhase('checking')
    setMsg('')
    try {
      const res = (await window.api.update.check()) as UpdateInfo
      setInfo(res)
      if (dlRef.current.phase === 'running' || dlRef.current.phase === 'paused' || dlRef.current.phase === 'done') return
      if (!res.ok) {
        setMsg(res.error ?? '检查失败')
        setLocalPhase('error')
      } else if (res.hasUpdate) setLocalPhase('available')
      else setLocalPhase('latest')
    } catch (err) {
      if (dlRef.current.phase === 'running' || dlRef.current.phase === 'paused' || dlRef.current.phase === 'done') return
      setMsg((err as Error)?.message ?? '检查失败')
      setLocalPhase('error')
    }
  }

  useEffect(() => {
    void check()
    /* 关闭弹窗不影响下载；组件卸载也不改全局下载状态 */
  }, [])

  useEffect(() => {
    const onBack = (e: Event): void => {
      e.preventDefault()
      onClose()
    }
    window.addEventListener('mx:back', onBack)
    return () => window.removeEventListener('mx:back', onBack)
  }, [onClose])

  useEffect(() => {
    if (dl.phase === 'running') wasRunning.current = true
    if (dl.phase === 'done' && wasRunning.current) {
      wasRunning.current = false
      onClose()
    }
    if (dl.phase === 'error' && dl.error) setMsg(dl.error)
  }, [dl.phase, dl.error, onClose])

  async function download(): Promise<void> {
    if (!info || actingRef.current) return
    if (!info.assetUrl) {
      setMsg('这个版本没挂 APK，只能去 Release 页面拿')
      setLocalPhase('error')
      return
    }
    setMsg('')
    await runAction(async () => {
      await startUpdateDownload(info)
    })
  }

  async function install(): Promise<void> {
    await runAction(async () => {
      const err = await installDownloaded()
      if (err) {
        setMsg(err)
        if (dl.needPermission) setLocalPhase('error')
        return
      }
      setMsg('系统安装界面已经弹出，点安装覆盖即可；装完打开 MovieSMX 就是新版本。')
    })
  }

  async function pause(): Promise<void> {
    await runAction(async () => {
      await pauseUpdate()
    })
  }

  async function resume(): Promise<void> {
    setMsg('')
    await runAction(async () => {
      await resumeUpdate()
    })
  }

  async function retry(): Promise<void> {
    if (actingRef.current) return
    setMsg('')
    await runAction(async () => {
      await retryWithNextLine()
    })
  }

  const latestVer = (dl.version || info?.latest || '').replace(/^v/i, '')
  const currentVer = info?.current ?? ''
  const mb = info?.size ? (info.size / 1024 / 1024).toFixed(1) : ''
  const delta = deltaInfo(info)
  const deltaMb = delta ? (delta.patchSize / 1024 / 1024).toFixed(1) : ''
  const speed = fmtSpeed(dl.speed)
  const downloaded = fmtMb(dl.received)
  const totalMb = fmtMb(dl.total || info?.size || 0)
  const pct = dl.phase === 'done' ? 100 : dl.percent
  const showVersionBody = Boolean(info || dl.version)

  return createPortal(
    <div className="upd-mask" onClick={onClose}>
      <div className="upd-panel" onClick={(e) => e.stopPropagation()}>
        <header className="upd-head">
          <h3>软件更新</h3>
          <button type="button" className="upd-x" aria-label="关闭" onClick={onClose}>
            <Icon name="close" size={14} />
          </button>
        </header>

        {phase === 'checking' ? (
          <div className="upd-body upd-center">
            <span className="spin" />
            <p className="muted">正在查最新版本…</p>
          </div>
        ) : null}

        {phase === 'latest' ? (
          <div className="upd-body upd-center">
            <Icon name="check" size={26} />
            <p>已经是最新版本 v{info?.current ?? ''}。</p>
          </div>
        ) : null}

        {(phase === 'available' || phase === 'running' || phase === 'paused' || phase === 'done') && showVersionBody ? (
          <div className="upd-body">
            <div className="upd-ver">
              <span>
                {currentVer ? `v${currentVer} → ` : ''}
                <b>v{latestVer}</b>
              </span>
              <span className="muted">
                {delta
                  ? `增量更新 ${deltaMb} MB（完整包 ${mb} MB）`
                  : mb
                    ? `安装包 ${mb} MB`
                    : dl.mode === 'patch'
                      ? '增量更新'
                      : ''}
              </span>
            </div>
            {info?.notes ? <Notes text={info.notes} /> : null}

            {phase === 'running' || phase === 'paused' ? (
              <div className="upd-live">
                <div className={`upd-progress${phase === 'paused' ? ' is-paused' : ''}`}>
                  <span style={{ width: `${Math.max(2, pct)}%` }} />
                </div>
                <div className="upd-live-row">
                  <span>
                    {phase === 'paused' ? `已暂停 ${pct}%` : pct > 0 ? `${pct}%` : '连接中…'}
                  </span>
                  <span className="muted">
                    {downloaded}
                    {totalMb ? ` / ${totalMb}` : ''}
                    {phase === 'running' && speed ? ` · ${speed}` : ''}
                  </span>
                </div>
                <div className="upd-live-row">
                  <span className="muted">线路：{dl.lineName || '—'}</span>
                  <span className="muted">
                    {dl.mode === 'patch' ? '增量更新' : '完整包'}
                    {phase === 'paused' ? ' · 进度已保留' : isNative() ? ' · 慢了自己换' : ''}
                  </span>
                </div>
                {dl.fallbackNote ? <p className="upd-msg muted">{dl.fallbackNote}</p> : null}
              </div>
            ) : null}

            {phase === 'done' ? (
              <div className="upd-live">
                <div className="upd-progress">
                  <span style={{ width: '100%' }} />
                </div>
                <div className="upd-live-row">
                  <span>下载完成 {totalMb}</span>
                  <span className="muted">{dl.lineName}</span>
                </div>
                {dl.mode === 'patch' ? (
                  <div className="upd-live-row">
                    <span className="muted">已通过增量更新合成完整安装包</span>
                  </div>
                ) : null}
              </div>
            ) : null}

            {msg ? <p className="upd-msg muted">{msg}</p> : null}
          </div>
        ) : null}

        {phase === 'error' ? (
          <div className="upd-body">
            <div className="upd-center upd-center-tight">
              <Icon name="folder" size={22} />
              <p className="muted">{msg || '下载失败'}</p>
            </div>
            <p className="muted upd-tip">
              下载走 App 内的多条线路（优先国内镜像，GitHub 直连兜底），哪条慢会自动换下一条；
              也可以手动「换线路」。实在不行再点下面的「站外下载」。
            </p>
            {dl.needPermission ? (
              <div className="upd-perm">
                <span>系统还没允许 MovieSMX 安装应用。</span>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => void openInstallPermission()}
                >
                  去允许
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        <footer className="upd-foot">
          {phase === 'available' ? (
            <>
              <button type="button" className="btn" onClick={onClose}>
                以后再说
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={acting}
                onClick={() => void download()}
              >
                {acting ? '正在开始…' : delta ? '立即更新（增量）' : '立即更新'}
              </button>
            </>
          ) : null}

          {phase === 'running' ? (
            <>
              <button type="button" className="btn" disabled={acting} onClick={() => void pause()}>
                暂停
              </button>
              <button type="button" className="btn" disabled={acting} onClick={() => void retry()}>
                换线路
              </button>
              <button type="button" className="btn btn-primary" onClick={onClose}>
                后台下载
              </button>
            </>
          ) : null}

          {phase === 'paused' ? (
            <>
              <button type="button" className="btn" onClick={onClose}>
                关闭
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={acting}
                onClick={() => void resume()}
              >
                继续更新
              </button>
            </>
          ) : null}

          {phase === 'done' ? (
            <>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  dismissDownload()
                  onClose()
                }}
              >
                稍后
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={acting}
                onClick={() => void install()}
              >
                {dl.needPermission ? '去允许安装' : msg ? '再次安装' : '立即安装'}
              </button>
            </>
          ) : null}

          {phase === 'error' ? (
            <>
              <button
                type="button"
                className="btn"
                onClick={() => void window.api.openExternal(RELEASES_URL)}
              >
                站外下载
              </button>
              <button type="button" className="btn" disabled={acting} onClick={() => void check()}>
                重新检查
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={acting}
                onClick={() => void retry()}
              >
                {acting ? '正在切换…' : '换线重试'}
              </button>
            </>
          ) : null}

          {phase === 'latest' || phase === 'checking' ? (
            <button type="button" className="btn" onClick={onClose}>
              关闭
            </button>
          ) : null}
        </footer>
      </div>
    </div>,
    document.body
  )
}
