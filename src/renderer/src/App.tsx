import { useEffect, useState } from 'react'
import { HashRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { Sidebar } from '@/components/Sidebar'
import { TopBar } from '@/components/TopBar'
import { WinBar } from '@/components/WinBar'
import { CloseConfirm } from '@/components/CloseConfirm'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { Detail } from '@/pages/Detail'
import { Douban } from '@/pages/Douban'
import { Categories, warmCategoryFeeds } from '@/pages/Categories'
import { Continue } from '@/pages/Continue'
import { Library } from '@/pages/Library'
import { Live } from '@/pages/Live'
import { Player } from '@/pages/Player'
import { Search } from '@/pages/Search'
import { Settings } from '@/pages/Settings'
import { init, useStore } from '@/store'

function Layout(): JSX.Element {
  const location = useLocation()
  const navigate = useNavigate()
  const toastText = useStore((s) => s.toast)
  const inPlayer = /^\/play\//.test(location.pathname)
  /** 手机端导航是抽屉：默认收起，点汉堡或遮罩开关 */
  const [drawer, setDrawer] = useState(false)

  // 路由一变就把抽屉收起来（点了卡片、跳了详情都算）
  useEffect(() => {
    setDrawer(false)
  }, [location.pathname, location.search])

  // 开机就把五个分类的首屏摸进内存，切过去不用等
  useEffect(() => {
    warmCategoryFeeds()
  }, [])

  // 鼠标侧键：上侧键后退、下侧键前进。
  // 首页时 history.state.idx 是 0，后退直接忽略，不会退到空白页；
  // 已经最新时前进是 no-op（history 库自己处理越界）。
  useEffect(() => {
    return window.api.win.onMouseNav((dir) => {
      const idx = Number((window.history.state as { idx?: number } | null)?.idx ?? 0)
      if (dir === 'back') {
        if (idx > 0) navigate(-1)
        return
      }
      navigate(1)
    })
  }, [navigate])

  /**
   * 详情页不要顶栏：上面那条搜索框在手机上会把背板顶下去一截，
   * 留出整屏给海报和简介，返回键自己浮在背板上（爱奇艺 / 豆瓣都是这个做法）。
   */
  const inDetail = location.pathname.startsWith('/detail')

  return (
    <div className={`app${inPlayer ? ' app-player' : ''}${inDetail ? ' app-detail' : ''}`}>
      <main className="app-main">
        {!inPlayer && !inDetail ? <TopBar onMenu={() => setDrawer(true)} /> : null}
        <div className="app-content">
          <ErrorBoundary resetKey={location.pathname + location.search}>
            <Routes>
              <Route path="/" element={<Categories />} />
              <Route path="/categories" element={<Categories />} />
              <Route path="/continue" element={<Continue />} />
              <Route path="/search" element={<Search />} />
              <Route path="/detail/:siteId/:vodId" element={<Detail />} />
              <Route path="/play/:siteId/:vodId/:line/:ep" element={<Player />} />
              <Route path="/live" element={<Live />} />
              <Route path="/library" element={<Library />} />
              <Route path="/douban" element={<Douban />} />
              <Route path="/settings" element={<Settings />} />
            </Routes>
          </ErrorBoundary>
        </div>
      </main>
      {!inPlayer ? <Sidebar open={drawer} onClose={() => setDrawer(false)} /> : null}
      <WinBar />
      <CloseConfirm />
      {toastText ? <div className="toast">{toastText}</div> : null}
    </div>
  )
}

export function App(): JSX.Element {
  useEffect(() => {
    void init()
  }, [])

  return (
    <HashRouter>
      <Layout />
    </HashRouter>
  )
}
