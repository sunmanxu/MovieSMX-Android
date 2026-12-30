import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useNavigate } from 'react-router-dom'
import { useStore } from '@/store'
import { IP_RULES } from '@shared/ipdb'
import { Icon } from './Icon'
import { LookPanel } from './LookPanel'
import { UpdateDialog } from './UpdateDialog'

let localPoolCache: { at: number; names: string[] } | null = null

/** 首页/分类页的本地缓存里已经有一大批片名，先拿来秒出联想 */
function readLocalSuggestPool(): string[] {
  if (localPoolCache && Date.now() - localPoolCache.at < 15_000) return localPoolCache.names
  const names = new Set<string>()
  const addList = (list: unknown): void => {
    if (!Array.isArray(list)) return
    for (const v of list) {
      const name = String((v as { name?: unknown })?.name ?? '').trim()
      if (name) names.add(name)
    }
  }
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (!k || !k.startsWith('moviesmx.feed.')) continue
      const db = JSON.parse(localStorage.getItem(k) || 'null') as { items?: unknown } | null
      addList(db?.items)
    }
    for (const key of ['moviesmx.homeShowcase.v1', 'moviesmx.homeShowcase.feeds.v1']) {
      const showcase = JSON.parse(localStorage.getItem(key) || 'null') as {
        feeds?: Record<string, unknown>
      } | null
      for (const list of Object.values(showcase?.feeds ?? {})) addList(list)
    }
  } catch {
    /* 本地缓存读坏就只靠接口联想 */
  }
  localPoolCache = { at: Date.now(), names: [...names] }
  return localPoolCache.names
}

function rankSuggest(pool: string[], q: string, limit = 10): string[] {
  const low = q.toLowerCase()
  const seen = new Set<string>()
  const out: string[] = []
  for (const name of pool) {
    if (!name || seen.has(name)) continue
    if (!name.toLowerCase().includes(low)) continue
    seen.add(name)
    out.push(name)
  }
  return out
    .sort((a, b) => {
      const ap = a.toLowerCase().startsWith(low) ? 0 : 1
      const bp = b.toLowerCase().startsWith(low) ? 0 : 1
      return ap - bp || a.length - b.length || a.localeCompare(b, 'zh-CN', { numeric: true })
    })
    .slice(0, limit)
}

/** 内置漫威/DC 片单也参与联想，像「复仇者联盟」这种系列能整组带出来 */
function ipSuggestTitles(q: string): string[] {
  const low = q.toLowerCase()
  const set = new Set<string>()
  for (const r of IP_RULES) {
    const base = String(r.series ?? '').trim()
    if (!base) continue
    const names = [base]
    if (r.kind === 'movie' && r.no && r.no > 1) names.push(`${base}${r.no}`)
    for (const name of names) {
      if (name.toLowerCase().includes(low)) set.add(name)
    }
  }
  return [...set].sort((a, b) => {
    const ap = a.toLowerCase().startsWith(low) ? 0 : 1
    const bp = b.toLowerCase().startsWith(low) ? 0 : 1
    return ap - bp || a.length - b.length || a.localeCompare(b, 'zh-CN', { numeric: true })
  })
}

function SuggestHit({ name, q }: { name: string; q: string }): JSX.Element {
  const idx = q ? name.toLowerCase().indexOf(q.toLowerCase()) : -1
  if (idx < 0) return <>{name}</>
  return (
    <>
      {name.slice(0, idx)}
      <mark className="search-sug-hit">{name.slice(idx, idx + q.length)}</mark>
      {name.slice(idx + q.length)}
    </>
  )
}

export function TopBar({ onMenu }: { onMenu: () => void }): JSX.Element {
  const navigate = useNavigate()
  const location = useLocation()
  const info = useStore((s) => s.info)
  const libraryMode = useStore((s) => s.settings.libraryMode === true)
  const [wd, setWd] = useState('')
  const [updOpen, setUpdOpen] = useState(false)
  const [lookOpen, setLookOpen] = useState(false)
  const [updToast, setUpdToast] = useState(false)
  /** idle 还没查 / checking 查着 / new 有新版本 / latest 已经最新 / fail 查不到 */
  const [upd, setUpd] = useState<'idle' | 'checking' | 'new' | 'latest' | 'fail'>('idle')
  const [latest, setLatest] = useState('')
  const [focused, setFocused] = useState(false)
  const [sugs, setSugs] = useState<string[]>([])
  const [sugOpen, setSugOpen] = useState(false)
  const [sugLoading, setSugLoading] = useState(false)
  const [sugActive, setSugActive] = useState(-1)
  const inputRef = useRef<HTMLInputElement>(null)
  const searchWrapRef = useRef<HTMLDivElement>(null)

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
    } else if (location.pathname === '/library') {
      setWd(new URLSearchParams(location.search).get('q') ?? '')
    } else {
      // 离开搜索页就清空关键词并收起输入焦点，避免回到首页还残留旧词和蓝色焦点框
      setWd('')
      inputRef.current?.blur()
    }
    setFocused(false)
    setSugOpen(false)
    setSugActive(-1)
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

  // 搜索联想展开时，返回键/侧滑先收起联想，不要直接退出或退回上一页
  useEffect(() => {
    if (!sugOpen) return
    const onBack = (e: Event): void => {
      e.preventDefault()
      setSugOpen(false)
      setSugActive(-1)
      setFocused(false)
      inputRef.current?.blur()
    }
    window.addEventListener('mx:back', onBack)
    return () => window.removeEventListener('mx:back', onBack)
  }, [sugOpen])

  // 输入联想：先用本地片单秒出，再等 260ms 去各站点补全
  useEffect(() => {
    const q = wd.trim()
    if (!focused || !q || libraryMode) {
      setSugs([])
      setSugOpen(false)
      setSugLoading(false)
      setSugActive(-1)
      return
    }
    let alive = true
    const ipHits = ipSuggestTitles(q)
    const localExtra = rankSuggest(readLocalSuggestPool(), q)
    const local = [...new Set([...ipHits, ...localExtra])].slice(0, 10)
    setSugs(local)
    setSugOpen(true)
    setSugActive(-1)
    setSugLoading(local.length === 0)
    const timer = window.setTimeout(() => {
      window.api
        .suggest(q)
        .then((live) => {
          if (!alive) return
          const low = q.toLowerCase()
          const seen = new Set<string>()
          const merged: string[] = []
          // 内置系列排前，其次是接口按来源热度排好的结果，本地缓存里的其余匹配补在后面
          for (const name of [...ipHits, ...live, ...localExtra]) {
            if (!name || seen.has(name) || !name.toLowerCase().includes(low)) continue
            seen.add(name)
            merged.push(name)
            if (merged.length >= 10) break
          }
          setSugs(merged)
          setSugLoading(false)
          if (!merged.length) setSugOpen(false)
        })
        .catch(() => {
          if (alive) setSugLoading(false)
        })
    }, 260)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [wd, focused, libraryMode])

  // 点搜索区域外收起联想并收起软键盘
  useEffect(() => {
    if (!sugOpen) return
    const onDown = (e: PointerEvent): void => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(e.target as Node)) {
        setFocused(false)
        setSugOpen(false)
        setSugActive(-1)
        inputRef.current?.blur()
      }
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [sugOpen])

  // 外接键盘方向键选中项滚动到可见
  useEffect(() => {
    if (sugActive < 0) return
    const el = searchWrapRef.current?.querySelector<HTMLElement>(`.search-sug-item[data-idx="${sugActive}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [sugActive])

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

  function goSearch(q: string): void {
    const kw = q.trim()
    if (!kw) return
    setFocused(false)
    setSugOpen(false)
    setSugActive(-1)
    inputRef.current?.blur()
    if (libraryMode) {
      navigate(`/library?q=${encodeURIComponent(kw)}`)
      return
    }
    navigate(`/search?wd=${encodeURIComponent(kw)}`)
  }

  function submit(): void {
    goSearch(wd)
  }

  function pickSuggestion(name: string): void {
    setWd(name)
    goSearch(name)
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

      <div className="search-wrap" ref={searchWrapRef}>
        <div className="search-box">
          <span className="search-icon">
            <Icon name="search" size={15} />
          </span>
          <input
            ref={inputRef}
            value={wd}
            placeholder={libraryMode ? '搜本地视频 / NAS 片库' : '搜片名'}
            onChange={(e) => setWd(e.target.value)}
            onFocus={() => setFocused(true)}
            onKeyDown={(e) => {
              if (sugOpen && sugs.length && e.key === 'ArrowDown') {
                e.preventDefault()
                setSugActive((i) => (i < sugs.length - 1 ? i + 1 : i))
                return
              }
              if (sugOpen && sugs.length && e.key === 'ArrowUp') {
                e.preventDefault()
                setSugActive((i) => (i > 0 ? i - 1 : -1))
                return
              }
              if (e.key === 'Enter') {
                if (sugOpen && sugActive >= 0 && sugs[sugActive]) {
                  e.preventDefault()
                  pickSuggestion(sugs[sugActive])
                } else {
                  submit()
                }
              }
              if (e.key === 'Escape') {
                setWd('')
                setFocused(false)
                setSugOpen(false)
                setSugActive(-1)
                e.currentTarget.blur()
              }
            }}
          />
          <span className="search-kbd">/</span>
          <button type="button" className="search-submit" title="搜索" aria-label="搜索" onClick={submit}>
            搜索
          </button>
          {sugOpen && focused && (sugs.length > 0 || sugLoading) ? (
            <div className="search-suggest" role="listbox" aria-label="搜索联想">
              {sugs.map((name, i) => (
                <button
                  key={name}
                  type="button"
                  role="option"
                  aria-selected={i === sugActive}
                  data-idx={i}
                  className={`search-sug-item${i === sugActive ? ' is-active' : ''}`}
                  title={name}
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => pickSuggestion(name)}
                >
                  <span className="search-sug-ic" aria-hidden="true">
                    <Icon name="search" size={12} />
                  </span>
                  <span className="search-sug-text">
                    <SuggestHit name={name} q={wd.trim()} />
                  </span>
                </button>
              ))}
              {sugLoading && !sugs.length ? <div className="search-sug-state">正在联想…</div> : null}
            </div>
          ) : null}
        </div>
      </div>

      <button
        type="button"
        className={`look-btn${lookOpen ? ' is-open' : ''}`}
        title="个性化：背景色、主题色与底图"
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
          <div className="look-sheet-scrim" onClick={() => setLookOpen(false)}>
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
