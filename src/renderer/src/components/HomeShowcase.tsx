import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import type { CatKey, Vod } from '@shared/types'
import type { RankingEntry } from '@shared/ranking'
import { Icon } from '@/components/Icon'
import { Poster } from '@/components/Poster'
import { CardBackdrop } from '@/components/CardBackdrop'
import { useLongPress } from '@/components/DoubanMarkMenu'
import { useLayout } from '@/lib/layout'
import { metaKeyOf } from '@/lib/rating'
import { primeRatings, useStore } from '@/store'

const CACHE_KEY = 'moviesmx.homeShowcase.v1'
const CACHE_TTL = 10 * 60 * 1000
const FEED_KEYS: CatKey[] = ['movie', 'tv', 'show', 'doc']

interface ShowcaseCache {
  at: number
  feeds: Partial<Record<CatKey, Vod[]>>
}

function cleanFeeds(raw: unknown): Partial<Record<CatKey, Vod[]>> {
  const out: Partial<Record<CatKey, Vod[]>> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const key of FEED_KEYS) {
    const list = (raw as Record<string, unknown>)[key]
    if (Array.isArray(list) && list.length > 0) out[key] = list as Vod[]
  }
  return out
}

function readCache(): ShowcaseCache | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return null
    const data = JSON.parse(raw) as ShowcaseCache
    if (!data || typeof data.at !== 'number' || !data.feeds) return null
    return { at: data.at, feeds: cleanFeeds(data.feeds) }
  } catch {
    return null
  }
}

function cacheFresh(c: ShowcaseCache | null, keys: CatKey[] = FEED_KEYS): boolean {
  return Boolean(
    c &&
      Date.now() - c.at < CACHE_TTL &&
      keys.every((k) => Array.isArray(c.feeds[k]) && (c.feeds[k] as Vod[]).length > 0)
  )
}

function normName(s: string): string {
  return String(s ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
}

function yearNum(v: Vod): number {
  const m = String(v.year ?? '').match(/\d{4}/)
  return m ? Number(m[0]) : 0
}

function uniqueVods(items: Vod[]): Vod[] {
  const seen = new Set<string>()
  const out: Vod[] = []
  for (const v of items) {
    if (!v || !v.name || !v.siteId || !v.vodId) continue
    const k = normName(v.name)
    if (seen.has(k)) continue
    seen.add(k)
    out.push(v)
  }
  return out
}

function sortLatest(items: Vod[]): Vod[] {
  return items
    .map((v, i) => ({ v, i }))
    .sort((a, b) => yearNum(b.v) - yearNum(a.v) || a.i - b.i)
    .map((x) => x.v)
}

function pickDeterministic<T>(list: T[], count: number, seed: number): T[] {
  const pool = list.slice(0, Math.max(count, 30))
  if (pool.length <= count) return pool
  let s = seed % 2147483647
  if (s <= 0) s += 2147483646
  const rnd = (): number => {
    s = (s * 16807) % 2147483647
    return (s - 1) / 2147483646
  }
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    const t = pool[i]
    pool[i] = pool[j]
    pool[j] = t
  }
  return pool.slice(0, count)
}

interface CardDef {
  id: string
  title: string
  sub: string
  tone: string
  feed: CatKey
  mode: 'latest' | 'rated' | 'ranking'
}

const CARDS: CardDef[] = [
  { id: 'hot-movie', title: '近期热门电影', sub: '热门新片 · 近期热度', tone: 'blue', feed: 'movie', mode: 'latest' },
  { id: 'hot-tv', title: '近期热门剧集', sub: '热门剧集 · 近期热度', tone: 'violet', feed: 'tv', mode: 'latest' },
  { id: 'bangumi-hot', title: 'Bangumi 热门排行', sub: '近一年热度 · 番剧榜', tone: 'rose', feed: 'anime', mode: 'ranking' },
  { id: 'doc-pick', title: '纪录片精选', sub: '高分纪录片', tone: 'green', feed: 'doc', mode: 'rated' }
]

/** 首页大卡统一展示项：既可来自站内片源，也可来自 Bangumi 等外部榜单 */
interface ShowItem {
  key: string
  name: string
  pic: string
  year: string
  typeName: string
  vod?: Vod
  scoreText?: string
}

function itemFromVod(v: Vod): ShowItem {
  return {
    key: `${v.siteId}-${v.vodId}`,
    name: v.name,
    pic: v.pic,
    year: String(v.year ?? ''),
    typeName: String(v.typeName || v.remarks || ''),
    vod: v
  }
}

function itemFromRank(e: RankingEntry, vod?: Vod): ShowItem {
  const score = Number(e.score) || 0
  return {
    key: vod ? `${vod.siteId}-${vod.vodId}` : `rank:${e.rank}:${e.title}`,
    name: vod?.name || e.title,
    pic: vod?.pic || e.cover || '',
    year: String(vod?.year || e.year || ''),
    typeName: String(e.subtitle || vod?.typeName || vod?.remarks || ''),
    vod,
    scoreText: score > 0 ? `Bangumi ${score.toFixed(1)}` : undefined
  }
}

function MiniCard({ v, eager, onOpen }: { v: ShowItem; eager: boolean; onOpen: () => void }): JSX.Element {
  const press = useLongPress({
    name: v.name,
    year: v.year,
    doubanId: (v.vod as (Vod & { doubanId?: string }) | undefined)?.doubanId
  })
  return (
    <button type="button" className="disc-mini" title={v.name} {...press} onClick={onOpen}>
      <Poster
        className="disc-mini-poster"
        src={v.pic}
        name={v.name}
        year={v.year}
        siteId={v.vod?.siteId}
        vodId={v.vod?.vodId}
        noBadge
        eager={eager}
      />
      <span className="disc-mini-name">{v.name}</span>
      {String(v.year ?? '').trim() ? <span className="disc-mini-year">{String(v.year).trim()}</span> : null}
    </button>
  )
}

function PreviewRow({ v, score, onOpen }: { v: ShowItem; score: number; onOpen: () => void }): JSX.Element {
  const press = useLongPress({
    name: v.name,
    year: v.year,
    doubanId: (v.vod as (Vod & { doubanId?: string }) | undefined)?.doubanId
  })
  return (
    <button type="button" className="disc-row" {...press} onClick={onOpen}>
      <Poster
        className="disc-thumb"
        src={v.pic}
        name={v.name}
        year={v.year}
        siteId={v.vod?.siteId}
        vodId={v.vod?.vodId}
        noBadge
        eager={false}
      />
      <span className="disc-row-text">
        <span className="disc-row-name">{v.name}</span>
        <span className="disc-row-meta">{[v.year, v.typeName].filter(Boolean).join(' · ') || '影片'}</span>
      </span>
      {v.scoreText ? (
        <span className="disc-score">{v.scoreText}</span>
      ) : score > 0 ? (
        <span className="disc-score">
          <Icon name="star" size={10} /> {score.toFixed(1)}
        </span>
      ) : null}
    </button>
  )
}

function RankRow({
  v,
  index,
  score,
  onOpen
}: {
  v: ShowItem
  index: number
  score: number
  onOpen: () => void
}): JSX.Element {
  const press = useLongPress({
    name: v.name,
    year: v.year,
    doubanId: (v.vod as (Vod & { doubanId?: string }) | undefined)?.doubanId
  })
  return (
    <button type="button" className="disc-rank-row" {...press} onClick={onOpen}>
      <span className={`disc-rank-no${index < 3 ? ' top' : ''}`}>{index + 1}</span>
      <Poster
        className="disc-rank-thumb"
        src={v.pic}
        name={v.name}
        year={v.year}
        siteId={v.vod?.siteId}
        vodId={v.vod?.vodId}
        noBadge
        eager={index < 10}
      />
      <span className="disc-row-text">
        <span className="disc-row-name">{v.name}</span>
        <span className="disc-row-meta">{[v.year, v.typeName].filter(Boolean).join(' · ') || '暂无年份'}</span>
      </span>
      <span className={`disc-rank-score${v.scoreText || score > 0 ? '' : ' muted'}`}>
        {v.scoreText || (score > 0 ? `豆瓣 ${score.toFixed(1)}` : '评分加载中')}
      </span>
    </button>
  )
}

function PosterCard({
  v,
  index,
  score,
  onOpen
}: {
  v: ShowItem
  index: number
  score: number
  onOpen: () => void
}): JSX.Element {
  const press = useLongPress({
    name: v.name,
    year: v.year,
    doubanId: (v.vod as (Vod & { doubanId?: string }) | undefined)?.doubanId
  })
  const meta = [v.typeName, v.year].filter(Boolean).join(' · ') || '暂无年份'
  return (
    <button type="button" className="disc-poster-card" {...press} onClick={onOpen}>
      <span className="disc-poster-pic">
        <span className={`disc-poster-no${index < 3 ? ' top' : ''}`}>{index + 1}</span>
        <Poster
          src={v.pic}
          name={v.name}
          year={v.year}
          siteId={v.vod?.siteId}
          vodId={v.vod?.vodId}
          noBadge
          eager={index < 18}
        />
      </span>
      <span className="disc-poster-name">{v.name}</span>
      <span className="disc-poster-meta">{meta}</span>
      <span className={`disc-poster-score${v.scoreText || score > 0 ? '' : ' muted'}`}>
        {v.scoreText || (score > 0 ? `豆瓣 ${score.toFixed(1)}` : '评分加载中')}
      </span>
    </button>
  )
}

interface CardView {
  def: CardDef
  all: ShowItem[]
  preview: ShowItem[]
  /** 手机端大卡上方的悬浮迷你海报队列 */
  mini: ShowItem[]
  previewScores: Record<string, number>
}

/**
 * 首页推荐大卡片（4 张，顺序固定）：
 * - 近期热门电影 / 近期热门剧集 / Bangumi 热门排行 / 纪录片精选；
 * - 每张随机展示 3 部，右上角「全部」展开完整排名列表；
 * - 首屏分类数据本地缓存 10 分钟，避免每次回首页都重抓。
 */
export function HomeShowcase({ children }: { children?: ReactNode }): JSX.Element | null {
  const navigate = useNavigate()
  const ratings = useStore((s) => s.ratings)
  const lite = useStore((s) => Boolean(s.settings.liteMode || s.settings.ultraLite))
  const layout = useLayout()
  const isPhone = layout.effective === 'phone'
  /** 精简模式：卡片 6→2（只留近期新片/新剧），迷你海报 8→3，只请求用到的分类 */
  const visibleCards = useMemo(() => (lite ? CARDS.slice(0, 2) : CARDS), [lite])
  const activeFeeds = useMemo(
    () => Array.from(new Set(visibleCards.filter((c) => c.mode !== 'ranking').map((c) => c.feed))),
    [visibleCards]
  )
  const wideTablet = layout.effective === 'tablet' && layout.width >= 1100
  const miniCount = lite ? 3 : wideTablet ? 8 : layout.effective === 'tablet' || layout.width > layout.height ? 6 : 8
  const previewCount = lite ? 2 : 3
  const initialCache = useMemo(() => readCache(), [])
  const [feeds, setFeeds] = useState<Partial<Record<CatKey, Vod[]>>>(() => initialCache?.feeds ?? {})
  const feedsRef = useRef(feeds)
  feedsRef.current = feeds
  const [loading, setLoading] = useState<boolean>(() => !cacheFresh(initialCache, activeFeeds))
  const [stale, setStale] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)
  const [rankItems, setRankItems] = useState<ShowItem[]>([])
  const [rankLoading, setRankLoading] = useState(false)
  const [rankErr, setRankErr] = useState(false)
  const [openId, setOpenId] = useState<string>('')
  const [sheetView, setSheetView] = useState<'poster' | 'list'>(() => {
    try {
      return localStorage.getItem('moviesmx.discview') === 'list' ? 'list' : 'poster'
    } catch {
      return 'poster'
    }
  })
  const loadedAt = useRef<number>(initialCache?.at ?? 0)

  useEffect(() => {
    const cached = readCache()
    if (refreshTick === 0 && cacheFresh(cached, activeFeeds)) {
      setLoading(false)
      setStale(false)
      return
    }
    let alive = true
    let pending = activeFeeds.length
    let failed = false
    setLoading(true)
    setStale(false)
    const finish = (ok: boolean): void => {
      if (!alive) return
      if (!ok) failed = true
      pending -= 1
      if (pending > 0) return
      const latest = feedsRef.current
      const hasAny = activeFeeds.some((k) => (latest[k]?.length ?? 0) > 0)
      loadedAt.current = failed ? cached?.at ?? loadedAt.current : Date.now()
      setLoading(false)
      setStale(failed && hasAny)
    }
    const load = (key: CatKey, attempt: number): void => {
      void window.api.categoryFeed(key, 0)
        .then((feed) => {
          if (!alive) return
          const items = uniqueVods(feed?.items ?? [])
          if (items.length) {
            const next = { ...feedsRef.current, [key]: items }
            feedsRef.current = next
            setFeeds(next)
            finish(true)
          } else if (attempt < 2) {
            window.setTimeout(() => load(key, attempt + 1), 700 * (attempt + 1))
          } else {
            // 空结果绝不写进 feeds / 缓存：保留旧数据，等下一轮或用户点重试
            finish(false)
          }
        })
        .catch(() => {
          if (!alive) return
          if (attempt < 2) {
            window.setTimeout(() => load(key, attempt + 1), 700 * (attempt + 1))
          } else {
            finish(false)
          }
        })
    }
    for (const key of activeFeeds) load(key, 0)
    return () => {
      alive = false
    }
  }, [refreshTick, activeFeeds])

  /* 首页第 3 张卡：Bangumi 近一年热度榜，同时把前 12 条尽量匹配到站内可播片源 */
  useEffect(() => {
    if (!visibleCards.some((c) => c.mode === 'ranking')) {
      setRankItems([])
      setRankLoading(false)
      setRankErr(false)
      return
    }
    let alive = true
    setRankLoading(true)
    setRankErr(false)
    void window.api
      .ranking('bangumi_anime_recent', refreshTick > 0)
      .then(async (chart) => {
        if (!alive) return
        const entries = (chart?.items ?? []).slice(0, 30)
        // 先不挂 Bangumi 外链封面：lain.bgm.tv 连不上时会占住图片队列，等站内匹配结果回来直接上本地封面
        const base = entries.map((e) => itemFromRank({ ...e, cover: '' }))
        setRankItems(base)
        setRankLoading(false)
        const todo = entries.slice(0, 12)
        if (!todo.length) return
        try {
          const list = await window.api.rankingResolve(
            todo.map((e) => ({
              names: [e.title, e.originalTitle ?? '', ...(e.aliases ?? [])].filter(Boolean),
              year: e.year
            }))
          )
          if (!alive || !Array.isArray(list)) return
          setRankItems(
            base.map((item, i) => {
              const v = list[i]
              return v ? itemFromRank(entries[i], v) : item
            })
          )
        } catch {
          /* 匹配不到站内片源时保留首字占位，点击去搜索；不再拉 Bangumi 外链封面拖慢队列 */
        }
      })
      .catch(() => {
        if (!alive) return
        setRankItems([])
        setRankLoading(false)
        setRankErr(true)
      })
    return () => {
      alive = false
    }
  }, [visibleCards, refreshTick])

  /* 只把非空片单合并进缓存；整批成功才刷新时间戳，失败时保留旧 at，下次启动仍会重试 */
  useEffect(() => {
    if (loading) return
    const prev = readCache()
    const merged: Partial<Record<CatKey, Vod[]>> = { ...(prev?.feeds ?? {}) }
    let changed = false
    for (const key of FEED_KEYS) {
      const list = feeds[key]
      if (list && list.length) {
        merged[key] = list
        changed = true
      }
    }
    if (!changed) return
    const allReady = activeFeeds.every((k) => (merged[k]?.length ?? 0) > 0)
    const at = allReady && loadedAt.current ? loadedAt.current : prev?.at ?? loadedAt.current ?? Date.now()
    try {
      const payload: ShowcaseCache = { at, feeds: merged }
      localStorage.setItem(CACHE_KEY, JSON.stringify(payload))
    } catch {
      /* 缓存写失败不影响展示 */
    }
  }, [feeds, loading, activeFeeds])

  const day = Math.floor(Date.now() / 86400000)

  const views = useMemo<CardView[]>(() => {
    const normalized: Partial<Record<CatKey, Vod[]>> = {}
    for (const key of FEED_KEYS) normalized[key] = uniqueVods(feeds[key] ?? [])
    const latestByFeed: Partial<Record<CatKey, Vod[]>> = {}
    for (const key of FEED_KEYS) latestByFeed[key] = sortLatest(normalized[key] ?? [])

    const cardDefs = visibleCards
    return cardDefs.map((def, idx) => {
      let all: ShowItem[]
      if (def.mode === 'ranking') {
        all = rankItems
      } else if (def.mode === 'latest') {
        all = (latestByFeed[def.feed] ?? []).map(itemFromVod)
      } else {
        const raw = normalized[def.feed] ?? []
        const rated = raw
          .filter((v) => (ratings[metaKeyOf(v.name, v.year)]?.douban ?? 0) > 0)
          .sort((a, b) => {
            const d =
              (ratings[metaKeyOf(b.name, b.year)]?.douban ?? 0) -
              (ratings[metaKeyOf(a.name, a.year)]?.douban ?? 0)
            return d || yearNum(b) - yearNum(a)
          })
        all = (rated.length ? rated : latestByFeed[def.feed] ?? []).map(itemFromVod)
      }
      const preview = pickDeterministic(all, previewCount, day * 31 + idx * 97 + 7)
      // 榜单卡只从前 12 名里挑迷你海报：这 12 条都会做站内匹配，能尽快换成可播的本地封面
      const miniPool = def.mode === 'ranking' ? all.slice(0, 12) : all
      const mini = pickDeterministic(miniPool, miniCount, day * 53 + idx * 71 + 11)
      const scores: Record<string, number> = {}
      for (const v of preview) {
        if (v.scoreText) continue
        const score = ratings[metaKeyOf(v.name, v.year)]?.douban ?? 0
        if (score > 0) scores[v.key] = score
      }
      return { def, all, preview, mini, previewScores: scores }
    })
  }, [feeds, ratings, day, miniCount, previewCount, visibleCards, rankItems])

  /* 让可见的预览行和后端预热评分：有缓存角标立刻亮，没有的交给后台 */
  const primeList = useMemo(
    () =>
      views
        .flatMap((v) => v.preview)
        .slice(0, lite ? 10 : 18)
        .map((v) => ({ name: v.name, year: v.year ?? '' })),
    [views, lite]
  )
  useEffect(() => {
    if (primeList.length) void primeRatings(primeList)
  }, [primeList])

  const openView = openId ? views.find((v) => v.def.id === openId) ?? null : null

  /* 弹层打开时锁住底层滚动，并支持返回键 / 系统侧滑返回 / Esc 关闭 */
  useEffect(() => {
    if (!openId) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const close = (): void => setOpenId('')
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    const onBack = (e: Event): void => {
      e.preventDefault()
      close()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mx:back', onBack)
    return () => {
      document.body.style.overflow = prev
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mx:back', onBack)
    }
  }, [openId])

  const hasAnyFeed = FEED_KEYS.some((k) => (feeds[k]?.length ?? 0) > 0) || rankItems.length > 0
  const busy = loading || rankLoading
  const hasChildren = children != null
  if (!hasAnyFeed && busy) {
    if (!hasChildren) return null
    return (
      <section className="home-showcase" aria-label="热门榜单" aria-busy>
        <div className="home-showcase-grid is-mosaic is-rank-mosaic">{children}</div>
      </section>
    )
  }
  if (!hasAnyFeed) {
    return (
      <section className="home-showcase" aria-label="热门榜单">
        <div className="home-showcase-stale" role="status">
          <span>榜单片单暂时没有拉到，检查网络后重试</span>
          <button type="button" onClick={() => setRefreshTick((n) => n + 1)}>
            重试
          </button>
        </div>
        {hasChildren ? <div className="home-showcase-grid is-mosaic is-rank-mosaic">{children}</div> : null}
      </section>
    )
  }

  const openItem = (v: ShowItem): void => {
    if (v.vod) {
      navigate(`/detail/${encodeURIComponent(v.vod.siteId)}/${encodeURIComponent(v.vod.vodId)}`, {
        state: v.vod
      })
    } else {
      navigate(`/search?wd=${encodeURIComponent(v.name)}`)
    }
  }

  return (
    <>
      <section className="home-showcase" aria-label="热门榜单" aria-busy={busy}>
        {stale || rankErr ? (
          <div className="home-showcase-stale" role="status">
            <span>{stale ? '榜单刷新失败，暂时显示上次内容' : 'Bangumi 排行榜暂时没拉到，可重试'}</span>
            <button type="button" onClick={() => setRefreshTick((n) => n + 1)}>
              重试
            </button>
          </div>
        ) : null}
        <div className={`home-showcase-grid${hasChildren ? ' is-mosaic is-rank-mosaic' : ''}`}>
          {views.map(({ def, all, preview, mini, previewScores }) => {
            const cardLoading = (loading && def.mode !== 'ranking') || (rankLoading && def.mode === 'ranking')
            const emptyText =
              def.mode === 'ranking' && rankErr
                ? 'Bangumi 榜单暂时没拉到，点重试'
                : cardLoading
                  ? '正在加载片单…'
                  : '暂无片源'
            return (
            <article className={`disc-card tone-${def.tone}`} key={def.id}>
              <div className="disc-card-surface">
                <CardBackdrop resetKey={mini.map((v) => v.pic || '').join('|')} />
                <div className="disc-card-blur" />
                <div className="disc-card-shade" />
                <header className="disc-card-head">
                  <div className="disc-card-titlewrap">
                    <div className="disc-card-titles">
                      <h3 className="disc-card-title">{def.title}</h3>
                      <span className="disc-card-sub">
                        {all.length ? `${def.sub} · ${all.length} 部` : def.sub}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="disc-card-all"
                    disabled={!all.length}
                    onClick={() => setOpenId(def.id)}
                    aria-label={`查看${def.title}全部榜单`}
                  >
                    全部 <Icon name="chevron-right" size={13} />
                  </button>
                </header>
                {mini.length ? (
                  <div className="disc-minis" aria-label={`${def.title}推荐`}>
                    {mini.map((v) => (
                      <MiniCard key={`mini-${v.key}`} v={v} eager={false} onOpen={() => openItem(v)} />
                    ))}
                  </div>
                ) : null}
                {!isPhone ? (
                  <div className="disc-card-body">
                    {preview.length ? (
                      preview.map((v) => {
                        const score = previewScores[v.key] ?? 0
                        return (
                          <PreviewRow
                            key={v.key}
                            v={v}
                            score={score}
                            onOpen={() => openItem(v)}
                          />
                        )
                      })
                    ) : (
                      <div className="disc-card-empty">{emptyText}</div>
                    )}
                  </div>
                ) : null}
              </div>
            </article>
            )
          })}
          {children}
        </div>
      </section>

      {openView
        ? createPortal(
            <div
              className="disc-sheet-mask"
              onPointerDown={(e) => {
                if (e.target === e.currentTarget) setOpenId('')
              }}
              onClick={(e) => {
                if (e.target === e.currentTarget) setOpenId('')
              }}
            >
              <div
                className={`disc-sheet is-${sheetView}`}
                role="dialog"
                aria-modal="true"
                aria-label={`${openView.def.title}榜单`}
              >
                <header className="disc-sheet-head">
                  <div className="disc-sheet-titling">
                    <h3>{openView.def.title}</h3>
                    <span>
                      {openView.def.sub} · 共 {openView.all.length} 部
                    </span>
                  </div>
                  <div className="disc-sheet-actions">
                    <div className="seg seg-sm disc-sheet-viewseg" role="group" aria-label="展示方式">
                      <button
                        type="button"
                        className={sheetView === 'poster' ? 'on' : ''}
                        onClick={() => {
                          setSheetView('poster')
                          try {
                            localStorage.setItem('moviesmx.discview', 'poster')
                          } catch {
                            /* ignore */
                          }
                        }}
                      >
                        大海报
                      </button>
                      <button
                        type="button"
                        className={sheetView === 'list' ? 'on' : ''}
                        onClick={() => {
                          setSheetView('list')
                          try {
                            localStorage.setItem('moviesmx.discview', 'list')
                          } catch {
                            /* ignore */
                          }
                        }}
                      >
                        列表
                      </button>
                    </div>
                    <button type="button" className="disc-sheet-close" aria-label="关闭" onClick={() => setOpenId('')}>
                      <Icon name="close" size={18} />
                    </button>
                  </div>
                </header>
                {sheetView === 'poster' ? (
                  <div className="disc-poster-grid">
                    {openView.all.slice(0, 80).map((v, i) => {
                      const score = v.scoreText ? 0 : ratings[metaKeyOf(v.name, v.year)]?.douban ?? 0
                      return (
                        <PosterCard
                          key={v.key}
                          v={v}
                          index={i}
                          score={score}
                          onOpen={() => {
                            setOpenId('')
                            openItem(v)
                          }}
                        />
                      )
                    })}
                  </div>
                ) : (
                  <div className="disc-sheet-list">
                    {openView.all.slice(0, 80).map((v, i) => {
                      const score = v.scoreText ? 0 : ratings[metaKeyOf(v.name, v.year)]?.douban ?? 0
                      return (
                        <RankRow
                          key={v.key}
                          v={v}
                          index={i}
                          score={score}
                          onOpen={() => {
                            setOpenId('')
                            openItem(v)
                          }}
                        />
                      )
                    })}
                  </div>
                )}
              </div>
            </div>,
            document.body
          )
        : null}
    </>
  )
}
