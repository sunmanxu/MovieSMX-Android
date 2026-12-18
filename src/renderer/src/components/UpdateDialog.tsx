import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { UpdateInfo } from '@shared/types'
import {
  cancelUpdate,
  deltaInfo,
  dismissDownload,
  dlState,
  installDownloaded,
  isNative,
  openInstallPermission,
  retryWithNextLine,
  startUpdateDownload,
  subscribeDl
} from '@native/appUpdate'
import { RELEASES_URL } from '@native/update'
import { Icon } from './Icon'
import { fmtMb, fmtSpeed } from './UpdateBar'

type Phase = 'checking' | 'latest' | 'available' | 'running' | 'done' | 'error'

/**
 * 更新弹窗。安卓上不跳站外：点「立即更新」直接在 App 里下、下完拉起系统安装器。
 * 关掉弹窗下载不停，底部那条进度条会接着走（见 UpdateBar）。
 */
export function UpdateDialog({ onClose }: { onClose: () => void }): JSX.Element {
  const [phase, setPhase] = useState<Phase>('checking')
  const [info, setInfo] = useState<UpdateInfo | null>(null)
  const [msg, setMsg] = useState('')
  const dl = useSyncExternalStore(subscribeDl, dlState, dlState)
  /** 本次弹窗里点过下载（或打开时正在下载）才把全局状态并进来 */
  const started = useRef(dl.phase === 'running' || dl.phase === 'done')

  async function check(): Promise<void> {
    if (started.current) return
    setPhase('checking')
    setMsg('')
    const res = (await window.api.update.check()) as UpdateInfo
    setInfo(res)
    if (!res.ok) {
      setMsg(res.error ?? '检查失败')
      setPhase('error')
    } else if (res.hasUpdate) setPhase('available')
    else setPhase('latest')
  }

  useEffect(() => {
    void check()
    return () => {
      /* 关闭弹窗不影响下载 */
    }
  }, [])

  // 打开时如果已经在后台下载，直接接着显示进度
  const first = useRef(true)
  useEffect(() => {
    if (!first.current) return
    first.current = false
    if (dl.phase === 'running') setPhase('running')
    else if (dl.phase === 'done') setPhase('done')
  }, [dl.phase])

  // 下载状态跟着全局走：关掉再打开也能接上
  useEffect(() => {
    if (!started.current) return
    if (dl.phase === 'running') setPhase('running')
    else if (dl.phase === 'done') {
      /*
       * 下完就退场：交给屏幕中间那个「已下载 / 立即安装」确认层，
       * 别让两个弹窗叠在一起（这一版之前就是弹窗套弹窗、再加底部一条，看着乱）。
       */
      onClose()
    } else if (dl.phase === 'error') {
      setPhase('error')
      setMsg(dl.error)
    }
  }, [dl.phase, dl.error, onClose])

  async function download(): Promise<void> {
    if (!info) return
    if (!info.assetUrl) {
      setMsg('这个版本没挂 APK，只能去 Release 页面拿')
      setPhase('error')
      return
    }
    setMsg('')
    started.current = true
    setPhase('running')
    await startUpdateDownload(info)
  }

  async function install(): Promise<void> {
    const err = await installDownloaded()
    if (err) {
      setMsg(err)
      if (dl.needPermission) setPhase('error')
      return
    }
    setMsg('系统安装界面已经弹出，点安装覆盖即可；装完打开 MovieSMX 就是新版本。')
  }

  const mb = info?.size ? (info.size / 1024 / 1024).toFixed(1) : ''
  const delta = deltaInfo(info)
  const deltaMb = delta ? (delta.patchSize / 1024 / 1024).toFixed(1) : ''
  const speed = fmtSpeed(dl.speed)
  const downloaded = fmtMb(dl.received)
  const totalMb = fmtMb(dl.total || info?.size || 0)
  const pct = dl.phase === 'done' ? 100 : dl.percent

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

        {(phase === 'available' || phase === 'running' || phase === 'done') && info ? (
          <div className="upd-body">
            <div className="upd-ver">
              <span>
                v{info.current} → <b>v{(info.latest ?? '').replace(/^v/i, '')}</b>
              </span>
              <span className="muted">
                {delta
                  ? `增量更新 ${deltaMb} MB（完整包 ${mb} MB）`
                  : mb
                    ? `安装包 ${mb} MB`
                    : ''}
              </span>
            </div>
            {info.notes ? <pre className="upd-notes">{info.notes}</pre> : null}

            {phase === 'running' ? (
              <div className="upd-live">
                <div className="upd-progress">
                  <span style={{ width: `${Math.max(2, pct)}%` }} />
                </div>
                <div className="upd-live-row">
                  <span>{pct > 0 ? `${pct}%` : '连接中…'}</span>
                  <span className="muted">
                    {downloaded}
                    {totalMb ? ` / ${totalMb}` : ''}
                    {speed ? ` · ${speed}` : ''}
                  </span>
                </div>
                <div className="upd-live-row">
                  <span className="muted">线路：{dl.lineName || '—'}</span>
                  <span className="muted">
                    {dl.mode === 'patch' ? '增量更新' : '完整包'}
                    {isNative() ? ' · 慢了自己换' : ''}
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
              下载走 App 内的五条线路（GitHub 直连 + 四个镜像），哪条慢就自动换下一条；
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
              <button type="button" className="btn btn-primary" onClick={() => void download()}>
                {delta ? '立即更新（增量）' : '立即更新'}
              </button>
            </>
          ) : null}

          {phase === 'running' ? (
            <>
              <button type="button" className="btn" onClick={() => void cancelUpdate()}>
                取消
              </button>
              <button type="button" className="btn" onClick={() => void retryWithNextLine()}>
                换线路
              </button>
              <button type="button" className="btn btn-primary" onClick={onClose}>
                后台下载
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
              <button type="button" className="btn btn-primary" onClick={() => void install()}>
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
              <button type="button" className="btn" onClick={() => void check()}>
                重新检查
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void retryWithNextLine()}
              >
                换线重试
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
