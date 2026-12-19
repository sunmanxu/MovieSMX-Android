import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useNavigate } from 'react-router-dom'
import { useStore } from '@/store'
import { Icon } from './Icon'
import { LookPanel } from './LookPanel'
import { UpdateDialog } from './UpdateDialog'

export function TopBar({ onMenu }: { onMenu: () => void }): JSX.Element {
  const navigate = useNavigate()
  const location = useLocation()
  const info = useStore((s) => s.info)
  const [wd, setWd] = useState('')
  const [updOpen, setUpdOpen] = useState(false)
  const [updToast, setUpdToast] = useState(false)
  const [lookOpen, setLookOpen] = useState(false)
  /** idle 还没查 / checking 查着 / new 有新版本 / latest 已经最新 / fail 查不到 */
  const [upd, setUpd] = useState<'idle' | 'checking' | 'new' | 'latest' | 'fail'>('idle')
  const [latest, setLatest] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const check = useCallback(() => {
    setUpd('checking')
    void window.api.update
      .check()
      .then((r) => {
        if (r.hasUpdate) {
          setLatest(r.latest ?? '')
          setUpd('new')
          setUpdToast(true)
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
    setLookOpen(false)
    if (location.pathname === '/search') {
      setWd(new URLSearchParams(location.search).get('wd') ?? '')
    } else {
      // 离开搜索页就清空关键词并收起输入焦点，避免回到首页还残留旧词和蓝色焦点框
      setWd('')
      inputRef.current?.blur()
    }
  }, [location.pathname, location.search])

  // 个性化面板：Esc 或安卓返回键先关面板
  useEffect(() => {
    const open = (): void => setLookOpen(true)
    window.addEventListener('moviesmx:open-look', open)
    return () => window.removeEventListener('moviesmx:open-look', open)
  }, [])

  useEffect(() => {
    if (!lookOpen) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setLookOpen(false)
    }
    const onBack = (e: Event): void => {
      e.preventDefault()
      setLookOpen(false)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mx:back', onBack)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mx:back', onBack)
    }
  }, [lookOpen])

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
    inputRef.current?.blur()
    navigate(`/search?wd=${encodeURIComponent(q)}`)
  }

  /**
   * 顶栏右上就一行字：
   * 最新 → 绿色 vX.Y.Z（只报版本号，不啰嗦「已为最新」）
   * 有更新 → 橙色「有更新版本」
   * 查不到 → 灰色「检查更新」
   */
  const chipText =
    upd === 'new'
      ? '有更新版本'
      : upd === 'checking'
        ? '检查中'
        : upd === 'fail'
          ? '检查更新'
          : `v${info?.version ?? '1.0.0'}`

  /**
   * 安卓：按钮只负责打开更新弹窗（App 内下载 + 装包，不跳站外）；
   * 桌面：仍走原来的更新弹窗。
   */
  function onUpdClick(): void {
    if (upd === 'checking') return
    setUpdToast(false)
    setUpdOpen(true)
  }

  return (
    <>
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

      <button
        type="button"
        className={`look-btn${lookOpen ? ' is-open' : ''}`}
        title="个性化：背景色、底图、亮度与对比度"
        aria-label="个性化"
        aria-haspopup="dialog"
        aria-expanded={lookOpen}
        onClick={() => setLookOpen(true)}
      >
        <Icon name="shirt" size={17} />
      </button>

      <button
        type="button"
        className={`upd-chip${upd === 'new' ? ' is-new' : ''}${upd === 'latest' ? ' is-latest' : ''}${
          upd === 'fail' ? ' is-fail' : ''
        }`}
        title={
          upd === 'new'
            ? `发现新版本${latest ? ` v${latest}` : ''}，点开在 App 内下载安装`
            : upd === 'latest'
              ? `已经是最新版本${info?.version ? ` v${info.version}` : ''}`
              : '检查更新（从 GitHub 查最新版本）'
        }
        onClick={onUpdClick}
      >
        <span className="upd-text">{chipText}</span>
      </button>

      {updOpen ? (
        <UpdateDialog
          onClose={() => {
            setUpdOpen(false)
          }}
        />
      ) : null}
    </header>
    {updToast && upd === 'new' && !updOpen
      ? createPortal(
          <div
            className="upd-toast"
            role="status"
            onClick={() => {
              setUpdToast(false)
              setUpdOpen(true)
            }}
          >
            <span className="upd-toast-icon">
              <Icon name="download" size={16} />
            </span>
            <div className="upd-toast-text">
              <strong>发现新版本{latest ? ` v${latest}` : ''}</strong>
              <span>点击查看更新内容</span>
            </div>
            <button
              type="button"
              className="upd-toast-x"
              aria-label="关闭更新提醒"
              onClick={(e) => {
                e.stopPropagation()
                setUpdToast(false)
              }}
            >
              <Icon name="close" size={13} />
            </button>
          </div>,
          document.body
        )
      : null}
    {lookOpen
      ? createPortal(
          <div
            className="look-sheet-scrim"
            onClick={() => setLookOpen(false)}
          >
            <aside
              className="look-sheet"
              role="dialog"
              aria-modal="true"
              aria-label="个性化"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="look-sheet-head">
                <div className="look-sheet-title">
                  <Icon name="shirt" size={16} />
                  <span>个性化</span>
                </div>
                <button
                  type="button"
                  className="look-sheet-close"
                  aria-label="关闭个性化"
                  title="关闭"
                  onClick={() => setLookOpen(false)}
                >
                  <Icon name="close" size={16} />
                </button>
              </div>
              <div className="look-sheet-body">
                <LookPanel />
              </div>
            </aside>
          </div>,
          document.body
        )
      : null}
    </>
  )
}
