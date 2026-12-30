import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { CatKey, RatingHint, SiteCatKey, Vod } from '@shared/types'
import { VodCard } from '@/components/VodCard'
import { TodayHero } from '@/components/TodayHero'
import { HomeShowcase } from '@/components/HomeShowcase'
import { CategoryRankings } from '@/components/CategoryRankings'
import { Icon } from '@/components/Icon'
import { primeRatings, useStore } from '@/store'
import { metaKeyOf } from '@/lib/rating'
import { useLayout } from '@/lib/layout'
import { inSystemGestureZone } from '@/lib/gestures'
import marvelLogo from '@/assets/marvel-logo.svg'
import dcLogo from '@/assets/dc-logo.svg'
import {
  EMPTY_CAT_FILTER,
  REGION_FILTER_OPTIONS,
  YEAR_FILTER_OPTIONS,
  catFilterActive,
  catFilterCount,
  catFilterSummary,
  genreFilterOptions,
  isFilterCat
} from '@shared/catfilter'
import type { CatFilter } from '@shared/catfilter'
import { K4_SORT_OPTIONS } from '@shared/k4'
import type { K4Sort } from '@shared/k4'
import { curatedRank } from '@shared/curated'
import { rankingDefsForCat } from '@shared/ranking'

const IpCategory = lazy(() => import('./IpCategory').then((m) => ({ default: m.IpCategory })))

type TabKey = CatKey | 'picks'

function IpLogo({ kind }: { kind: 'marvel' | 'dc' }): JSX.Element {
  return kind === 'marvel' ? (
    <img className="chip-ip-mark" src={marvelLogo} alt="" />
  ) : (
    <span className="chip-ip-dc">
      <img src={dcLogo} alt="" />
    </span>
  )
}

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

const SESSION_SEED = Math.floor(Math.random() * 2 ** 31)

function hashKey(str: string, seed: number): number {
  let h = (seed ^ 0x811c9dc5) >>> 0
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h
}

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
  const layout = useLayout()
  const isTabletLayout = layout.effective === 'tablet'
  // 每次打开软件都默认进「精选好片」，不再沿用上次点过的分类
  const [cat, setCat] = useState<TabKey>('picks')
  const filterCat = isFilterCat(cat) ? cat : null
  const [filter, setFilter] = useState<CatFilter>(() => ({ ...EMPTY_CAT_FILTER }))
  const [filterOpen, setFilterOpen] = useState(false)
  const filterRef = useRef<CatFilter>({ ...EMPTY_CAT_FILTER })
  // 4K 过滤开关：开启时当前分类只显示 4K 片源
  const [only4k, setOnly4k] = useState(false)
  const only4kRef = useRef(false)
  // 分类时间排序：默认混合 / 最新（年份、更新时间从新到旧）
  const [catSort, setCatSort] = useState<K4Sort>('default')
  const catSortRef = useRef<K4Sort>('default')
  const filterWrapRef = useRef<HTMLDivElement>(null)
  const filterCount = filterCat ? catFilterCount(filter) : 0
  const filterOn = !!filterCat && catFilterActive(filter)
  const filterSummary = filterCat ? catFilterSummary(filterCat, filter) : []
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
    const onBack = (e: Event): void => {
      e.preventDefault()
      setCatMenuOpen(false)
    }
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey)
    window.addEventListener('mx:back', onBack)
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mx:back', onBack)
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
  // 首次进入对应片池才挂载；访问过的仍保持常驻，来回切换不重置视图和封面。
  const [visitedIp, setVisitedIp] = useState<('marvel' | 'dc')[]>([])
  useEffect(() => {
    if (isIp(cat)) setVisitedIp((prev) => (prev.includes(cat) ? prev : [...prev, cat]))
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
    const activeFilter: Partial<CatFilter> | undefined = (() => {
      if (!isFilterCat(target)) return undefined
      const hasCatFilter = catFilterActive(filterRef.current)
      const k4 = only4kRef.current
      const sort = catSortRef.current
      if (!k4 && !hasCatFilter && sort === 'default') return undefined
      const base: CatFilter = hasCatFilter
        ? { ...EMPTY_CAT_FILTER, ...filterRef.current }
        : { ...EMPTY_CAT_FILTER }
      if (k4) base.only4k = true
      if (sort !== 'default') base.k4sort = sort
      return base
    })()
    const filtered = !!activeFilter
    let hadShown = false
    // 首屏有内存/本地缓存：先把图铺上，再静默刷新第一页（筛选结果不进普通分类缓存）
    if (reset && !filtered) {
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
    const acceptPartial = reset && next === 0 && !hadShown && !filtered
    try {
      const res = await window.api.categoryFeed(
        target,
        next,
        (part) => {
          if (seq !== seqRef.current || !acceptPartial) return
          if (!part.items.length) return
          setItems(part.items)
          hasMoreRef.current = part.hasMore
          setHasMore(part.hasMore)
          FEED_CACHE.set(target, { items: part.items, hasMore: part.hasMore, at: Date.now() })
        },
        activeFilter
      )
      if (seq !== seqRef.current) return
      if (reset && !res.items.length) {
        if (hadShown) {
          // 这轮没抓到新数据，别把已经铺好的缓存片单清空
          setErr('这次没抓到新片，先显示上次的片单')
          return
        }
        setErr(filtered ? '没有符合筛选条件的影片，换个条件或清空筛选试试' : '这个分类暂时没抓到片，换个分类试试')
        return
      }
      if (reset && !filtered && res.items.length) {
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
    filterRef.current = { ...EMPTY_CAT_FILTER }
    setFilter({ ...EMPTY_CAT_FILTER })
    setFilterOpen(false)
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
    const optionFiltered =
      isFilterCat(cat) && (only4kRef.current || catSortRef.current !== 'default')
    const hit = optionFiltered ? undefined : FEED_CACHE.get(cat)
    const fresh = hit && Date.now() - hit.at < FEED_TTL && hit.items.length > 0
    setItems(fresh ? hit.items : [])
    setHasMore(fresh ? hit.hasMore : true)
    setErr('')
    void load(cat, 0, true)
  }, [cat, load, ultraLite])

  /** 当前分类筛选/4K/排序变化后，清掉列表重新拉第一页并回到顶部 */
  const reloadList = (): void => {
    setErr('')
    setItems([])
    setHasMore(true)
    setLoading(true)
    pageRef.current = 0
    hasMoreRef.current = true
    const box = document.querySelector('.app-content')
    if (box) box.scrollTop = 0
    void load(cat as SiteCatKey, 0, true)
  }

  const applyFilter = (patch: Partial<CatFilter>): void => {
    const next: CatFilter = { ...filterRef.current, ...patch }
    if (
      next.year === filterRef.current.year &&
      next.region === filterRef.current.region &&
      next.genre === filterRef.current.genre
    ) {
      return
    }
    filterRef.current = next
    setFilter(next)
    if (!isFilterCat(cat)) return
    reloadList()
  }

  const resetFilter = (): void => {
    applyFilter({ ...EMPTY_CAT_FILTER })
  }

  const applySort = (sort: K4Sort): void => {
    if (sort === catSortRef.current) return
    catSortRef.current = sort
    setCatSort(sort)
    if (isFilterCat(cat)) reloadList()
  }

  const applyOnly4k = (next: boolean): void => {
    if (next === only4kRef.current) return
    only4kRef.current = next
    setOnly4k(next)
    if (isIp(cat)) return
    if (cat === 'picks') {
      setMix([])
      setMixErr('')
      return
    }
    if (isFilterCat(cat)) reloadList()
  }

  useEffect(() => {
    if (!filterOpen) return
    const onDown = (e: PointerEvent): void => {
      const wrap = filterWrapRef.current
      if (wrap && e.target instanceof Node && !wrap.contains(e.target)) setFilterOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setFilterOpen(false)
    }
    const onBack = (e: Event): void => {
      e.preventDefault()
      setFilterOpen(false)
    }
    document.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey)
    window.addEventListener('mx:back', onBack)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mx:back', onBack)
    }
  }, [filterOpen])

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
      .curatedMix(ultraLite ? 6 : MIX_N, mixSalt, apply, only4k)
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
  }, [cat, mixSalt, ultraLite, only4k])

  // 片单到手先把已缓存的豆瓣/番茄角标一次点亮（只读内存，秒回）
  useEffect(() => {
    if (!items.length) return
    void primeRatings(items.map((v) => ({ name: v.name, year: v.year ?? '', sub: v.sub ?? '' })))
  }, [items])

  // 首屏 eager 卡片直接走 Poster 的统一图片队列，不再在这里重复预取一批封面抢带宽。

  /* 固定推荐排序：前 72 条按口碑片单与评分分档，同档按评分/会话种子排；之后保持原序不跳动 */
  const shown = useMemo(() => {
    // 「最新」排序结果就是最终顺序：不能再按评分/种子打散，否则刚排好的年份顺序会被搅乱
    if (isFilterCat(cat) && catSort === 'newest') return items
    const HEAD = 72
    const head = items.slice(0, HEAD)
    const tail = items.slice(HEAD)
    const arr = head.map((v, i) => {
      const s = scoreOf(v, ratings)
      const cr = curatedRank(v.name)
      if (cr >= 0) return { v, tier: -1, s: 10, k: cr }
      const tier = s < 0 ? 3 : s >= 7.5 ? 0 : s >= 6.5 ? 1 : 2
      return { v, tier, s, k: hashKey(`${v.siteId}-${v.vodId}`, SESSION_SEED + i) }
    })
    arr.sort((a, b) => (a.tier !== b.tier ? a.tier - b.tier : b.s !== a.s ? b.s - a.s : a.k - b.k))
    return [...arr.map((x) => x.v), ...tail]
  }, [items, ratings, cat, catSort])

  /* 各分类独立的每日精选片池：按名字去重后的前 36 部，Hero 内部再抽取 5 部 */
  const heroList = useMemo(() => {
    if (isIp(cat) || cat === 'picks' || filterOn || only4k || catSort === 'newest') return []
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
  }, [cat, items, filterOn, only4k, catSort])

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
    if (isIp(cat)) return
    if (e.pointerType === 'mouse' || !e.isPrimary) return
    if (inSystemGestureZone(e.clientX, e.clientY)) return
    const t = e.target as Element | null
    if (
      t?.closest(
        '#catbar-host, .cat-bar, .chip-row, .today-hero, .today-dock, .today-resume, .today-minis, .disc-sheet-mask, .sidebar, .topbar, .seg, .switch, .cf-wrap, .cf-pop, input, textarea, select, .ip-bar, .ipc-tools, .ipc-unis, .ipc-actions, .ipc-track, .ipc-track-inner, .ipc-card'
      )
    )
      return
    // 榜单拼图里右侧/周围的普通影片卡也允许横向滑动切分类；
    // 大卡本体、迷你海报横滑条和卡片之间空白仍交给各自滚动/点击处理。
    if (!t?.closest('.vod-card') && t?.closest('.home-showcase')) return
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
    if (cancelled || s.axis !== 'h' || isIp(cat)) return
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
    <div
      className={`cat-bar${isIp(cat) ? ' is-ipbar' : ''}${filterCat && isTabletLayout ? ' cat-bar-flow' : ''}`}
      ref={barRef}
    >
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
            .map((c) => {
              const active = cat === c.key
              if (c.key === 'marvel' || c.key === 'dc') {
                const title = c.key === 'marvel' ? '漫威宇宙' : 'DC宇宙'
                return (
                  <button
                    key={c.key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    title={title}
                    aria-label={title}
                    className={`chip-ip is-${c.key}${active ? ' active' : ''}`}
                    onClick={() => {
                      setCatMenuOpen(false)
                      if (c.key !== cat) setCat(c.key)
                    }}
                  >
                    <IpLogo kind={c.key} />
                  </button>
                )
              }
              return (
                <button
                  key={c.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`chip${active ? ' active' : ''}`}
                  onClick={() => {
                    setCatMenuOpen(false)
                    if (c.key !== cat) setCat(c.key)
                  }}
                >
                  {c.label}
                </button>
              )
            })}
          {filterCat && isTabletLayout ? (
            <div className="chip-sort" role="group" aria-label="排序">
              {K4_SORT_OPTIONS.filter((opt) => opt.key === 'newest').map((opt) => {
                const on = catSort === opt.key
                return (
                  <button
                    key={opt.key}
                    type="button"
                    className={`chip-sort-btn${on ? ' on' : ''}`}
                    aria-pressed={on}
                    title={on ? '已按最新排序，再点一下恢复默认混合排序' : opt.title}
                    onClick={() => applySort(on ? 'default' : opt.key)}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>
          ) : null}
        </div>
        {cat === 'picks' ? (
          <span className="chip-extra" role="group" aria-label="精选好片操作">
            {mix.length ? <span className="cat-count">{only4k ? `4K · ${mix.length} 部` : `${mix.length} 部`}</span> : null}
            {isTabletLayout ? (
              <button
                type="button"
                className={`btn btn-sm cf-btn cf-4k${only4k ? ' has-on' : ''}`}
                aria-pressed={only4k}
                title={
                  only4k
                    ? '4K 过滤已开启：当前分类只显示 4K 片源，再点一下关闭恢复全部片源'
                    : '4K 过滤：打开后当前分类只从 4K 片源挑片'
                }
                onClick={() => applyOnly4k(!only4k)}
              >
                4K
              </button>
            ) : null}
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
            .map((c) => {
              const active = cat === c.key
              if (c.key === 'marvel' || c.key === 'dc') {
                const title = c.key === 'marvel' ? '漫威宇宙' : 'DC宇宙'
                return (
                  <button
                    key={c.key}
                    type="button"
                    role="option"
                    aria-selected={active}
                    aria-label={title}
                    title={title}
                    className={`cat-drop-item cat-drop-ip is-${c.key}${active ? ' active' : ''}`}
                    onClick={() => {
                      setCatMenuOpen(false)
                      if (c.key !== cat) setCat(c.key)
                    }}
                  >
                    <IpLogo kind={c.key} />
                  </button>
                )
              }
              return (
                <button
                  key={c.key}
                  type="button"
                  role="option"
                  aria-selected={active}
                  className={`cat-drop-item${active ? ' active' : ''}`}
                  onClick={() => {
                    setCatMenuOpen(false)
                    if (c.key !== cat) setCat(c.key)
                  }}
                >
                  <span>{c.label}</span>
                </button>
              )
            })}
        </div>
      ) : null}
      <div className={`${isIp(cat) ? 'cat-tools ip-cat-tools' : `cat-tools${cat === 'picks' ? ' is-empty' : ''}`}`}>
        {isIp(cat) ? (
          <div id="ip-catbar-slot" className="ip-catbar-slot" />
        ) : cat !== 'picks' ? (
          <>
            {items.length ? (
              <span className="cat-count">
                {filterCat && catSort === 'newest'
                  ? `最新 · ${items.length}${hasMore ? '+' : ''} 部`
                  : filterOn || only4k
                    ? `已筛选 · ${items.length}${hasMore ? '+' : ''} 部`
                    : `${items.length} 部`}
              </span>
            ) : null}
            {filterCat ? (
              <div className="cf-wrap" ref={filterWrapRef}>
                <button
                  type="button"
                  className={`btn btn-sm cf-btn${filterCount ? ' has-on' : ''}`}
                  title={filterCount ? `筛选：${filterSummary.join(' / ')}` : '筛选年份、地区、类型'}
                  aria-haspopup="dialog"
                  aria-expanded={filterOpen}
                  onClick={() => setFilterOpen((v) => !v)}
                >
                  <Icon name="filter" size={12} /> 筛选
                  {filterCount ? <span className="cf-badge">{filterCount}</span> : null}
                </button>
                {filterOpen ? (
                  <div className="cf-pop" role="dialog" aria-label="筛选条件">
                    <div className="cf-head">
                      <span className="cf-title">筛选</span>
                      <span className="cf-sub">{filterCount ? `已选 ${filterCount} 项` : '单选条件，可同时组合'}</span>
                      <button type="button" className="cf-reset" disabled={!filterCount} onClick={resetFilter}>
                        清空
                      </button>
                      <button
                        type="button"
                        className="cf-close"
                        aria-label="关闭筛选"
                        onClick={() => setFilterOpen(false)}
                      >
                        <Icon name="close" size={13} />
                      </button>
                    </div>
                    {(
                      [
                        { key: 'year' as const, label: '年份', options: YEAR_FILTER_OPTIONS },
                        { key: 'region' as const, label: '地区', options: REGION_FILTER_OPTIONS },
                        { key: 'genre' as const, label: '类型', options: genreFilterOptions(filterCat) }
                      ] as const
                    ).map((row) => (
                      <div className="cf-row" key={row.key}>
                        <span className="cf-label">{row.label}</span>
                        <div className="cf-opts">
                          {row.options.map((opt) => (
                            <button
                              key={opt.value}
                              type="button"
                              className={`cf-opt${filter[row.key] === opt.value ? ' on' : ''}`}
                              onClick={() => applyFilter({ [row.key]: opt.value } as Partial<CatFilter>)}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
            {isTabletLayout ? (
              <button
                type="button"
                className={`btn btn-sm cf-btn cf-4k${only4k ? ' has-on' : ''}`}
                aria-pressed={only4k}
                title={
                  only4k
                    ? '4K 过滤已开启：当前分类只显示 4K 片源，再点一下关闭恢复全部片源'
                    : '4K 过滤：打开后当前分类只从 4K 片源挑片'
                }
                onClick={() => applyOnly4k(!only4k)}
              >
                4K
              </button>
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  )

  const picksGridClass = `home-grid cat-grid${homeCols ? ` cols-${homeCols}` : ''}`
  const picksMixNodes = mix.length ? (
    mix.map((vod, i) => (
      <VodCard key={`mix-${vod.siteId}-${vod.vodId}`} vod={vod} eager={i < Math.max(9, homeCols * 2)} />
    ))
  ) : mixLoading ? (
    Array.from({ length: 12 }, (_, i) => (
      <div className="vod-card" key={`mx${i}`}>
        <span className="skeleton sk-poster" />
        <div className="vod-card-body">
          <span className="skeleton sk-line" />
        </div>
      </div>
    ))
  ) : (
    <div className="cat-empty">
      <Icon name="star" size={24} />
      <p>{mixErr || '没抽到能播的名作，点右上角「换一部」'}</p>
      <button type="button" className="btn btn-sm" onClick={() => setMixSalt((n) => n + 1)}>
        <Icon name="refresh" size={13} /> 换一部
      </button>
    </div>
  )

  const catGridClass = `home-grid cat-grid${homeCols ? ` cols-${homeCols}` : ''}`
  const hasCatRankings = !isIp(cat) && cat !== 'picks' && rankingDefsForCat(cat).length > 0
  const showRankings = !filterOn && !only4k && !(filterCat && catSort === 'newest')
  const rankMosaic = hasCatRankings && isTabletLayout && showRankings
  const catVodNodes = shown.length ? (
    shown.map((vod, i) => (
      <VodCard key={`${vod.siteId}-${vod.vodId}`} vod={vod} eager={i < Math.max(9, homeCols * 2)} />
    ))
  ) : !items.length && loading ? (
    Array.from({ length: 12 }, (_, i) => (
      <div className="vod-card" key={i}>
        <span className="skeleton sk-poster" />
        <div className="vod-card-body">
          <span className="skeleton sk-line" />
        </div>
      </div>
    ))
  ) : null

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

      {showIp && (visitedIp.length > 0 || isIp(cat)) ? (
        <div className="ip-panes">
          {(['marvel', 'dc'] as const)
            .filter((k) => cat === k || visitedIp.includes(k))
            .map((k) => (
              <div key={k} className={`ip-pane${cat === k ? '' : ' off'}`} aria-hidden={cat !== k}>
                <Suspense fallback={<div className="cat-empty" role="status">正在加载片单…</div>}>
                  <IpCategory owner={k} active={cat === k} barReady={!!barHost} />
                </Suspense>
              </div>
            ))}
        </div>
      ) : null}

      {cat === 'picks' ? (
        <section className="picks-page" aria-label="精选好片">
          {showHero && mix.length ? <TodayHero list={mix} cat="picks" eyebrow={HERO_EYEBROW.picks} /> : null}
          {showHero && isTabletLayout ? (
            <HomeShowcase>{picksMixNodes}</HomeShowcase>
          ) : (
            <>
              {showHero ? <HomeShowcase /> : null}
              {mix.length || mixLoading ? <div className={picksGridClass}>{picksMixNodes}</div> : picksMixNodes}
            </>
          )}
        </section>
      ) : null}

      {!isIp(cat) && cat !== 'picks' && !filterOn && !only4k && catSort === 'default' && showHero && HERO_TABS.has(cat) && heroList.length ? (
        <TodayHero
          key={`hero-${cat}`}
          list={heroList}
          cat={cat}
          eyebrow={HERO_EYEBROW[cat] ?? '今日精选'}
        />
      ) : null}

      {!isIp(cat) && cat !== 'picks' && showRankings ? (
        <CategoryRankings cat={cat} items={items} mosaic={rankMosaic}>
          {rankMosaic ? catVodNodes : null}
        </CategoryRankings>
      ) : null}

      {!isIp(cat) && cat !== 'picks' && items.length && !rankMosaic ? (
        <div className={catGridClass}>{catVodNodes}</div>
      ) : null}

      {!isIp(cat) && cat !== 'picks' && !items.length && loading && !rankMosaic ? (
        <div className={catGridClass}>{catVodNodes}</div>
      ) : null}

      {!isIp(cat) && cat !== 'picks' && err ? (
        <div className="cat-empty">
          <Icon name="folder" size={24} />
          <p>{err}</p>
          {filterOn || only4k || (filterCat && catSort === 'newest') ? (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                if (only4kRef.current) applyOnly4k(false)
                else if (catSortRef.current === 'newest' && !filterOn) applySort('default')
                else resetFilter()
              }}
            >
              <Icon name="close" size={13} />
              {only4k
                ? '关闭 4K 过滤'
                : catSort === 'newest' && !filterOn
                  ? '恢复默认排序'
                  : '清空筛选'}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void load(cat as SiteCatKey, 0, true)}
            >
              <Icon name="refresh" size={13} /> 重试
            </button>
          )}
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
