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
}

/**
 * 手机端导航：整页抽屉。
 *
 * 176px 侧栏是桌面/平板的写法，手机只有 360–430px 宽，常驻侧栏会把内容挤成一条。
 * 所以侧栏改成从左滑出的抽屉，平时不占位；抽屉宽度按视口走，点空白遮罩或任意导航项收起。
 */
export function Sidebar({ open, onClose }: Props): JSX.Element {
  const subs = useStore((s) => s.subs)
  const favorites = useStore((s) => s.favorites)
  const follows = useStore((s) => s.follows)
  const followUnread = follows.filter((f) => !f.muted && f.latestCount > (f.readCount ?? 0)).length
  const path = useLocation().pathname
  const siteCount = subs.filter((s) => s.enabled).reduce((n, s) => n + s.sites.length, 0)
  const asideRef = useRef<HTMLElement | null>(null)

  // 抽屉往左滑回去：跟手、松手按距离+速度决定收起还是回弹
  useSwipeDismiss(asideRef, onClose, { axis: 'x' })

  return (
    <>
      <div className={`drawer-scrim${open ? ' is-open' : ''}`} onClick={onClose} aria-hidden />
      <aside
        className={`sidebar${open ? ' is-open' : ''}`}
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
          <button type="button" className="drawer-close" onClick={onClose} aria-label="关闭菜单">
            <Icon name="close" size={18} />
          </button>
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
