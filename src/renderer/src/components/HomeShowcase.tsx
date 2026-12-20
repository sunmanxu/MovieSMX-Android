import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import type { CatKey, Vod } from '@shared/types'
import { Icon } from '@/components/Icon'
import { Poster } from '@/components/Poster'
import { imgCss } from '@/lib/img'
import { useLayout } from '@/lib/layout'
import { metaKeyOf } from '@/lib/rating'
import { primeRatings, useStore } from '@/store'

const CACHE_KEY = 'moviesmx.homeShowcase.v1'
const CACHE_TTL = 10 * 60 * 1000
const FEED_KEYS: CatKey[] = ['movie', 'tv', 'show', 'doc']
const BACKDROP_MEM = new Map<string, string>()
type BackdropApi = (name: string, year: string) => Promise<{ url: string } | null>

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

function pickDeterministic(list: Vod[], count: number, seed: number): Vod[] {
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
  mode: 'latest' | 'rated'
}

const CARDS: CardDef[] = [
  { id: 'new-movie', title: '近期新片', sub: '院线 / 新上电影', tone: 'blue', feed: 'movie', mode: 'latest' },
  { id: 'new-tv', title: '近期新剧', sub: '热播剧集更新', tone: 'violet', feed: 'tv', mode: 'latest' },
  { id: 'new-show', title: '近期新综艺', sub: '每周下饭综艺', tone: 'amber', feed: 'show', mode: 'latest' },
  { id: 'top-movie', title: '豆瓣高分电影', sub: '口碑电影榜', tone: 'rose', feed: 'movie', mode: 'rated' },
  { id: 'top-tv', title: '豆瓣高分剧集', sub: '高分好剧榜', tone: 'teal', feed: 'tv', mode: 'rated' },
  { id: 'doc-pick', title: '纪录片精选', sub: '高分纪录片', tone: 'green', feed: 'doc', mode: 'rated' }
]

interface CardView {
  def: CardDef
  all: Vod[]
  preview: Vod[]
  /** 手机端大卡上方的悬浮迷你海报队列 */
  mini: Vod[]
  previewScores: Record<string, number>
}

/**
 * 首页推荐大卡片：
 * - 6 张榜单卡（近新片 / 新剧 / 新综艺 / 豆瓣高分电影 / 高分剧集 / 纪录片）；
 * - 每张随机展示 3 部，右上角「全部」展开完整排名列表；
 * - 首屏分类数据本地缓存 10 分钟，避免每次回首页都重抓。
 */
export function HomeShowcase(): JSX.Element | null {
  const navigate = useNavigate()
  const ratings = useStore((s) => s.ratings)
  const lite = useStore((s) => Boolean(s.settings.liteMode || s.settings.ultraLite))
  const layout = useLayout()
  /** 精简模式：卡片 6→2（只留近期新片/新剧），迷你海报 8→3，只请求用到的分类 */
  const visibleCards = useMemo(() => (lite ? CARDS.slice(0, 2) : CARDS), [lite])
  const activeFeeds = useMemo(
    () => Array.from(new Set(visibleCards.map((c) => c.feed))),
    [visibleCards]
  )
  const miniCount = lite ? 3 : layout.effective === 'tablet' || layout.width > layout.height ? 6 : 8
  const previewCount = lite ? 2 : 3
  const initialCache = useMemo(() => readCache(), [])
  const [feeds, setFeeds] = useState<Partial<Record<CatKey, Vod[]>>>(() => initialCache?.feeds ?? {})
  const feedsRef = useRef(feeds)
  feedsRef.current = feeds
  const [loading, setLoading] = useState<boolean>(() => !cacheFresh(initialCache, activeFeeds))
  const [stale, setStale] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)
  const [openId, setOpenId] = useState<string>('')
  const [backdrops, setBackdrops] = useState<Record<string, string>>({})
  const loadedAt = useRef<number>(initialCache?.at ?? 0)
  const backdropTried = useRef<Set<string>>(new Set())
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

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
      const raw = normalized[def.feed] ?? []
      let all: Vod[]
      if (def.mode === 'latest') {
        all = latestByFeed[def.feed] ?? []
      } else {
        const rated = raw
          .filter((v) => (ratings[metaKeyOf(v.name, v.year)]?.douban ?? 0) > 0)
          .sort((a, b) => {
            const d = (ratings[metaKeyOf(b.name, b.year)]?.douban ?? 0) - (ratings[metaKeyOf(a.name, a.year)]?.douban ?? 0)
            return d || yearNum(b) - yearNum(a)
          })
        all = rated.length ? rated : latestByFeed[def.feed] ?? []
      }
      const preview = pickDeterministic(all, previewCount, day * 31 + idx * 97 + 7)
      const mini = pickDeterministic(all, miniCount, day * 53 + idx * 71 + 11)
      const scores: Record<string, number> = {}
      for (const v of preview) {
        const score = ratings[metaKeyOf(v.name, v.year)]?.douban ?? 0
        if (score > 0) scores[`${v.siteId}-${v.vodId}`] = score
      }
      return { def, all, preview, mini, previewScores: scores }
    })
  }, [feeds, ratings, day, miniCount, previewCount, visibleCards])

  /* 手机端大卡用 Hero 式横图背景：每张卡取预览首部去抓一张横图 */
  useEffect(() => {
    if (lite) return
    const api = (window.api.meta as unknown as { backdrop?: BackdropApi }).backdrop
    if (!api) return
    for (const view of views) {
      const bg = view.preview[0] ?? view.all[0]
      if (!bg || !bg.name) continue
      const key = `${view.def.id}|${bg.name}|${bg.year ?? ''}`
      if (backdropTried.current.has(key)) continue
      const cached = BACKDROP_MEM.get(key)
      if (cached) {
        backdropTried.current.add(key)
        setBackdrops((prev) => (prev[view.def.id] === cached ? prev : { ...prev, [view.def.id]: cached }))
        continue
      }
      backdropTried.current.add(key)
      void api(bg.name, bg.year ?? '')
        .then((r) => {
          const url = r?.url
          if (!url) {
            backdropTried.current.delete(key)
            return
          }
          const img = new Image()
          img.onload = () => {
            BACKDROP_MEM.set(key, url)
            if (mounted.current) {
              setBackdrops((prev) => (prev[view.def.id] ? prev : { ...prev, [view.def.id]: url }))
            }
          }
          img.onerror = () => {
            backdropTried.current.delete(key)
          }
          img.src = url
        })
        .catch(() => {
          backdropTried.current.delete(key)
        })
    }
  }, [views, lite])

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

  const hasAnyFeed = FEED_KEYS.some((k) => (feeds[k]?.length ?? 0) > 0)
  if (!hasAnyFeed && loading) return null
  if (!hasAnyFeed) {
    return (
      <section className="home-showcase" aria-label="热门榜单">
        <div className="home-showcase-stale" role="status">
          <span>榜单片单暂时没有拉到，检查网络后重试</span>
          <button type="button" onClick={() => setRefreshTick((n) => n + 1)}>
            重试
          </button>
        </div>
      </section>
    )
  }

  const openDetail = (v: Vod): void => {
    navigate(`/detail/${encodeURIComponent(v.siteId)}/${encodeURIComponent(v.vodId)}`, { state: v })
  }

  return (
    <>
      <section className="home-showcase" aria-label="热门榜单" aria-busy={loading}>
        {stale ? (
          <div className="home-showcase-stale" role="status">
            <span>榜单刷新失败，暂时显示上次内容</span>
            <button type="button" onClick={() => setRefreshTick((n) => n + 1)}>
              重试
            </button>
          </div>
        ) : null}
        <div className="home-showcase-grid">
          {views.map(({ def, all, preview, mini, previewScores }) => {
            const bgUrl = backdrops[def.id] || preview[0]?.pic || ''
            const hasBg = Boolean(backdrops[def.id])
            return (
            <article className={`disc-card tone-${def.tone}${hasBg ? ' has-backdrop' : ''}`} key={def.id}>
              <div className="disc-card-surface">
                <div className="disc-card-bg" style={{ backgroundImage: bgUrl ? imgCss(bgUrl) : undefined }} />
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
                    {mini.map((v, i) => (
                      <button
                        key={`mini-${v.siteId}-${v.vodId}`}
                        type="button"
                        className="disc-mini"
                        title={v.name}
                        onClick={() => openDetail(v)}
                      >
                        <Poster
                          className="disc-mini-poster"
                          src={v.pic}
                          name={v.name}
                          year={v.year}
                          siteId={v.siteId}
                          vodId={v.vodId}
                          noBadge
                          eager={i < (lite ? 2 : 4)}
                        />
                        <span className="disc-mini-name">{v.name}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
                <div className="disc-card-body">
                  {preview.length ? (
                    preview.map((v) => {
                      const score = previewScores[`${v.siteId}-${v.vodId}`] ?? 0
                      return (
                        <button
                          key={`${v.siteId}-${v.vodId}`}
                          type="button"
                          className="disc-row"
                          onClick={() => openDetail(v)}
                        >
                          <Poster
                            className="disc-thumb"
                            src={v.pic}
                            name={v.name}
                            year={v.year}
                            siteId={v.siteId}
                            vodId={v.vodId}
                            noBadge
                            eager
                          />
                          <span className="disc-row-text">
                            <span className="disc-row-name">{v.name}</span>
                            <span className="disc-row-meta">
                              {[v.year, v.typeName || v.remarks].filter(Boolean).join(' · ') || '影片'}
                            </span>
                          </span>
                          {score > 0 ? (
                            <span className="disc-score">
                              <Icon name="star" size={10} /> {score.toFixed(1)}
                            </span>
                          ) : null}
                        </button>
                      )
                    })
                  ) : (
                    <div className="disc-card-empty">{loading ? '正在加载片单…' : '暂无片源'}</div>
                  )}
                </div>
              </div>
            </article>
            )
          })}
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
              <div className="disc-sheet" role="dialog" aria-modal="true" aria-label={`${openView.def.title}榜单`}>
                <header className="disc-sheet-head">
                  <div className="disc-sheet-titling">
                    <h3>{openView.def.title}</h3>
                    <span>{openView.def.sub} · 共 {openView.all.length} 部</span>
                  </div>
                  <button type="button" className="disc-sheet-close" aria-label="关闭" onClick={() => setOpenId('')}>
                    <Icon name="close" size={18} />
                  </button>
                </header>
                <div className="disc-sheet-list">
                  {openView.all.slice(0, 80).map((v, i) => {
                    const score = ratings[metaKeyOf(v.name, v.year)]?.douban ?? 0
                    return (
                      <button
                        key={`${v.siteId}-${v.vodId}`}
                        type="button"
                        className="disc-rank-row"
                        onClick={() => {
                          setOpenId('')
                          openDetail(v)
                        }}
                      >
                        <span className={`disc-rank-no${i < 3 ? ' top' : ''}`}>{i + 1}</span>
                        <Poster
                          className="disc-rank-thumb"
                          src={v.pic}
                          name={v.name}
                          year={v.year}
                          siteId={v.siteId}
                          vodId={v.vodId}
                          noBadge
                          eager={i < 10}
                        />
                        <span className="disc-row-text">
                          <span className="disc-row-name">{v.name}</span>
                          <span className="disc-row-meta">
                            {[v.year, v.typeName || v.remarks].filter(Boolean).join(' · ') || '暂无年份'}
                          </span>
                        </span>
                        <span className={`disc-rank-score${score > 0 ? '' : ' muted'}`}>
                          {score > 0 ? `豆瓣 ${score.toFixed(1)}` : '评分加载中'}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>,
            document.body
          )
        : null}
    </>
  )
}
