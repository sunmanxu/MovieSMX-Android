import { useRef } from 'react'
import { NavLink, useLocation } from 'react-router-dom'
import { useStore } from '@/store'
import { useSwipeDismiss } from '@/lib/swipe'
import { Icon } from './Icon'
import logo64 from '@/assets/logo-64.png'
import logo128 from '@/assets/logo-128.png'

const NAV = [
  { to: '/', label: '首页', icon: 'home' as const, end: true },
  { to: '/continue', label: '继续观看', icon: 'continue' as const },
  { to: '/follows', label: '追剧', icon: 'bell' as const },
  { to: '/live', label: '电视直播', icon: 'live' as const },
  { to: '/ai', label: 'AI 找片', icon: 'sparkle' as const },
  { to: '/local', label: '本地视频', icon: 'folder' as const },
  { to: '/downloads', label: '我的下载', icon: 'download' as const },
  { to: '/nas', label: 'NAS 片库', icon: 'globe' as const },
  { to: '/privacy', label: '隐私空间', icon: 'lock' as const },
  { to: '/library', label: '收藏', icon: 'star' as const },
  { to: '/douban', label: '豆瓣', icon: 'douban' as const },
  { to: '/settings', label: '设置', icon: 'settings' as const }
]

/** 详情页、搜索结果算「首页」那一路，导航别丢了选中态 */
const AS_HOME = [/^\/detail\//, /^\/search/, /^\/play\//, /^\/categories/]

const REPO = 'https://github.com/sunmanxu/MovieSMX-Android'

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
  const favorites = useStore((s) => s.favorites)
  const follows = useStore((s) => s.follows)
  const followUnread = follows.filter((f) => !f.muted && f.latestCount > (f.readCount ?? 0)).length
  const path = useLocation().pathname
  const siteCount = subs.filter((s) => s.enabled).reduce((n, s) => n + s.sites.length, 0)
  const asideRef = useRef<HTMLElement | null>(null)

  // 抽屉往左滑回去：跟手、松手按距离+速度决定收起还是回弹；平板常驻侧栏不启用
  useSwipeDismiss(asideRef, onClose, { axis: 'x', active: !persistent })

  return (
    <>
      {!persistent ? (
        <div className={`drawer-scrim${open ? ' is-open' : ''}`} onClick={onClose} aria-hidden />
      ) : null}
      <aside
        className={`sidebar${open ? ' is-open' : ''}${persistent ? ' is-persistent' : ''}`}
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
            <div className="brand-sub">{siteCount} 个站点在线</div>
          </div>
          {!persistent ? (
            <button type="button" className="drawer-close" onClick={onClose} aria-label="关闭菜单">
              <Icon name="close" size={18} />
            </button>
          ) : null}
        </div>

        <nav className="sidebar-nav">
          {NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              onClick={onClose}
              className={({ isActive }) => {
                const hit = isActive || (item.to === '/' && AS_HOME.some((re) => re.test(path)))
                return `nav-item${hit ? ' active' : ''}`
              }}
            >
              <Icon name={item.icon} size={18} />
              <span>{item.label}</span>
              {item.to === '/follows' && followUnread ? (
                <span className="nav-count alert">{followUnread}</span>
              ) : item.to === '/library' && favorites.length ? (
                <span className="nav-count">{favorites.length}</span>
              ) : null}
            </NavLink>
          ))}
        </nav>
      </aside>
    </>
  )
}
