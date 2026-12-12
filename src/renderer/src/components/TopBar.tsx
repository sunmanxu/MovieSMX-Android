import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useStore } from '@/store'
import { Icon } from './Icon'
import { UpdateDialog } from './UpdateDialog'

export function TopBar({ onMenu }: { onMenu: () => void }): JSX.Element {
  const navigate = useNavigate()
  const location = useLocation()
  const info = useStore((s) => s.info)
  const [wd, setWd] = useState('')
  const [updOpen, setUpdOpen] = useState(false)
  /** idle 还没查 / checking 查着 / new 有新版本 / latest 已经最新 / fail 查不到 */
  const [upd, setUpd] = useState<'idle' | 'checking' | 'new' | 'latest' | 'fail'>('idle')
  const [latest, setLatest] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  /** 平板端：状态直接挂在按钮上，点「有更新版本」去 GitHub Release */
  const isAndroid = info?.platform === 'android'

  const check = useCallback(() => {
    setUpd('checking')
    void window.api.update
      .check()
      .then((r) => {
        if (r.hasUpdate) {
          setLatest(r.latest ?? '')
          setUpd('new')
        } else {
          setUpd(r.ok ? 'latest' : 'fail')
        }
      })
      .catch(() => setUpd('fail'))
  }, [])

  // 每次开软件都先查一遍，界面不用点
  useEffect(() => {
    const timer = setTimeout(check, 900)
    return () => clearTimeout(timer)
  }, [check])

  useEffect(() => {
    if (location.pathname === '/search') {
      setWd(new URLSearchParams(location.search).get('wd') ?? '')
    }
  }, [location])

  // / 直接进搜索框
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const el = e.target as HTMLElement | null
      const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)
      if (typing || e.key !== '/') return
      e.preventDefault()
      inputRef.current?.focus()
      inputRef.current?.select()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  function submit(): void {
    const q = wd.trim()
    if (!q) return
    navigate(`/search?wd=${encodeURIComponent(q)}`)
  }

  const updLabel = isAndroid
    ? upd === 'checking'
      ? '检查中…'
      : upd === 'new'
        ? '有更新版本'
        : upd === 'latest'
          ? '已最新版本'
          : '检查更新'
    : upd === 'checking'
      ? '检查中…'
      : upd === 'new'
        ? '有新版本'
        : '检查更新'

  /** 平板：有更新就去 Release 页，其它点一下重新检查；桌面：仍走原来的更新弹窗 */
  function onUpdClick(): void {
    if (!isAndroid) {
      setUpdOpen(true)
      return
    }
    if (upd === 'new') {
      const url = `https://github.com/sunmanxu/MovieSMX-Android/releases/latest`
      const opener = window.api as unknown as { openExternal?: (u: string) => Promise<void> }
      if (opener.openExternal) void opener.openExternal(url)
      else window.open(url, '_blank')
      return
    }
    if (upd !== 'checking') check()
  }

  return (
    <header className="topbar">
      <button type="button" className="menu-btn" onClick={onMenu} aria-label="打开菜单" title="打开菜单">
        <Icon name="list" size={19} />
      </button>

      <div className="search-box">
        <span className="search-icon">
          <Icon name="search" size={15} />
        </span>
        <input
          ref={inputRef}
          value={wd}
          placeholder="搜片名"
          onChange={(e) => setWd(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit()
            if (e.key === 'Escape') {
              setWd('')
              e.currentTarget.blur()
            }
          }}
        />
        <span className="search-kbd">/</span>
      </div>

      <div className="topbar-spacer" />

      <button
        type="button"
        className={`upd-btn${upd === 'new' ? ' is-new' : ''}${upd === 'latest' ? ' is-latest' : ''}`}
        title={
          upd === 'new'
            ? `发现新版本${latest ? ` v${latest}` : ''}，点开去 GitHub 下载`
            : upd === 'latest'
              ? `已经是最新版本${info?.version ? ` v${info.version}` : ''}`
              : '检查更新（从 GitHub 查最新版本）'
        }
        onClick={onUpdClick}
      >
        <Icon name="download" size={13} />
        <span>{updLabel}</span>
      </button>

      <span className="ver-tag">v{info?.version ?? '0.1.0'}</span>
      {!isAndroid && upd === 'latest' ? (
        <span className="ver-ok" title="已经是最新版本">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="m5 12.5 4.5 4.5L19 7" />
          </svg>
          已是最新
        </span>
      ) : null}
      {!isAndroid && upd === 'new' && latest ? <span className="ver-new">→ v{latest}</span> : null}

      {updOpen ? (
        <UpdateDialog
          onClose={() => {
            setUpdOpen(false)
          }}
        />
      ) : null}
    </header>
  )
}
