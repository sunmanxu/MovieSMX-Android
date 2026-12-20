import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { CatKey, RatingHint, SiteCatKey, Vod } from '@shared/types'
import { VodCard } from '@/components/VodCard'
import { TodayHero } from '@/components/TodayHero'
import { HomeShowcase } from '@/components/HomeShowcase'
import { Icon } from '@/components/Icon'
import { primeRatings, useStore } from '@/store'
import { metaKeyOf } from '@/lib/rating'
import { prefetchCovers } from '@/lib/img'
import { inSystemGestureZone } from '@/lib/gestures'
import { IpCategory } from './IpCategory'

type TabKey = CatKey | 'picks'

const CHIPS: { key: TabKey; label: string }[] = [
  { key: 'picks', label: '精选好片' },
  { key: 'movie', label: '电影' },
  { key: 'tv', label: '剧集' },
  { key: 'show', label: '综艺' },
  { key: 'anime', label: '动漫' },
  { key: 'doc', label: '纪录片' },
  { key: 'marvel', label: '漫威' },
  { key: 'dc', label: 'DC' }
]

/** 漫威 / DC 走本地规则表的片池，不走站点分类接口 */
const IP_KEYS = new Set<TabKey>(['marvel', 'dc'])
const isIp = (k: TabKey): k is 'marvel' | 'dc' => IP_KEYS.has(k)

type SortKey = 'default' | 'rating' | 'yearNew' | 'yearOld'

const SORTS: { key: SortKey; label: string; tip: string }[] = [
  { key: 'default', label: '默认', tip: '按片源原本的顺序' },
  { key: 'rating', label: '评分', tip: '豆瓣分优先，没有豆瓣就看烂番茄，评分高的在前' },
  { key: 'yearNew', label: '新→旧', tip: '年份新的在前' },
  { key: 'yearOld', label: '旧→新', tip: '年份老的在前' }
]

const SORT_KEY = 'moviesmx.catsort'

/** 有独立「今日精选」Hero 的分类（与 PC 端一致） */
const HERO_TABS = new Set<TabKey>(['picks', 'movie', 'tv', 'show', 'anime', 'doc'])
const HERO_EYEBROW: Partial<Record<TabKey, string>> = {
  picks: '今日精选',
  movie: '电影 · 今日精选',
  tv: '剧集 · 今日精选',
  show: '综艺 · 今日精选',
  anime: '动漫 · 今日精选',
  doc: '纪录片 · 今日精选'
}

interface FeedEntry {
  items: Vod[]
  hasMore: boolean
  at: number
}

/**
 * 五个分类的首屏常驻内存 + 落盘：上次开软件抓到的片单，重启直接铺上，
 * 不用先看一屏骨架再等网络；后台再静默刷新第一页。
 */
const FEED_CACHE = new Map<SiteCatKey, FeedEntry>()
const FEED_TTL = 6 * 60 * 60_000
const FEED_LS = 'moviesmx.feed.'
const WARM_KEYS: SiteCatKey[] = ['movie', 'tv', 'show', 'anime', 'doc']

function readFeed(key: SiteCatKey): FeedEntry | null {
  try {
    const raw = localStorage.getItem(FEED_LS + key)
    if (!raw) return null
    const db = JSON.parse(raw) as FeedEntry
    if (!Array.isArray(db?.items) || !db.items.length) return null
    if (!db.at || Date.now() - db.at > FEED_TTL) return null
    return { items: db.items.filter((v) => v && v.pic), hasMore: Boolean(db.hasMore), at: db.at }
  } catch {
    return null
  }
}

function writeFeed(key: SiteCatKey, entry: FeedEntry): void {
  try {
    localStorage.setItem(FEED_LS + key, JSON.stringify(entry))
  } catch {
    /* 配额满了就算了，内存里那份还在 */
  }
}

function hydrateFeeds(): void {
  for (const key of WARM_KEYS) {
    if (FEED_CACHE.has(key)) continue
    const hit = readFeed(key)
    if (hit) FEED_CACHE.set(key, hit)
  }
}

hydrateFeeds()

/* ------------------------------------------------------- 精选好片本地缓存 */

const MIX_KEY = 'moviesmx.mix.v1'

function readMixCache(): Vod[] {
  try {
    const raw = localStorage.getItem(MIX_KEY)
    if (!raw) return []
    const db = JSON.parse(raw) as { at?: number; data?: Vod[] }
    if (!db?.at || !Array.isArray(db.data)) return []
    return db.data.filter((v) => v && v.pic && v.siteId && v.vodId)
  } catch {
    return []
  }
}

let warmStarted = false

/** 启动预热：首页（精选好片）自己在挂载时拉，这里只把其他五个分类悄悄摸进内存 */
export function warmCategoryFeeds(keys: SiteCatKey[] = WARM_KEYS): void {
  if (warmStarted || !keys.length) return
  warmStarted = true
  hydrateFeeds()
  keys.forEach((key, i) => {
    window.setTimeout(() => {
      const hit = FEED_CACHE.get(key)
      if (hit && Date.now() - hit.at < FEED_TTL) return
      void window.api
        .categoryFeed(key, 0)
        .then((res) => {
          if (!res.items.length) return
          const entry: FeedEntry = { items: res.items, hasMore: res.hasMore, at: Date.now() }
          FEED_CACHE.set(key, entry)
          writeFeed(key, entry)
          void primeRatings(
            res.items.map((v) => ({ name: v.name, year: v.year ?? '', sub: v.sub ?? '' }))
          )
        })
        .catch(() => {
          /* 预热失败无所谓，切过去的时候还会再拉一次 */
        })
    }, 4000 + i * 900)
  })
}

/** 年份取片名后面的四位，取不到当 0 处理 */
function yearOf(v: Vod): number {
  const hit = /(\d{4})/.exec(String(v.year ?? ''))
  return hit ? Number(hit[1]) : 0
}

/**
 * 排序只认豆瓣和烂番茄：豆瓣分优先，没有就按 10 分制折算烂番茄。
 * 片源自带的 score 不参与——各站打分口径混乱，会把莫名其妙的片顶到前排。
 */
function scoreOf(v: Vod, ratings: Record<string, RatingHint>): number {
  const h = ratings[metaKeyOf(v.name, v.year ?? '')]
  if (!h) return -1
  if (typeof h.douban === 'number') return h.douban
  if (typeof h.tomato === 'number') return h.tomato / 10
  return -1
}

export function Categories(): JSX.Element {
  // 每次打开软件都默认进「精选好片」，不再沿用上次点过的分类
  const [cat, setCat] = useState<TabKey>('picks')
  const [sort, setSort] = useState<SortKey>(() => {
    const saved = localStorage.getItem(SORT_KEY)
    return (SORTS.find((s) => s.key === saved)?.key ?? 'default') as SortKey
  })
  const [items, setItems] = useState<Vod[]>([])
  const [loading, setLoading] = useState(false)
  const [hasMore, setHasMore] = useState(true)
  const [err, setErr] = useState('')
  const ratings = useStore((s) => s.ratings)
  const settings = useStore((s) => s.settings)
  const homeCols = Number(settings.homeCols) || 0
  const showIp = settings.homeShowIp !== false
  const showSort = settings.homeShowSort !== false
  const showPicks = settings.homeShowPicks !== false
  const showHero = settings.homeHero !== false
  /** 超级精简模式：首页只保留顶栏搜索和继续播放卡片 */
  const ultraLite = Boolean(settings.ultraLite)
  const visibleChips = useMemo(
    () => CHIPS.filter((c) => (c.key === 'picks' ? showPicks : isIp(c.key) ? showIp : true)),
    [showPicks, showIp]
  )
  const [catMenuOpen, setCatMenuOpen] = useState(false)
  const menuWrapRef = useRef<HTMLDivElement>(null)
  const menuPanelRef = useRef<HTMLDivElement>(null)

  // 设置里把当前分类关掉时自动退回一个可见分类
  useEffect(() => {
    if (cat === 'picks' && !showPicks) setCat('movie')
    else if (isIp(cat) && !showIp) setCat('movie')
  }, [cat, showPicks, showIp])

  /* 分类下拉：点外部 / Esc 关闭，切换分类后自动收起 */
  useEffect(() => {
    if (!catMenuOpen) return
    const onDown = (e: PointerEvent): void => {
      const target = e.target as Node
      if (menuWrapRef.current?.contains(target) || menuPanelRef.current?.contains(target)) return
      setCatMenuOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setCatMenuOpen(false)
    }
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [catMenuOpen])

  useEffect(() => {
    setCatMenuOpen(false)
  }, [cat])

  /** 精选好片（名作墙）：先用上次的缓存秒开，再按批往后补新搜到的 */
  const [mix, setMix] = useState<Vod[]>(() => readMixCache())
  const [mixLoading, setMixLoading] = useState(false)
  const [mixErr, setMixErr] = useState('')
  const [mixSalt, setMixSalt] = useState(0)

  /**
   * 漫威 / DC 两块常驻：切换只切可见性，不卸组件。
   * 一卸一挂封面就得从磁盘重读一遍，中间会闪一整屏灰块，看着像作品丢了。
   * 第一次进到这两类里才挂，挂上就不拆了。
   */
  const [ipOn, setIpOn] = useState(false)
  useEffect(() => {
    if (isIp(cat)) setIpOn(true)
  }, [cat])

  const pageRef = useRef(0)
  const seqRef = useRef(0)
  const swipeRef = useRef<{ id: number; x: number; y: number; axis: '' | 'h' | 'v' } | null>(null)
  const suppressSwipeClick = useRef(false)
  const suppressTimer = useRef(0)
  const busyRef = useRef(false)
  const hasMoreRef = useRef(true)
  const catRef = useRef<TabKey>(cat)
  const sentinel = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  /** 分类栏渲染到 Layout 的 #catbar-host（在滚动容器外），首帧挂载后再取 */
  const [barHost, setBarHost] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    setBarHost(document.getElementById('catbar-host'))
  }, [])

  /**
   * 分类条吸顶后的真实高度 → CSS 变量 --cat-bar-h。
   * 磨砂带底部、页面顶部留白、漫威 / DC 的「电影/剧集 + 排序」工具条
   * 都跟着它走，差 1px 就会漏出一条卡片的缝。
   */
  useEffect(() => {
    const el = barRef.current
    if (!el) return
    const push = (): void => {
      const h = Math.round(el.getBoundingClientRect().height)
      if (h > 0) document.documentElement.style.setProperty('--cat-bar-h', `${h}px`)
    }
    push()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(push) : null
    ro?.observe(el)
    window.addEventListener('resize', push)
    window.addEventListener('orientationchange', push)
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', push)
      window.removeEventListener('orientationchange', push)
      document.documentElement.style.removeProperty('--cat-bar-h')
    }
  }, [barHost])

  const load = useCallback(async (target: SiteCatKey, next: number, reset: boolean): Promise<void> => {
    // 换分类时新请求直接顶掉旧的；同分类滚动时不允许并发
    if (!reset && busyRef.current) return
    if (!reset && !hasMoreRef.current) return
    let hadShown = false
    // 首屏有内存/本地缓存：先把图铺上，再静默刷新第一页
    if (reset) {
      const hit = FEED_CACHE.get(target)
      if (hit && Date.now() - hit.at < FEED_TTL && hit.items.length) {
        setItems(hit.items)
        hasMoreRef.current = hit.hasMore
        setHasMore(hit.hasMore)
        pageRef.current = 0
        hadShown = true
      }
    }
    const seq = ++seqRef.current
    busyRef.current = true
    setLoading(true)
    setErr('')
    // 没有旧片单可铺时，哪一站先回来先把它的片铺上去，不用等六个站全齐
    const acceptPartial = reset && next === 0 && !hadShown
    try {
      const res = await window.api.categoryFeed(target, next, (part) => {
        if (seq !== seqRef.current || !acceptPartial) return
        if (!part.items.length) return
        setItems(part.items)
        hasMoreRef.current = part.hasMore
        setHasMore(part.hasMore)
        FEED_CACHE.set(target, { items: part.items, hasMore: part.hasMore, at: Date.now() })
      })
      if (seq !== seqRef.current) return
      if (reset && !res.items.length) {
        if (hadShown) {
          // 这轮没抓到新数据，别把已经铺好的缓存片单清空
          setErr('这次没抓到新片，先显示上次的片单')
          return
        }
        setErr('这个分类暂时没抓到片，换个分类试试')
        return
      }
      if (reset && res.items.length) {
        const entry: FeedEntry = { items: res.items, hasMore: res.hasMore, at: Date.now() }
        FEED_CACHE.set(target, entry)
        writeFeed(target, entry)
      }
      setItems((prev) => {
        if (reset) return res.items
        const seen = new Set(prev.map((v) => `${v.siteId}-${v.vodId}`))
        return [...prev, ...res.items.filter((v) => !seen.has(`${v.siteId}-${v.vodId}`))]
      })
      pageRef.current = next
      hasMoreRef.current = res.hasMore
      setHasMore(res.hasMore)
      setErr('')
    } catch (e) {
      if (seq !== seqRef.current) return
      setErr(`加载失败：${(e as Error).message}`)
    } finally {
      if (seq === seqRef.current) {
        busyRef.current = false
        setLoading(false)
      }
    }
  }, [])

  // 换分类：有内存缓存就直接铺上（不闪骨架），没有才清空等新的一页
  useEffect(() => {
    catRef.current = cat
    hasMoreRef.current = true
    pageRef.current = 0
    // 换分类回到顶部：新片单从第一排开始看，别停在上一类滚到的位置看着像空白
    const scroller = document.querySelector('.app-content')
    if (scroller) scroller.scrollTop = 0
    if (ultraLite) return
    if (cat === 'picks' || isIp(cat)) {
      setItems([])
      setErr('')
      return
    }
    const hit = FEED_CACHE.get(cat)
    const fresh = hit && Date.now() - hit.at < FEED_TTL && hit.items.length > 0
    setItems(fresh ? hit.items : [])
    setHasMore(fresh ? hit.hasMore : true)
    setErr('')
    void load(cat, 0, true)
  }, [cat, load, ultraLite])

  /* ---------------- 精选好片：分批搜名作，先出来的先铺 ---------------- */

  const MIX_N = 30
  useEffect(() => {
    if (cat !== 'picks') return
    let live = true
    let primeTimer = 0
    const primedNames = new Set<string>()
    setMixLoading(true)
    setMixErr('')
    const bail = window.setTimeout(() => {
      if (live) setMixLoading(false)
    }, 20_000)
    const apply = (list: Vod[]) => {
      if (!live || !list.length) return
      setMix(list)
      prefetchCovers(list, 9)
      window.clearTimeout(primeTimer)
      primeTimer = window.setTimeout(() => {
        if (!live) return
        const fresh = list.filter((v) => !primedNames.has(v.name))
        if (!fresh.length) return
        for (const v of fresh) primedNames.add(v.name)
        void primeRatings(fresh.map((v) => ({ name: v.name, year: v.year ?? '', sub: v.sub ?? '' })))
      }, 350)
    }
    void window.api
      .curatedMix(ultraLite ? 6 : MIX_N, mixSalt, apply)
      .then((list) => {
        if (!live) return
        if (list.length) apply(list)
        else {
          setMix((prev) => {
            if (!prev.length) setMixErr('这一批没搜到，点「换一部」再试试')
            return prev
          })
        }
      })
      .catch((e) => {
        if (live) setMixErr(`抓取失败：${(e as Error).message}`)
      })
      .finally(() => {
        window.clearTimeout(bail)
        if (live) setMixLoading(false)
      })
    return () => {
      live = false
      window.clearTimeout(bail)
      window.clearTimeout(primeTimer)
    }
  }, [cat, mixSalt, ultraLite])

  // 片单到手先把已缓存的豆瓣/番茄角标一次点亮（只读内存，秒回）
  useEffect(() => {
    if (!items.length) return
    void primeRatings(items.map((v) => ({ name: v.name, year: v.year ?? '', sub: v.sub ?? '' })))
  }, [items])

  // 首屏前几张封面不等渲染/观察器，先按顺序发出去
  useEffect(() => {
    if (items.length) prefetchCovers(items, 9)
  }, [items])

  /* 排序在本地做：评分陆续回来会自己往前挪，不用重新抓片单 */
  const shown = useMemo(() => {
    if (sort === 'default') return items
    const arr = [...items]
    if (sort === 'rating') {
      arr.sort((a, b) => scoreOf(b, ratings) - scoreOf(a, ratings))
    } else if (sort === 'yearNew') {
      arr.sort((a, b) => yearOf(b) - yearOf(a))
    } else {
      // 年份不知道的沉到最后，别把它顶在第一排
      arr.sort((a, b) => (yearOf(a) || 9999) - (yearOf(b) || 9999))
    }
    return arr
  }, [items, sort, ratings])

  /* 各分类独立的每日精选片池：按名字去重后的前 36 部，Hero 内部再抽取 5 部 */
  const heroList = useMemo(() => {
    if (isIp(cat) || cat === 'picks') return []
    const seen = new Set<string>()
    const out: Vod[] = []
    for (const v of items) {
      const nm = String(v?.name ?? '').trim()
      if (!nm || !v.siteId || !v.vodId || !v.pic || seen.has(nm)) continue
      seen.add(nm)
      out.push(v)
      if (out.length >= 36) break
    }
    return out
  }, [cat, items])

  /* 评分这一档里有多少已经查到分了，让「评分」排序的进度看得见 */
  const ratedCount = useMemo(() => {
    if (sort !== 'rating') return 0
    return items.reduce((n, v) => n + (scoreOf(v, ratings) > 0 ? 1 : 0), 0)
  }, [items, sort, ratings])

  // 触底再拉一页
  useEffect(() => {
    if (isIp(cat) || cat === 'picks') return
    const el = sentinel.current
    if (!el) return
    const root = document.querySelector('.app-content')
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && !busyRef.current && hasMoreRef.current) {
          void load(catRef.current as SiteCatKey, pageRef.current + 1, false)
        }
      },
      { root, rootMargin: '600px 0px' }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [load])

  /* 首页左右滑切换分类：从右往左滑去下一个分类，从左往右滑回上一个分类 */
  const onCatPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.pointerType === 'mouse' || !e.isPrimary) return
    if (inSystemGestureZone(e.clientX, e.clientY)) return
    const t = e.target as Element | null
    if (
      t?.closest(
        '#catbar-host, .cat-bar, .chip-row, .today-hero, .today-dock, .today-resume, .today-minis, .home-showcase, .disc-sheet-mask, .sidebar, .topbar, .seg, .switch, input, textarea, select'
      )
    )
      return
    swipeRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, axis: '' }
  }

  const onCatPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    const s = swipeRef.current
    if (!s || s.id !== e.pointerId) return
    const dx = e.clientX - s.x
    const dy = e.clientY - s.y
    if (!s.axis) {
      if (Math.hypot(dx, dy) < 10) return
      s.axis = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'h' : 'v'
    }
    if (s.axis !== 'h') return
    if (e.cancelable && Math.abs(dx) > 12) e.preventDefault()
  }

  const finishCatSwipe = (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean): void => {
    const s = swipeRef.current
    if (!s || s.id !== e.pointerId) return
    swipeRef.current = null
    if (cancelled || s.axis !== 'h') return
    const dx = e.clientX - s.x
    if (Math.abs(dx) > 12) {
      suppressSwipeClick.current = true
      window.clearTimeout(suppressTimer.current)
      suppressTimer.current = window.setTimeout(() => {
        suppressSwipeClick.current = false
      }, 360)
    }
    if (Math.abs(dx) < 56) return
    const idx = visibleChips.findIndex((c) => c.key === cat)
    if (idx < 0) return
    const next = visibleChips[idx + (dx < 0 ? 1 : -1)]
    if (next && next.key !== cat) {
      setCat(next.key)
      const scroller = document.querySelector('.app-content')
      if (scroller) window.setTimeout(() => scroller.scrollTo({ top: 0 }), 0)
    }
  }

  useEffect(
    () => () => {
      window.clearTimeout(suppressTimer.current)
    },
    []
  )

  /* 超级精简模式：从首页推荐池随机抽 6 部填满底部，不翻页、不换批 */
  const ultraPicks = useMemo(() => {
    if (!ultraLite) return []
    const pool = mix.filter((v) => v && v.pic && v.siteId && v.vodId)
    if (pool.length <= 6) return pool
    const arr = pool.slice()
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[arr[i], arr[j]] = [arr[j], arr[i]]
    }
    return arr.slice(0, 6)
  }, [mix, ultraLite])

  /* 超级精简模式：不渲染分类栏、Hero、榜单和任何片单卡片，只留继续播放 + 6 个随机推荐 */
  if (ultraLite) {
    return (
      <div className="page page-ultra-lite" aria-label="继续播放">
        <TodayHero list={[]} resumeOnly />
        {ultraPicks.length ? (
          <div className="home-grid cat-grid ultra-recs">
            {ultraPicks.map((vod, i) => (
              <VodCard key={`ultra-${vod.siteId}-${vod.vodId}`} vod={vod} eager={i < 6} />
            ))}
          </div>
        ) : mixLoading ? (
          <div className="home-grid cat-grid ultra-recs">
            {Array.from({ length: 6 }, (_, i) => (
              <div className="vod-card" key={`ultra-sk-${i}`}>
                <span className="skeleton sk-poster" />
                <div className="vod-card-body">
                  <span className="skeleton sk-line" />
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    )
  }

  const catBar = (
    <div className="cat-bar" ref={barRef}>
      <div className="chip-row cat-chip-row" role="tablist" aria-label="片源分类">
        {visibleChips.some((c) => c.key === 'picks') ? (
          <button
            type="button"
            role="tab"
            aria-selected={cat === 'picks'}
            className={`chip${cat === 'picks' ? ' active' : ''}`}
            onClick={() => {
              setCatMenuOpen(false)
              if (cat !== 'picks') setCat('picks')
            }}
          >
            精选好片
          </button>
        ) : null}
        <div className={`cat-drop${catMenuOpen ? ' open' : ''}`} ref={menuWrapRef}>
          <button
            type="button"
            className={`chip cat-drop-btn${cat !== 'picks' ? ' active' : ''}`}
            aria-haspopup="listbox"
            aria-expanded={catMenuOpen}
            onClick={() => setCatMenuOpen((v) => !v)}
          >
            <span>{cat === 'picks' ? '分类' : CHIPS.find((c) => c.key === cat)?.label ?? '分类'}</span>
            <Icon name="chevron-down" size={12} />
          </button>
        </div>
        <div className="cat-full-chips" role="presentation">
          {visibleChips
            .filter((c) => c.key !== 'picks')
            .map((c) => (
              <button
                key={c.key}
                type="button"
                role="tab"
                aria-selected={cat === c.key}
                className={`chip${cat === c.key ? ' active' : ''}`}
                onClick={() => {
                  setCatMenuOpen(false)
                  if (c.key !== cat) setCat(c.key)
                }}
              >
                {c.label}
              </button>
            ))}
        </div>
        {cat === 'picks' ? (
          <span className="chip-extra" role="group" aria-label="精选好片操作">
            {mix.length ? <span className="cat-count">{mix.length} 部</span> : null}
            <button
              type="button"
              className="btn btn-sm cat-shuffle"
              title="换一部：重新抽一屏名作"
              disabled={mixLoading}
              onClick={() => setMixSalt((n) => n + 1)}
            >
              {mixLoading ? <span className="spin" /> : <Icon name="refresh" size={12} />}{' '}
              {mixLoading ? '正在加载…' : '换一部'}
            </button>
          </span>
        ) : null}
      </div>
      {catMenuOpen ? (
        <div className="cat-drop-menu" role="listbox" aria-label="选择分类" ref={menuPanelRef}>
          {visibleChips
            .filter((c) => c.key !== 'picks')
            .map((c) => (
              <button
                key={c.key}
                type="button"
                role="option"
                aria-selected={cat === c.key}
                className={`cat-drop-item${cat === c.key ? ' active' : ''}`}
                onClick={() => {
                  setCatMenuOpen(false)
                  if (c.key !== cat) setCat(c.key)
                }}
              >
                <span>{c.label}</span>
              </button>
            ))}
        </div>
      ) : null}
      <div className={`cat-tools${isIp(cat) || cat === 'picks' || !showSort ? ' is-empty' : ''}`}>
        {isIp(cat) ? null : (
          <>
            {showSort ? (
              <>
                <span className="cat-sort-label">排序</span>
                <div className="seg seg-sm" role="group" aria-label="排序方式">
                  {SORTS.map((s) => (
                    <button
                      key={s.key}
                      type="button"
                      title={s.tip}
                      className={sort === s.key ? 'on' : ''}
                      onClick={() => {
                        setSort(s.key)
                        localStorage.setItem(SORT_KEY, s.key)
                      }}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </>
            ) : null}
            {items.length ? (
              <span className="cat-count">
                {sort === 'rating' ? `${items.length} 部 · 已评分 ${ratedCount}` : `${items.length} 部`}
              </span>
            ) : null}
          </>
        )}
      </div>
    </div>
  )

  return (
    <div
      className={`page page-cat${isIp(cat) ? ' page-ip is-ip' : ''}`}
      onPointerDownCapture={onCatPointerDown}
      onPointerMoveCapture={onCatPointerMove}
      onPointerUpCapture={(e) => finishCatSwipe(e, false)}
      onPointerCancelCapture={(e) => finishCatSwipe(e, true)}
      onClickCapture={(e) => {
        if (suppressSwipeClick.current) {
          e.preventDefault()
          e.stopPropagation()
          suppressSwipeClick.current = false
        }
      }}
    >
      {barHost ? createPortal(catBar, barHost) : null}

      {ipOn && showIp ? (
        <div className="ip-panes">
          {(['marvel', 'dc'] as const).map((k) => (
            <div key={k} className={`ip-pane${cat === k ? '' : ' off'}`} aria-hidden={cat !== k}>
              <IpCategory owner={k} />
            </div>
          ))}
        </div>
      ) : null}

      {cat === 'picks' ? (
        <section className="picks-page" aria-label="精选好片">
          {showHero && mix.length ? <TodayHero list={mix} cat="picks" eyebrow={HERO_EYEBROW.picks} /> : null}
          {showHero ? <HomeShowcase /> : null}
          {mix.length ? (
            <div className={`home-grid cat-grid${homeCols ? ` cols-${homeCols}` : ''}`}>
              {mix.map((vod, i) => (
                <VodCard key={`mix-${vod.siteId}-${vod.vodId}`} vod={vod} eager={i < Math.max(9, homeCols * 2)} />
              ))}
            </div>
          ) : mixLoading ? (
            <div className={`home-grid cat-grid${homeCols ? ` cols-${homeCols}` : ''}`}>
              {Array.from({ length: 12 }, (_, i) => (
                <div className="vod-card" key={`mx${i}`}>
                  <span className="skeleton sk-poster" />
                  <div className="vod-card-body">
                    <span className="skeleton sk-line" />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="cat-empty">
              <Icon name="star" size={24} />
              <p>{mixErr || '没抽到能播的名作，点右上角「换一部」'}</p>
              <button type="button" className="btn btn-sm" onClick={() => setMixSalt((n) => n + 1)}>
                <Icon name="refresh" size={13} /> 换一部
              </button>
            </div>
          )}
        </section>
      ) : null}

      {!isIp(cat) && cat !== 'picks' && showHero && HERO_TABS.has(cat) && heroList.length ? (
        <TodayHero
          key={`hero-${cat}`}
          list={heroList}
          cat={cat}
          eyebrow={HERO_EYEBROW[cat] ?? '今日精选'}
        />
      ) : null}

      {!isIp(cat) && cat !== 'picks' && items.length ? (
        <div className={`home-grid cat-grid${homeCols ? ` cols-${homeCols}` : ''}`}>
          {shown.map((vod, i) => (
            <VodCard key={`${vod.siteId}-${vod.vodId}`} vod={vod} eager={i < Math.max(9, homeCols * 2)} />
          ))}
        </div>
      ) : null}

      {!isIp(cat) && cat !== 'picks' && !items.length && loading ? (
        <div className={`home-grid cat-grid${homeCols ? ` cols-${homeCols}` : ''}`}>
          {Array.from({ length: 12 }, (_, i) => (
            <div className="vod-card" key={i}>
              <span className="skeleton sk-poster" />
              <div className="vod-card-body">
                <span className="skeleton sk-line" />
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {!isIp(cat) && cat !== 'picks' && err ? (
        <div className="cat-empty">
          <Icon name="folder" size={24} />
          <p>{err}</p>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void load(cat as SiteCatKey, 0, true)}
          >
            <Icon name="refresh" size={13} /> 重试
          </button>
        </div>
      ) : null}

      {isIp(cat) || cat === 'picks' ? null : (
        <>
          <div className="cat-foot">
            {loading && items.length ? <span className="spin" /> : null}
            {!loading && items.length && !hasMore ? <span>到底了</span> : null}
          </div>
          <div ref={sentinel} style={{ height: 1 }} />
        </>
      )}
    </div>
  )
}
