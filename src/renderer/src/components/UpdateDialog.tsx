import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { UpdateInfo } from '@shared/types'
import { Icon } from './Icon'

type Phase = 'checking' | 'latest' | 'available' | 'downloading' | 'ready' | 'error'

export function UpdateDialog({ onClose }: { onClose: () => void }): JSX.Element {
  const [phase, setPhase] = useState<Phase>('checking')
  const [info, setInfo] = useState<UpdateInfo | null>(null)
  const [percent, setPercent] = useState(0)
  const [msg, setMsg] = useState('')
  const fileRef = useRef<string>('')

  async function check(): Promise<void> {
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
    const off = window.api.update.onProgress((p) => setPercent(p.percent))
    return off
  }, [])

  async function download(): Promise<void> {
    if (!info) return
    setPhase('downloading')
    setPercent(0)
    const res = await window.api.update.download(info)
    if (!res.ok || !res.path) {
      setMsg(res.error ?? '下载失败')
      setPhase('error')
      return
    }
    fileRef.current = res.path
    setPhase('ready')
  }

  async function install(): Promise<void> {
    const res = await window.api.update.install(fileRef.current)
    if (!res.ok) {
      setMsg(res.error ?? '安装包启动失败')
      setPhase('error')
      return
    }
    setMsg('安装程序已打开，点下一步覆盖安装即可；装完手动打开 MovieSMX。')
    setPhase('ready')
  }

  const mb = info?.size ? (info.size / 1024 / 1024).toFixed(1) : '—'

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
            <p className="muted">正在连 GitHub 查最新版本…</p>
          </div>
        ) : null}

        {phase === 'latest' ? (
          <div className="upd-body upd-center">
            <Icon name="check" size={26} />
            <p>已经是最新版本 v{info?.current ?? ''}。</p>
          </div>
        ) : null}

        {(phase === 'available' || phase === 'downloading' || phase === 'ready') && info ? (
          <div className="upd-body">
            <div className="upd-ver">
              <span>
                v{info.current} → <b>v{(info.latest ?? '').replace(/^v/i, '')}</b>
              </span>
              <span className="muted">安装包 {mb} MB</span>
            </div>
            {info.notes ? <pre className="upd-notes">{info.notes}</pre> : null}
            {phase === 'downloading' ? (
              <div className="upd-progress">
                <span style={{ width: `${Math.max(2, percent)}%` }} />
              </div>
            ) : null}
            {msg ? <p className="upd-msg muted">{msg}</p> : null}
          </div>
        ) : null}

        {phase === 'error' ? (
          <div className="upd-body upd-center">
            <Icon name="folder" size={22} />
            <p className="muted">{msg}</p>
            <p className="muted upd-tip">连不上 GitHub 时，先确认代理可用再点「重试」。</p>
          </div>
        ) : null}

        <footer className="upd-foot">
          {phase === 'available' ? (
            <>
              <button type="button" className="btn" onClick={onClose}>
                以后再说
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void download()}>
                下载并更新
              </button>
            </>
          ) : null}
          {phase === 'downloading' ? (
            <button type="button" className="btn" disabled>
              下载中 {percent}%
            </button>
          ) : null}
          {phase === 'ready' ? (
            <>
              <button type="button" className="btn" onClick={onClose}>
                关闭
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void install()}>
                {msg ? '再次打开安装程序' : '立即安装'}
              </button>
            </>
          ) : null}
          {phase === 'error' ? (
            <>
              <button type="button" className="btn" onClick={onClose}>
                关闭
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void check()}>
                重试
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
