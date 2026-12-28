import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { HistoryGroup, HistoryItem, Vod } from '@shared/types'
import { Icon } from '@/components/Icon'
import { Poster } from '@/components/Poster'
import { useLongPress } from '@/components/DoubanMarkMenu'
import { imgCss } from '@/lib/img'
import { fmtTime, tidyText, watchPercent } from '@/lib/format'
import { inSystemGestureZone } from '@/lib/gestures'
import { metaKeyOf } from '@/lib/rating'
import { useStore } from '@/store'

const INTERVAL = 6500
/** 每日候选总数：Hero 大卡在这 6 部里自动轮换，右下角 6 个指示点一一对应 */
const PICK_COUNT = 6

type BackdropApi = (name: string, year: string) => Promise<{ url: string } | null>

function normName(s: string): string {
  return String(s ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
}

/** 采集站简介里的「暂无简介」不算简介，压成一行给平板横屏 Hero 展示 */
function cleanSynopsis(raw: string | undefined): string {
  const text = tidyText(String(raw ?? ''))
    .replace(/暂无内容/g, '')
    .replace(/\s*\n+\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
  if (!text || /^(暂无|暂无简介|暂无介绍|无简介|简介暂无|暂无剧情简介|无)$/.test(text)) return ''
  return text
}

interface TodayHeroProps {
  list: Vod[]
  /** 当前分类：picks 首页精选；movie/tv/show/anime/doc 各分类独立每日精选 */
  cat?: string
  /** 标签文案，如「电影 · 今日精选」 */
  eyebrow?: string
  /** 超级精简模式：只渲染「继续播放」卡片，不渲染 Hero */
  resumeOnly?: boolean
}

/**
 * 首页「今日精选」Hero：
 * - 每天抽 6 部候选，自动轮播，支持左右滑动切换，右下角圆点同步指示；
 * - Hero 下方是单栏「继续播放」横滑队列，单卡约占 2/3 宽，右侧露下一张并渐隐；
 * - 每部片的横图多线路抓取，失败再回退竖版封面模糊垫底。
 */
function ResumeCard({
  group,
  item,
  onOpen
}: {
  group: HistoryGroup
  item: HistoryItem
  onOpen: () => void
}): JSX.Element {
  const press = useLongPress({ name: group.name })
  const p = watchPercent(item)
  const epName = item.epName || `第 ${item.epIndex + 1} 集`
  const timeText = item.duration > 0 ? `${fmtTime(item.position)} / ${fmtTime(item.duration)}` : fmtTime(item.position)
  return (
    <button
      type="button"
      className="today-resume-card"
      title={`${group.name} · ${epName} · ${timeText}`}
      {...press}
      onClick={onOpen}
    >
      <Poster
        className="today-resume-thumb"
        src={item.pic || group.pic}
        name={group.name}
        siteId={item.siteId}
        vodId={item.vodId}
        noBadge
        eager
      />
      <span className="today-resume-body">
        <span className="today-resume-name">{group.name}</span>
        <span className="today-resume-meta">
          {epName} · {timeText}
        </span>
        {p !== null ? (
          <span className="today-resume-bar" aria-hidden="true">
            <i style={{ width: `${Math.max(2, p)}%` }} />
          </span>
        ) : null}
      </span>
    </button>
  )
}

export function TodayHero({ list, cat = 'picks', eyebrow, resumeOnly = false }: TodayHeroProps): JSX.Element | null {
  const navigate = useNavigate()
  const ratings = useStore((s) => s.ratings)
  const history = useStore((s) => s.history)
  const lite = useStore((s) => Boolean(s.settings.liteMode || s.settings.ultraLite))
  const resumeItems = useMemo(
    () => history.map((group) => ({ group, item: group.items[0] })).filter((x) => Boolean(x.item)),
    [history]
  )
  const day = Math.floor(Date.now() / 86400000)

  const picks = useMemo(() => {
    const seen = new Set<string>()
    const pool = list
      .filter((v) => v && v.siteId && v.vodId && v.pic)
      .filter((v) => {
        const nm = normName(v.name)
        if (!nm || seen.has(nm)) return false
        seen.add(nm)
        return true
      })
      .slice(0, 36)
    if (!pool.length) return []
    const start = ((day % pool.length) + pool.length) % pool.length
    const n = Math.min(PICK_COUNT, pool.length)
    return Array.from({ length: n }, (_, i) => pool[(start + i) % pool.length]).filter(Boolean)
  }, [list, day])

  const [active, setActive] = useState(0)
  const [paused, setPaused] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [backdrops, setBackdrops] = useState<Record<string, string>>({})
  const [intros, setIntros] = useState<Record<string, string>>({})
  const introInflight = useRef<Set<string>>(new Set())
  const inflight = useRef<Set<string>>(new Set())
  const loadedKeys = useRef<Set<string>>(new Set())
  const mounted = useRef(true)
  const swipeRef = useRef<{ id: number; x: number; y: number; axis: '' | 'h' | 'v' } | null>(null)
  const suppressClick = useRef(false)
  const suppressTimer = useRef(0)

  const safeActive = picks.length ? Math.min(active, picks.length - 1) : 0
  const vod = picks[safeActive] ?? null
  const vodKey = vod ? `${vod.siteId}-${vod.vodId}` : ''
  const heroPress = useLongPress(
    vod
      ? { name: vod.name, year: vod.year, sub: vod.sub, doubanId: (vod as Vod & { doubanId?: string }).doubanId }
      : null
  )
  const picksKey = picks.map((v) => `${v.siteId}:${v.vodId}`).join('|')
  const pickKeys = useMemo(() => new Set(picks.map((v) => `${v.siteId}-${v.vodId}`)), [picks])
  /** 只保留当前 / 上一张 / 下一张的预取窗口，其余旧图引用及时释放 */
  const keepKeys = useMemo(() => {
    const out = new Set<string>()
    const n = picks.length
    if (!n) return out
    for (const i of [safeActive, (safeActive + 1) % n, (safeActive - 1 + n) % n]) {
      const p = picks[i]
      if (p) out.add(`${p.siteId}-${p.vodId}`)
    }
    return out
  }, [picks, safeActive])
  const keepKeysRef = useRef<Set<string>>(new Set())
  keepKeysRef.current = keepKeys
  const backdrop = vodKey ? backdrops[vodKey] ?? '' : ''
  const loaded = Boolean(backdrop)
  const inlineIntro = cleanSynopsis(vod?.content)
  const synopsis = inlineIntro || (vodKey ? intros[vodKey] ?? '' : '')

  const loadOne = useCallback((item: Vod): Promise<boolean> => {
    // 精简模式不抓横图，直接用影片自带封面，省掉后台切图请求
    if (lite) return Promise.resolve(false)
    const key = `${item.siteId}-${item.vodId}`
    const api = (window.api.meta as unknown as { backdrop?: BackdropApi }).backdrop
    if (!api || !item.name || loadedKeys.current.has(key) || inflight.current.has(key)) {
      return Promise.resolve(loadedKeys.current.has(key))
    }
    inflight.current.add(key)
    return api(item.name, item.year ?? '')
      .then((r) => {
        if (!r?.url) return false
        return new Promise<boolean>((resolve) => {
          const img = new Image()
          img.onload = () => {
            const keep = keepKeysRef.current.has(key)
            if (keep) loadedKeys.current.add(key)
            if (mounted.current && keep) {
              setBackdrops((prev) => (prev[key] ? prev : { ...prev, [key]: r.url }))
            }
            resolve(keep)
          }
          img.onerror = () => resolve(false)
          img.src = r.url
        })
      })
      .catch(() => false)
      .finally(() => {
        inflight.current.delete(key)
      })
  }, [lite])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  /* 窗口失焦时清掉悬停/拖拽状态，避免自动轮换被意外卡住 */
  useEffect(() => {
    const reset = (): void => {
      setPaused(false)
      setDragging(false)
      swipeRef.current = null
    }
    window.addEventListener('blur', reset)
    return () => window.removeEventListener('blur', reset)
  }, [])

  /* 切分类时清掉旧分类的横图/简介缓存，避免旧 blob 回收后又被拿来显示 */
  useEffect(() => {
    for (const k of Array.from(loadedKeys.current)) {
      if (!pickKeys.has(k)) loadedKeys.current.delete(k)
    }
    for (const k of Array.from(inflight.current)) {
      if (!pickKeys.has(k)) inflight.current.delete(k)
    }
    setBackdrops((prev) => {
      const keys = Object.keys(prev)
      if (!keys.length || keys.every((k) => pickKeys.has(k))) return prev
      const next: Record<string, string> = {}
      for (const k of keys) if (pickKeys.has(k)) next[k] = prev[k]
      return next
    })
    setIntros((prev) => {
      const keys = Object.keys(prev)
      if (!keys.length || keys.every((k) => pickKeys.has(k))) return prev
      const next: Record<string, string> = {}
      for (const k of keys) if (pickKeys.has(k)) next[k] = prev[k]
      return next
    })
  }, [pickKeys])

  useEffect(() => {
    setActive(0)
  }, [day, picks.length, cat])

  /* 当前候选立即加载横图；失败时自动重试两次，避免一次网络抖动让 Hero 一直是模糊海报 */
  const [stillAttempt, setStillAttempt] = useState(0)
  useEffect(() => {
    setStillAttempt(0)
  }, [vodKey])

  useEffect(() => {
    if (lite || !vod || backdrop) return
    let cancelled = false
    let timer = 0
    void loadOne(vod).then((ok) => {
      if (ok || cancelled || stillAttempt >= 2) return
      timer = window.setTimeout(() => {
        if (!cancelled) setStillAttempt((n) => n + 1)
      }, 7000)
    })
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [vodKey, stillAttempt, backdrop, loadOne, lite])

  // 不再整批预取剧照：当前图由上面的 effect 负责，这里只补上一张/下一张，
  // 并把滑出窗口的旧横图引用清掉，避免占内存也避免和首屏争带宽。
  useEffect(() => {
    if (lite || picks.length < 2) return
    for (const k of Array.from(loadedKeys.current)) {
      if (!keepKeys.has(k)) loadedKeys.current.delete(k)
    }
    setBackdrops((prev) => {
      const keys = Object.keys(prev)
      if (!keys.length || keys.every((k) => keepKeys.has(k))) return prev
      const next: Record<string, string> = {}
      for (const k of keys) if (keepKeys.has(k)) next[k] = prev[k]
      return next
    })
    const n = picks.length
    const nextPick = picks[(safeActive + 1) % n]
    const prevPick = picks[(safeActive - 1 + n) % n]
    const timer = window.setTimeout(() => {
      if (!mounted.current) return
      if (nextPick) void loadOne(nextPick)
      if (prevPick && prevPick !== nextPick) void loadOne(prevPick)
    }, 450)
    return () => window.clearTimeout(timer)
  }, [picks, safeActive, keepKeys, loadOne, lite])

  /* 采集站列表没给简介或只写「暂无简介」时，补一份豆瓣简介；只在当前候选上懒加载 */
  useEffect(() => {
    if (lite || !vod || inlineIntro) return
    const key = `${vod.siteId}-${vod.vodId}`
    if (intros[key] || introInflight.current.has(key)) return
    introInflight.current.add(key)
    let alive = true
    void window.api.meta
      .detail(vod.name, vod.year ?? '')
      .then((m) => {
        const text = cleanSynopsis(m?.douban?.intro)
        if (alive && text) setIntros((prev) => (prev[key] ? prev : { ...prev, [key]: text }))
      })
      .catch(() => undefined)
      .finally(() => {
        introInflight.current.delete(key)
      })
    return () => {
      alive = false
    }
  }, [vodKey, inlineIntro, intros, lite])

  /* 自动轮换：精简模式保持静态，不再定时换图 */
  useEffect(() => {
    if (lite || paused || dragging || picks.length < 2) return
    const timer = window.setTimeout(() => {
      setActive((i) => (i + 1) % picks.length)
    }, INTERVAL)
    return () => window.clearTimeout(timer)
  }, [safeActive, paused, dragging, picks.length, lite])

  useEffect(
    () => () => {
      window.clearTimeout(suppressTimer.current)
    },
    []
  )

  const shiftHero = (step: number): void => {
    if (picks.length < 2) return
    setActive((i) => (i + step + picks.length) % picks.length)
  }

  const onHeroPointerDown = (e: React.PointerEvent<HTMLElement>): void => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    if (e.pointerType !== 'mouse' && !e.isPrimary) return
    if (e.pointerType !== 'mouse' && inSystemGestureZone(e.clientX, e.clientY)) return
    if (picks.length < 2) return
    swipeRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, axis: '' }
  }

  const onHeroPointerMove = (e: React.PointerEvent<HTMLElement>): void => {
    const s = swipeRef.current
    if (!s || s.id !== e.pointerId) return
    const dx = e.clientX - s.x
    const dy = e.clientY - s.y
    if (!s.axis) {
      if (Math.hypot(dx, dy) < 8) return
      if (Math.abs(dx) > Math.abs(dy) * 1.2) {
        s.axis = 'h'
        setDragging(true)
        try {
          e.currentTarget.setPointerCapture(e.pointerId)
        } catch {
          /* ignore */
        }
      } else {
        s.axis = 'v'
        swipeRef.current = null
        return
      }
    }
    if (s.axis === 'h' && e.cancelable) e.preventDefault()
  }

  const finishHeroSwipe = (e: React.PointerEvent<HTMLElement>, cancelled: boolean): void => {
    const s = swipeRef.current
    if (!s || s.id !== e.pointerId) return
    swipeRef.current = null
    setDragging(false)
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      /* ignore */
    }
    if (cancelled || s.axis !== 'h') return
    const dx = e.clientX - s.x
    if (Math.abs(dx) < 42) return
    suppressClick.current = true
    window.clearTimeout(suppressTimer.current)
    suppressTimer.current = window.setTimeout(() => {
      suppressClick.current = false
    }, 320)
    shiftHero(dx < 0 ? 1 : -1)
  }

  const open = (): void => {
    if (!vod) return
    navigate(`/detail/${encodeURIComponent(vod.siteId)}/${encodeURIComponent(vod.vodId)}`, { state: vod })
  }

  const label = eyebrow || '今日精选'
  const shownResume = resumeOnly ? resumeItems.slice(0, 2) : lite ? resumeItems.slice(0, 1) : resumeItems

  const dock = (
    <div className="today-dock">
      <section className="today-resume" aria-label="继续播放">
        <div className="today-resume-head">
          <span>继续播放</span>
          <span className="today-resume-tools">
            {resumeItems.length ? <em>{resumeItems.length} 部</em> : null}
            {lite && resumeItems.length ? (
              <button type="button" className="today-resume-all" onClick={() => navigate('/continue')}>
                全部
              </button>
            ) : null}
          </span>
        </div>
        <div className="today-resume-scroll">
          {shownResume.length ? (
            shownResume.map(({ group, item }) =>
              item ? (
                <ResumeCard
                  key={group.key}
                  group={group}
                  item={item}
                  onOpen={() =>
                    navigate(
                      `/play/${encodeURIComponent(item.siteId)}/${encodeURIComponent(item.vodId)}/${item.lineIndex}/${item.epIndex}?n=${encodeURIComponent(group.name)}`
                    )
                  }
                />
              ) : null
            )
          ) : (
            <div className="today-resume-empty">还没有播放记录</div>
          )}
        </div>
      </section>
    </div>
  )

  if (resumeOnly) return dock
  if (!vod) return null

  const meta = [vod.year, vod.typeName, vod.remarks].filter(Boolean).join(' · ')
  const currentRating = ratings[metaKeyOf(vod.name, vod.year)]?.douban ?? 0

  return (
    <>
      <section
        className={`today-hero${loaded ? ' has-backdrop' : ''}${paused ? ' is-paused' : ''}`}
        aria-label={label}
        onPointerEnter={(e) => {
          if (e.pointerType === 'mouse' && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
            setPaused(true)
          }
        }}
        onPointerLeave={(e) => {
          heroPress.onPointerLeave(e)
          if (e.pointerType === 'mouse' && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
            setPaused(false)
          }
        }}
        onPointerDown={(e) => {
          heroPress.onPointerDown(e)
          onHeroPointerDown(e)
        }}
        onPointerMove={(e) => {
          heroPress.onPointerMove(e)
          onHeroPointerMove(e)
        }}
        onPointerUp={(e) => {
          heroPress.onPointerUp(e)
          finishHeroSwipe(e, false)
        }}
        onPointerCancel={(e) => {
          heroPress.onPointerCancel(e)
          finishHeroSwipe(e, true)
        }}
        onContextMenu={heroPress.onContextMenu}
        onDragStart={heroPress.onDragStart}
        onClickCapture={(e) => {
          if (suppressClick.current) {
            e.preventDefault()
            e.stopPropagation()
            suppressClick.current = false
          }
          heroPress.onClickCapture(e)
        }}
      >
        <div className="today-hero-art" key={`${vodKey}-${backdrop}`} style={{ backgroundImage: imgCss(backdrop || vod.pic) }} />
        <div className="today-hero-shade" />
        <div className="today-hero-copy">
          <div className="today-hero-head">
            <span className="today-hero-tag">
              <Icon name="sparkle" size={13} /> {label}
            </span>
            <div className="today-hero-meta">
              {currentRating > 0 ? (
                <span className="today-hero-score">
                  <Icon name="star" size={12} /> {currentRating.toFixed(1)}
                </span>
              ) : null}
              {meta ? <span className="today-hero-metatext">{meta}</span> : null}
            </div>
          </div>
          <h2 className="today-hero-title">{vod.name}</h2>
          {synopsis ? (
            <button type="button" className="today-hero-synopsis" title={`${synopsis}（点击查看详情）`} onClick={open}>
              {synopsis}
            </button>
          ) : null}
          <div className="today-hero-actions">
            <button type="button" className="btn btn-primary btn-sm" onClick={open}>
              <Icon name="play" size={14} /> 立即观看
            </button>
            <button type="button" className="btn btn-sm today-hero-detail" onClick={open}>
              查看详情
            </button>
          </div>
        </div>

        {picks.length > 1 ? (
          <div className="today-hero-dots" role="tablist" aria-label="切换今日精选">
            {picks.map((item, i) => (
              <button
                key={`${item.siteId}-${item.vodId}`}
                type="button"
                role="tab"
                aria-selected={i === safeActive}
                aria-label={`第 ${i + 1} 部：${item.name}`}
                title={item.name}
                className={`today-hero-dot${i === safeActive ? ' on' : ''}`}
                onPointerEnter={() => {
                  if (i !== safeActive) void loadOne(item)
                }}
                onPointerDown={(e) => {
                  if ((e.pointerType !== 'mouse' || e.button === 0) && i !== safeActive) void loadOne(item)
                }}
                onClick={() => setActive(i)}
              />
            ))}
          </div>
        ) : null}

        <div className="today-hero-progress" aria-hidden="true">
          <i
            key={`${safeActive}-${paused ? 'p' : 'r'}-${picksKey}`}
            style={{ animationDuration: `${INTERVAL}ms` }}
          />
        </div>
      </section>

      {/* 继续播放只在精选好片展示，电影/剧集/综艺/动漫等分类不再塞这张卡 */}
      {cat === 'picks' ? dock : null}
    </>
  )
}
