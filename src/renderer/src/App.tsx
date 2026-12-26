import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { HashRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { Sidebar } from '@/components/Sidebar'
import { TopBar } from '@/components/TopBar'
import { FrostBand } from '@/components/FrostBand'
import { WinBar } from '@/components/WinBar'
import { CloseConfirm } from '@/components/CloseConfirm'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { UpdateBar } from '@/components/UpdateBar'
import { DoubanMarkProvider } from '@/components/DoubanMarkMenu'
import { Categories, warmCategoryFeeds } from '@/pages/Categories'
import { init, loadLibrary, loadSubs, refreshFollows, useStore } from '@/store'
import { applyTheme } from '@/lib/theme'
import { App as CapApp } from '@capacitor/app'
import { restoreDownloaded, restorePartial } from '@native/appUpdate'
import { useLayout } from '@/lib/layout'
import { setDirectPayload } from '@/pages/DirectPlayer'

/* 非首屏页面按路由懒加载：主包不再背着播放器 / 详情 / 设置 / 弹幕这些大模块 */
const Detail = lazy(() => import('@/pages/Detail').then((m) => ({ default: m.Detail })))
const Douban = lazy(() => import('@/pages/Douban').then((m) => ({ default: m.Douban })))
const Continue = lazy(() => import('@/pages/Continue').then((m) => ({ default: m.Continue })))
const Bangumi = lazy(() => import('@/pages/Bangumi').then((m) => ({ default: m.Bangumi })))
const Live = lazy(() => import('@/pages/Live').then((m) => ({ default: m.Live })))
const Player = lazy(() => import('@/pages/Player').then((m) => ({ default: m.Player })))
const Search = lazy(() => import('@/pages/Search').then((m) => ({ default: m.Search })))
const Settings = lazy(() => import('@/pages/Settings').then((m) => ({ default: m.Settings })))
const Local = lazy(() => import('@/pages/Local').then((m) => ({ default: m.Local })))
const Downloads = lazy(() => import('@/pages/Downloads').then((m) => ({ default: m.Downloads })))
const Nas = lazy(() => import('@/pages/Nas').then((m) => ({ default: m.Nas })))
const Ai = lazy(() => import('@/pages/Ai').then((m) => ({ default: m.Ai })))
const Privacy = lazy(() => import('@/pages/Privacy').then((m) => ({ default: m.Privacy })))
const DirectPlayer = lazy(() => import('@/pages/DirectPlayer').then((m) => ({ default: m.DirectPlayer })))
const LibraryHome = lazy(() => import('@/pages/LibraryHome').then((m) => ({ default: m.LibraryHome })))

function HomeRoute(): JSX.Element {
  const libraryMode = useStore((s) => s.settings.libraryMode === true)
  return libraryMode ? <LibraryHome /> : <Categories />
}

function LibraryRoute(): JSX.Element {
  const libraryMode = useStore((s) => s.settings.libraryMode === true)
  return libraryMode ? <LibraryHome /> : <Navigate to="/" replace />
}

/** 在线找片相关页面：空壳模式下统一回「我的片库」 */
function OnlineOnly({ children }: { children: JSX.Element }): JSX.Element {
  const libraryMode = useStore((s) => s.settings.libraryMode === true)
  return libraryMode ? <Navigate to="/" replace /> : children
}

/** 空壳模式下搜索走本地片库，否则走在线搜索 */
function searchPath(q: string, libraryMode: boolean): string {
  return libraryMode ? `/library?q=${encodeURIComponent(q)}` : `/search?wd=${encodeURIComponent(q)}`
}

function Layout(): JSX.Element {
  const location = useLocation()
  const navigate = useNavigate()
  const toastText = useStore((s) => s.toast)
  const settings = useStore((s) => s.settings)
  const ready = useStore((s) => s.ready)
  const layout = useLayout()
  const tablet = layout.effective === 'tablet'
  const inPlayer = /^\/(play\/|direct$)/.test(location.pathname)
  /** 手机布局导航是抽屉：默认收起，点汉堡或遮罩开关；平板布局侧栏常驻 */
  const [drawer, setDrawer] = useState(false)
  const history = useStore((s) => s.history)
  // 桌面「继续观看」小组件：最近观看变了就同步过去
  useEffect(() => {
    const last = (history || [])[0] as
      | { name?: string; epName?: string; position?: number; duration?: number; updatedAt?: number }
      | undefined
    if (!last || !last.name) {
      void window.api.widget?.setContinue?.({ has: false, title: '', sub: '', progress: 0 }).catch(() => undefined)
      return
    }
    const dur = Number(last.duration) || 0
    const pos = Number(last.position) || 0
    const pct = dur > 0 ? Math.max(0, Math.min(100, Math.round((pos / dur) * 100))) : 0
    void window.api.widget
      ?.setContinue?.({
        has: true,
        title: last.name,
        sub: last.epName ? `${last.epName} · ${pct}%` : pct ? `已看 ${pct}%` : '点击继续观看',
        progress: pct
      })
      .catch(() => undefined)
  }, [history])

  // Android 分享 / 外链 / 桌面快捷方式：消费原生转进来的 intent
  useEffect(() => {
    let disposed = false
    const handleLaunch = async (): Promise<void> => {
      try {
        const info = await window.api.launch?.consume?.()
        if (disposed || !info || info.type === 'none') return
        if (info.type === 'deeplink') {
          const act = info.uri.replace(/^moviesmx:\/\//i, '').replace(/^\/+|\/+$/g, '').toLowerCase()
          if (act === 'continue') navigate('/continue')
          else if (act === 'search') navigate(settings.libraryMode ? '/library' : '/search')
          else if (act === 'douban') navigate(settings.libraryMode ? '/' : '/douban')
          else if (act === 'downloads') navigate(settings.libraryMode ? '/' : '/downloads')
          else navigate('/')
        } else if (info.type === 'url') {
          if (/\.(m3u8|mp4|webm|mkv|mov|flv)(\?|$)/i.test(info.url)) {
            setDirectPayload({ url: info.url, title: '外部分享' })
            navigate('/direct')
          } else {
            navigate(searchPath(info.url, settings.libraryMode === true))
          }
        } else if (info.type === 'text') {
          const m = info.text.match(/https?:\/\/[^\s]+/i)
          if (m && /\.(m3u8|mp4|webm|mkv|mov|flv)(\?|$)/i.test(m[0])) {
            setDirectPayload({ url: m[0], title: '外部分享' })
            navigate('/direct')
          } else {
            navigate(searchPath((m ? m[0] : info.text).trim().slice(0, 60), settings.libraryMode === true))
          }
        } else if (info.type === 'video' && info.path) {
          const raw = info.path.startsWith('file://') ? info.path : `file://${info.path}`
          const url = window.api.localVideos.playableUrl(raw) || raw
          setDirectPayload({ url, title: info.name || '分享的视频', local: true })
          navigate('/direct')
        }
      } catch {
        /* ignore */
      }
    }
    void handleLaunch()
    const onLaunch = (): void => void handleLaunch()
    window.addEventListener('mx:launch', onLaunch)
    return () => {
      disposed = true
      window.removeEventListener('mx:launch', onLaunch)
    }
  }, [navigate, settings.libraryMode])

  // 路由一变就把抽屉收起来（点了卡片、跳了详情都算）
  useEffect(() => {
    setDrawer(false)
  }, [location.pathname, location.search])

  // 切到平板布局时抽屉不再需要，收起避免回手机布局时莫名弹开
  useEffect(() => {
    if (tablet) setDrawer(false)
  }, [tablet])

  // 主题 / 背景 / 亮度：设置一变立即套到根节点
  useEffect(() => {
    applyTheme(settings)
  }, [settings, ready])

  // 后台自动云同步：按设置里的间隔检查，到点就同步并刷新页面数据
  useEffect(() => {
    let disposed = false
    const tick = async (): Promise<void> => {
      if (disposed || document.visibilityState !== 'visible') return
      try {
        const cfg = await window.api.sync.config()
        const interval = Math.max(1, Number(cfg.interval) || 5) * 60000
        if (!cfg.auto || !cfg.folderUri) return
        if (Date.now() - (cfg.lastAt || 0) < interval) return
        const r = await window.api.sync.now()
        if (!r.ok || disposed) return
        await Promise.allSettled([
          loadSubs(),
          loadLibrary(),
          refreshFollows({ reload: true, check: false, silent: true })
        ])
      } catch {
        /* 后台同步失败不打扰 */
      }
    }
    const first = window.setTimeout(() => void tick(), 18000)
    const timer = window.setInterval(() => void tick(), 60000)
    return () => {
      disposed = true
      window.clearTimeout(first)
      window.clearInterval(timer)
    }
  }, [])

  // 开机就把分类首屏摸进内存，切过去不用等；精简模式只预热首页用到的电影/剧集，超级精简模式完全不预热
  useEffect(() => {
    if (settings.ultraLite || settings.libraryMode) return
    warmCategoryFeeds(settings.liteMode ? ['movie', 'tv'] : undefined)
  }, [settings.ultraLite, settings.liteMode, settings.libraryMode])

  // 上次下好的安装包还在的话，把底部那条「安装」挂回来
  useEffect(() => {
    void restoreDownloaded().then(() => restorePartial())
  }, [])

  // 追剧：启动 / 回到前台时重读磁盘并检查一轮更新（后台原生任务可能已写入新集数）
  useEffect(() => {
    let disposed = false
    const check = (): void => {
      if (disposed || document.visibilityState !== 'visible') return
      void refreshFollows({ reload: true, check: true, silent: true })
    }
    const onShow = (): void => check()
    document.addEventListener('visibilitychange', onShow)
    window.addEventListener('focus', onShow)
    const timer = window.setTimeout(check, 1200)
    let removeApp: (() => void) | undefined
    try {
      const p = CapApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive) check()
      })
      void Promise.resolve(p).then((h) => {
        if (disposed) h.remove()
        else removeApp = () => h.remove()
      }).catch(() => {})
    } catch {
      /* ignore */
    }
    return () => {
      disposed = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onShow)
      window.removeEventListener('focus', onShow)
      if (removeApp) removeApp()
    }
  }, [])

  // 跨设备进度同步：启动约 9 秒后首同步；回到前台尝试一次（非手动 4 分钟节流）；
  // 同步成功后刷新历史 / 继续观看 / 追剧页面数据
  useEffect(() => {
    let disposed = false
    const ps = window.api?.progressSync
    if (!ps) return undefined
    void ps.start()
    const off = ps.onEvent((ev) => {
      if (disposed || !ev?.synced) return
      void loadLibrary()
      void refreshFollows({ reload: true, check: false, silent: true })
    })
    const trigger = (): void => {
      if (disposed || document.visibilityState !== 'visible') return
      void ps.trigger()
    }
    const onShow = (): void => trigger()
    document.addEventListener('visibilitychange', onShow)
    window.addEventListener('focus', onShow)
    let removeApp: (() => void) | undefined
    try {
      const p = CapApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive) trigger()
      })
      void Promise.resolve(p)
        .then((h) => {
          if (disposed) h.remove()
          else removeApp = () => h.remove()
        })
        .catch(() => {})
    } catch {
      /* ignore */
    }
    return () => {
      disposed = true
      off()
      document.removeEventListener('visibilitychange', onShow)
      window.removeEventListener('focus', onShow)
      if (removeApp) removeApp()
    }
  }, [])

  /**
   * 安卓返回键：原生 MainActivity 会把返回键转成 `window.__mxBack()` 调用，
   * 说 "1" 就是网页处理掉了（关抽屉 / 关浮层 / 退一层页面），说 "0" 原生活动才 finish。
   *
   * 为什么不用 Capacitor 的 backButton 监听：targetSdk 36 在 Android 15+ 上走
   * OnBackInvokedDispatcher，Activity 的 onBackPressed 压根不被调用，
   * Capacitor 那套监听也就收不到，返回键会直接退出应用。
   */
  const drawerRef = useRef(drawer)
  drawerRef.current = drawer
  const pathRef = useRef(location.pathname)
  pathRef.current = location.pathname
  useEffect(() => {
    const back = (): string => {
      const ev = new CustomEvent('mx:back', { cancelable: true })
      window.dispatchEvent(ev)
      if (ev.defaultPrevented) return '1'
      if (drawerRef.current) {
        setDrawer(false)
        return '1'
      }
      const idx = Number((window.history.state as { idx?: number } | null)?.idx ?? 0)
      if (idx > 0) {
        navigate(-1)
        return '1'
      }
      // 从外部深链直接进到播放页 / 详情页时 history 里没有上一页，
      // 这时候退到首页，别让返回键把应用直接关掉
      if (/^\/(play|detail|direct|local|downloads|nas|ai|privacy)\//.test(pathRef.current) || pathRef.current === '/direct') {
        navigate('/', { replace: true })
        return '1'
      }
      return '0'
    }
    ;(window as unknown as { __mxBack?: () => string }).__mxBack = back
    return () => {
      delete (window as unknown as { __mxBack?: () => string }).__mxBack
    }
  }, [navigate])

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
    <div
      className={`app${inPlayer ? ' app-player' : ''}${inDetail ? ' app-detail' : ''} layout-${layout.effective}`}
    >
      <main className="app-main">
        {!inPlayer && !inDetail ? <TopBar onMenu={() => setDrawer(true)} /> : null}
        {!inPlayer && !inDetail ? <div id="catbar-host" className="catbar-host" /> : null}
        <div className="app-content">
          <ErrorBoundary resetKey={location.pathname + location.search}>
            <Suspense
              fallback={
                <div className="route-loading" role="status" aria-live="polite">
                  <span className="spin" />
                </div>
              }
            >
              <Routes>
                <Route path="/" element={<HomeRoute />} />
                <Route path="/categories" element={<OnlineOnly><Categories /></OnlineOnly>} />
                <Route path="/continue" element={<Continue />} />
                <Route path="/bangumi" element={<OnlineOnly><Bangumi /></OnlineOnly>} />
                <Route path="/follows" element={<Navigate to="/continue?tab=follow" replace />} />
                <Route path="/search" element={<OnlineOnly><Search /></OnlineOnly>} />
                <Route path="/detail/:siteId/:vodId" element={<Detail />} />
                <Route path="/play/:siteId/:vodId/:line/:ep" element={<Player />} />
                <Route path="/live" element={<OnlineOnly><Live /></OnlineOnly>} />
                <Route path="/library" element={<LibraryRoute />} />
                <Route path="/douban" element={<OnlineOnly><Douban /></OnlineOnly>} />
                <Route path="/local" element={<Local />} />
                <Route path="/downloads" element={<OnlineOnly><Downloads /></OnlineOnly>} />
                <Route path="/nas" element={<Nas />} />
                <Route path="/ai" element={<OnlineOnly><Ai /></OnlineOnly>} />
                <Route path="/privacy" element={<Privacy />} />
                <Route path="/direct" element={<DirectPlayer />} />
                <Route path="/settings" element={<Settings />} />
              </Routes>
            </Suspense>
          </ErrorBoundary>
        </div>
      </main>
      {!inPlayer ? (
        <Sidebar
          open={tablet || drawer}
          persistent={tablet}
          onClose={() => {
            if (!tablet) setDrawer(false)
          }}
        />
      ) : null}
      {!inPlayer && !inDetail ? <FrostBand /> : null}
      {!inPlayer ? <UpdateBar /> : null}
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
      <DoubanMarkProvider>
        <Layout />
      </DoubanMarkProvider>
    </HashRouter>
  )
}


