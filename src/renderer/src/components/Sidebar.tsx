import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import { toast, updateSettings, useStore } from '@/store'
import { useSwipeDismiss } from '@/lib/swipe'
import { prefetchPage } from '@/lib/pageChunks'
import { Icon } from './Icon'
import logo64 from '@/assets/logo-64.png'
import logo128 from '@/assets/logo-128.png'

type NavIcon = ComponentProps<typeof Icon>['name']

const NAV: { to: string; label: string; icon?: NavIcon; glyph?: string; end?: boolean }[] = [
  { to: '/', label: '首页', icon: 'home', end: true },
  { to: '/continue', label: '继续观看', icon: 'continue' },
  { to: '/bangumi', label: 'Bangumi', glyph: 'B' },
  { to: '/downloads', label: '我的下载', icon: 'download' },
  { to: '/live', label: '电视直播', icon: 'live' },
  { to: '/ai', label: 'AI 找片', icon: 'sparkle' },
  { to: '/local', label: '本地视频', icon: 'folder' },
  { to: '/nas', label: 'NAS 片库', glyph: 'NAS' },
  { to: '/privacy', label: '隐私空间', icon: 'lock' },
  { to: '/douban', label: '豆瓣', icon: 'douban' },
  { to: '/settings', label: '设置', icon: 'settings' }
]

/** 详情页、搜索结果算「首页」那一路，导航别丢了选中态 */
const AS_HOME = [/^\/detail\//, /^\/search/, /^\/play\//, /^\/categories/, /^\/library/]

/** 空壳模式侧栏只保留自有片库相关入口，与 PC 端一致 */
const LIBRARY_TABS = new Set(['/', '/continue', '/local', '/nas', '/privacy', '/settings'])

const REPO = 'https://github.com/sunmanxu/MovieSMX-Android'
const SIDEBAR_KEY = 'moviesmx.sidebarExpanded'

interface Props {
  open: boolean
  onClose: () => void
  /** 平板布局：侧栏常驻，不显示遮罩/关闭按钮，也不响应左滑收起 */
  persistent?: boolean
}

/**
 * 导航：手机布局是整页抽屉，平板布局是 176px 常驻侧栏。
 *
 * 手机只有 360–430px 宽，常驻侧栏会把内容挤成一条，所以平时收起；
 * 同一份 DOM 在平板模式下去掉位移和遮罩，直接作为固定侧栏使用。
 */
export function Sidebar({ open, onClose, persistent = false }: Props): JSX.Element {
  const subs = useStore((s) => s.subs)
  const settings = useStore((s) => s.settings)
  const follows = useStore((s) => s.follows)
  const libraryMode = settings.libraryMode === true
  const navigate = useNavigate()
  const nav = libraryMode
    ? NAV.filter((item) => LIBRARY_TABS.has(item.to)).map((item) =>
        item.to === '/' ? { ...item, label: '我的片库' } : item
      )
    : NAV
  const followUnread = follows.filter((f) => !f.muted && f.latestCount > (f.readCount ?? 0)).length
  const path = useLocation().pathname
  const siteCount = subs.filter((s) => s.enabled).reduce((n, s) => n + s.sites.length, 0)
  const asideRef = useRef<HTMLElement | null>(null)
  const animTimer = useRef<number | null>(null)
  /** 平板侧栏默认缩成图标栏，点底部箭头展开文字；记忆上次选择 */
  const [expanded, setExpanded] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SIDEBAR_KEY) === '1'
    } catch {
      return false
    }
  })

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_KEY, expanded ? '1' : '0')
    } catch {
      /* ignore */
    }
  }, [expanded])

  useLayoutEffect(() => {
    const root = document.documentElement
    if (!persistent) {
      delete root.dataset.tabletSidebar
      delete root.dataset.tabletSidebarAnim
      return
    }
    root.dataset.tabletSidebar = expanded ? 'expanded' : 'collapsed'
    return () => {
      delete root.dataset.tabletSidebar
    }
  }, [persistent, expanded])

  useEffect(
    () => () => {
      if (animTimer.current) window.clearTimeout(animTimer.current)
      delete document.documentElement.dataset.tabletSidebar
      delete document.documentElement.dataset.tabletSidebarAnim
    },
    []
  )

  /**
   * 平板主内容区有整墙海报，逐帧改 margin 会触发每帧整页重排掉帧。
   * 这里直接切到最终布局，再用纯 transform 动画把内容从左/右滑到新位置，
   * 和侧栏宽度动画同步，整段动画只在起止各重排一次。
   */
  function toggleExpanded(): void {
    const next = !expanded
    if (persistent) {
      const root = document.documentElement
      root.dataset.tabletSidebar = next ? 'expanded' : 'collapsed'
      root.dataset.tabletSidebarAnim = next ? 'expand' : 'collapse'
      if (animTimer.current) window.clearTimeout(animTimer.current)
      animTimer.current = window.setTimeout(() => {
        delete root.dataset.tabletSidebarAnim
        animTimer.current = null
      }, 230)
    }
    setExpanded(next)
  }

  async function exitLibraryMode(): Promise<void> {
    try {
      await updateSettings({ libraryMode: false })
      toast('已退出空壳模式，恢复在线找片')
      navigate('/')
      onClose()
    } catch {
      toast('退出失败，请重试')
    }
  }

  // 抽屉往左滑回去：跟手、松手按距离+速度决定收起还是回弹；平板常驻侧栏不启用
  useSwipeDismiss(asideRef, onClose, { axis: 'x', active: !persistent })

  return (
    <>
      {!persistent ? (
        <div className={`drawer-scrim${open ? ' is-open' : ''}`} onClick={onClose} aria-hidden />
      ) : null}
      <aside
        className={`sidebar${open ? ' is-open' : ''}${persistent ? ' is-persistent' : ''}${persistent && expanded ? ' is-expanded' : ''}`}
        aria-hidden={!open}
        ref={asideRef}
      >
        <div className="sidebar-brand">
          <button
            type="button"
            className="logo-btn"
            title="在浏览器里打开 GitHub 仓库"
            aria-label="打开 MovieSMX 的 GitHub 仓库"
            onClick={() => void window.api.openExternal(REPO)}
          >
            <img src={logo64} srcSet={`${logo64} 1x, ${logo128} 2x`} alt="MovieSMX" draggable={false} />
          </button>
          <div className="brand-text">
            <div className="brand-name">MovieSMX</div>
            <div className="brand-sub">
              {libraryMode ? '空壳模式' : `${siteCount} 个站点在线`}
            </div>
          </div>
        </div>

        <nav className="sidebar-nav">
          {nav.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              title={item.label}
              aria-label={item.label}
              onPointerEnter={() => prefetchPage(item.to)}
              onPointerDown={(e) => {
                if (e.pointerType !== 'mouse' || e.button === 0) prefetchPage(item.to)
              }}
              onFocus={() => prefetchPage(item.to)}
              onClick={() => {
                prefetchPage(item.to)
                onClose()
              }}
              className={({ isActive }) => {
                const hit = isActive || (item.to === '/' && AS_HOME.some((re) => re.test(path)))
                return `nav-item${hit ? ' active' : ''}`
              }}
            >
              {item.glyph ? (
                <span className={`nav-glyph${item.glyph.length > 2 ? ' is-tri' : ''}`}>{item.glyph}</span>
              ) : (
                <Icon name={item.icon ?? 'home'} size={18} />
              )}
              <span className="nav-label">{item.label}</span>
              {item.to === '/continue' && followUnread && !libraryMode ? (
                <span className="nav-count alert" title={`${followUnread} 部追剧有更新`}>
                  {followUnread}
                </span>
              ) : null}
            </NavLink>
          ))}
        </nav>
        {persistent || libraryMode ? (
          <div className="sidebar-foot">
            {libraryMode ? (
              <button
                type="button"
                className="sidebar-toggle sidebar-mode-exit"
                title="退出空壳模式，恢复在线找片"
                aria-label="退出空壳模式"
                onClick={() => void exitLibraryMode()}
              >
                <Icon name="layers" size={17} />
                <span className="nav-label">退出空壳模式</span>
              </button>
            ) : null}
            {persistent ? (
              <button
                type="button"
                className="sidebar-toggle"
                title="收起 / 展开侧栏"
                aria-label="收起 / 展开侧栏"
                aria-expanded={expanded}
                onClick={toggleExpanded}
              >
                <Icon name={expanded ? 'chevron-left' : 'chevron-right'} size={17} />
              </button>
            ) : null}
          </div>
        ) : null}
      </aside>
    </>
  )
}