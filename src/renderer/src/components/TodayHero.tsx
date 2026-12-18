import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { Vod } from '@shared/types'
import { Icon } from '@/components/Icon'
import { Poster } from '@/components/Poster'
import { imgCss } from '@/lib/img'
import { fmtTime, tidyText, watchPercent } from '@/lib/format'
import { metaKeyOf } from '@/lib/rating'
import { useLayout } from '@/lib/layout'
import { useStore } from '@/store'

const INTERVAL = 6500
/** 每日候选总数（Hero 大卡在这 10 部里自动轮换） */
const PICK_COUNT = 10
/** 迷你卡竖构图的最小宽度：手机按 50% 栏宽显示 2 张，平板按 60% 栏宽自适应 5~6 张 */
const PHONE_MINI_MIN_WIDTH = 64
const TABLET_MINI_MIN_WIDTH = 98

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
}

/**
 * 首页「今日精选」Hero：每天从片库里抽 5 部候选，
 * 右下角一次展示 3 张迷你卡，自动轮流切换，也可以点卡片手动切换；
 * 手机端竖排、平板端横排；
 * 每部片的横图多线路抓取，失败再回退竖版封面模糊垫底。
 * 支持「换一张图 / 不感兴趣 / 换一批」，各分类各自记录候选与批次。
 */
export function TodayHero({ list, cat = 'picks', eyebrow }: TodayHeroProps): JSX.Element | null {
  const navigate = useNavigate()
  const layout = useLayout()
  const ratings = useStore((s) => s.ratings)
  const history = useStore((s) => s.history)
  const minisRef = useRef<HTMLDivElement>(null)
  const [slotCount, setSlotCount] = useState(() => (layout.effective === 'tablet' ? 6 : 2))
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

  /* 按迷你卡窗口的实际宽度算一次能放几张竖构图迷你卡（平板 5~6 张，手机 2 张） */
  const miniSlots = Math.max(1, Math.min(slotCount, Math.max(1, picks.length)))
  const hasMiniWindow = picks.length > 0
  useLayoutEffect(() => {
    const el = minisRef.current
    if (!el) return
    const measure = (): void => {
      const cs = getComputedStyle(el)
      const padX = (Number.parseFloat(cs.paddingLeft) || 0) + (Number.parseFloat(cs.paddingRight) || 0)
      const gap = Number.parseFloat(cs.columnGap || cs.gap) || 0
      const inner = Math.max(0, el.clientWidth - padX)
      const minW = layout.effective === 'tablet' ? TABLET_MINI_MIN_WIDTH : PHONE_MINI_MIN_WIDTH
      const n = Math.max(1, Math.floor((inner + gap) / (minW + gap)))
      setSlotCount((prev) => (prev === n ? prev : n))
    }
    measure()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    ro?.observe(el)
    window.addEventListener('resize', measure)
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [layout.effective, hasMiniWindow])

  const [active, setActive] = useState(0)
  const [miniStart, setMiniStart] = useState(0)
  const [paused, setPaused] = useState(false)
  const [backdrops, setBackdrops] = useState<Record<string, string>>({})
  const [intros, setIntros] = useState<Record<string, string>>({})
  const introInflight = useRef<Set<string>>(new Set())
  const [dragging, setDragging] = useState(false)
  const [dragOffset, setDragOffset] = useState(0)
  const dragRef = useRef<{
    id: number
    x: number
    y: number
    moved: boolean
    step: number
  } | null>(null)
  const inflight = useRef<Set<string>>(new Set())
  const loadedKeys = useRef<Set<string>>(new Set())
  const mounted = useRef(true)
  const suppressMiniClick = useRef(false)

  const safeActive = picks.length ? Math.min(active, picks.length - 1) : 0
  const maxMiniStart = Math.max(0, picks.length - miniSlots)
  const miniStartSafe = Math.max(0, Math.min(maxMiniStart, miniStart))
  const vod = picks[safeActive] ?? null
  const vodKey = vod ? `${vod.siteId}-${vod.vodId}` : ''
  const picksKey = picks.map((v) => `${v.siteId}:${v.vodId}`).join('|')
  const backdrop = vodKey ? backdrops[vodKey] ?? '' : ''
  const loaded = Boolean(backdrop)
  const inlineIntro = cleanSynopsis(vod?.content)
  const synopsis = inlineIntro || (vodKey ? intros[vodKey] ?? '' : '')

  const loadOne = useCallback((item: Vod): Promise<boolean> => {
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
            loadedKeys.current.add(key)
            if (mounted.current) {
              setBackdrops((prev) => (prev[key] ? prev : { ...prev, [key]: r.url }))
            }
            resolve(true)
          }
          img.onerror = () => resolve(false)
          img.src = r.url
        })
      })
      .catch(() => false)
      .finally(() => {
        inflight.current.delete(key)
      })
  }, [])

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
      setDragOffset(0)
      dragRef.current = null
    }
    window.addEventListener('blur', reset)
    return () => window.removeEventListener('blur', reset)
  }, [])

  useEffect(() => {
    setActive(0)
    setMiniStart(0)
  }, [day, picks.length, cat])

  /* 自动轮换或点击切到窗口外的候选时，让迷你卡窗口平滑跟过去 */
  useEffect(() => {
    if (!picks.length) return
    if (picks.length <= miniSlots) {
      if (miniStart !== 0) setMiniStart(0)
      return
    }
    const maxStart = picks.length - miniSlots
    let next = miniStartSafe
    if (safeActive < next) next = safeActive
    else if (safeActive > next + miniSlots - 1) next = safeActive - (miniSlots - 1)
    next = Math.max(0, Math.min(maxStart, next))
    if (next !== miniStartSafe) setMiniStart(next)
  }, [safeActive, picks.length, miniSlots, miniStart, miniStartSafe])

  
  /* 当前候选立即加载横图；失败时自动重试两次，避免一次网络抖动让 Hero 一直是模糊海报 */
  const [stillAttempt, setStillAttempt] = useState(0)
  useEffect(() => {
    setStillAttempt(0)
  }, [vodKey])

  useEffect(() => {
    if (!vod || backdrop) return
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
  }, [vodKey, stillAttempt, backdrop, loadOne])

  useEffect(() => {
    if (picks.length < 2) return
    const timers = picks.slice(1).map((item, i) =>
      window.setTimeout(() => {
        if (mounted.current) void loadOne(item)
      }, 500 + i * 450)
    )
    return () => timers.forEach((t) => window.clearTimeout(t))
  }, [picksKey, loadOne])

  /* 采集站列表没给简介或只写「暂无简介」时，补一份豆瓣简介；只在当前候选上懒加载 */
  useEffect(() => {
    if (!vod || inlineIntro) return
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
  }, [vodKey, inlineIntro, intros])

  /* 自动轮换 */
  useEffect(() => {
    if (paused || dragging || picks.length < 2) return
    const timer = window.setTimeout(() => {
      setActive((i) => (i + 1) % picks.length)
    }, INTERVAL)
    return () => window.clearTimeout(timer)
  }, [safeActive, paused, dragging, picks.length])

  if (!vod) return null

  /* 迷你卡左右滑动：轨道上始终有全部候选，窗口只显示 3 张；滑一次平滑挪一格 */
  const shiftMinis = (step: number): void => {
    if (picks.length < 2) return
    const len = picks.length
    if (len <= miniSlots) {
      setActive((safeActive + step + len) % len)
      return
    }
    const maxStart = len - miniSlots
    const cur = Math.max(0, Math.min(maxStart, miniStartSafe))
    const next = Math.max(0, Math.min(maxStart, cur + step))
    if (next === cur) return
    setMiniStart(next)
    /* 当前大片如果被滑出窗口，就选中新进入视野的那张 */
    if (safeActive < next) setActive(next)
    else if (safeActive > next + miniSlots - 1) setActive(next + miniSlots - 1)
  }

  const onMinisPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    if (picks.length < 2) return
    const track = e.currentTarget.querySelector('.today-mini-track') as HTMLElement | null
    const card = e.currentTarget.querySelector('.today-mini') as HTMLElement | null
    const style = track ? getComputedStyle(track) : null
    const vertical = style?.flexDirection === 'column'
    const gap = Number.parseFloat((vertical ? style?.rowGap : style?.columnGap) || '0') || 0
    const size = card ? (vertical ? card.offsetHeight : card.offsetWidth) : 80
    dragRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false, step: size + gap }
  }

  const onMinisPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    const d = dragRef.current
    if (!d || d.id !== e.pointerId) return
    const dx = e.clientX - d.x
    const dy = e.clientY - d.y
    if (!d.moved) {
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return
      if (Math.abs(dy) > Math.abs(dx)) {
        dragRef.current = null
        return
      }
      d.moved = true
      setDragging(true)
      try {
        e.currentTarget.setPointerCapture(e.pointerId)
      } catch {
        /* ignore */
      }
    }
    const limit = Math.max(20, d.step * 0.92)
    setDragOffset(Math.max(-limit, Math.min(limit, dx * 0.9)))
  }

  const finishMinisDrag = (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean): void => {
    const d = dragRef.current
    if (!d || d.id !== e.pointerId) return
    dragRef.current = null
    if (!d.moved) return
    setDragging(false)
    setDragOffset(0)
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      /* ignore */
    }
    suppressMiniClick.current = true
    window.setTimeout(() => {
      suppressMiniClick.current = false
    }, 260)
    if (cancelled) return
    const dx = e.clientX - d.x
    const threshold = Math.min(28, Math.max(18, d.step * 0.24))
    if (dx <= -threshold) shiftMinis(1)
    else if (dx >= threshold) shiftMinis(-1)
  }

  const open = (): void => {
    navigate(`/detail/${encodeURIComponent(vod.siteId)}/${encodeURIComponent(vod.vodId)}`, { state: vod })
  }

  const meta = [vod.year, vod.typeName, vod.remarks].filter(Boolean).join(' · ')
  const currentRating = ratings[metaKeyOf(vod.name, vod.year)]?.douban ?? 0
  const label = eyebrow || '今日精选'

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
          if (e.pointerType === 'mouse' && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
            setPaused(false)
          }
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

        <div className="today-hero-progress" aria-hidden="true">
          <i
            key={`${safeActive}-${paused ? 'p' : 'r'}-${picksKey}`}
            style={{ animationDuration: `${INTERVAL}ms` }}
          />
        </div>
      </section>

      <div className="today-dock">
        <section className="today-resume" aria-label="继续播放">
          <div className="today-resume-head">
            <span>继续播放</span>
            {resumeItems.length ? <em>{resumeItems.length} 部</em> : null}
          </div>
          <div className="today-resume-scroll">
            {resumeItems.length ? (
              resumeItems.map(({ group, item }) => {
                if (!item) return null
                const p = watchPercent(item)
                const epName = item.epName || `第 ${item.epIndex + 1} 集`
                const timeText =
                  item.duration > 0
                    ? `${fmtTime(item.position)} / ${fmtTime(item.duration)}`
                    : fmtTime(item.position)
                return (
                  <button
                    key={group.key}
                    type="button"
                    className="today-resume-card"
                    title={`${group.name} · ${epName} · ${timeText}`}
                    onClick={() =>
                      navigate(
                        `/play/${encodeURIComponent(item.siteId)}/${encodeURIComponent(item.vodId)}/${item.lineIndex}/${item.epIndex}?n=${encodeURIComponent(group.name)}`
                      )
                    }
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
              })
            ) : (
              <div className="today-resume-empty">还没有播放记录</div>
            )}
          </div>
        </section>

        <div
          ref={minisRef}
          className={`today-minis${dragging ? ' is-dragging' : ''}`}
          style={{ '--mini-slots': String(miniSlots) } as React.CSSProperties}
          onPointerDown={onMinisPointerDown}
          onPointerMove={onMinisPointerMove}
          onPointerUp={(e) => finishMinisDrag(e, false)}
          onPointerCancel={(e) => finishMinisDrag(e, true)}
          onClickCapture={(e) => {
            if (suppressMiniClick.current) {
              e.preventDefault()
              e.stopPropagation()
            }
          }}
        >
          <div className="today-mini-viewport">
            <div
              className="today-mini-track"
              role="tablist"
              aria-label={`${label}候选，可左右滑动切换`}
              style={
                {
                  '--mini-index': miniStartSafe,
                  '--mini-drag': `${dragOffset}px`
                } as React.CSSProperties
              }
            >
              {picks.map((item, i) => {
                const on = i === safeActive
                const rt = ratings[metaKeyOf(item.name, item.year)]?.douban ?? 0
                return (
                  <button
                    key={`${item.siteId}-${item.vodId}`}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    className={`today-mini${on ? ' on' : ''}`}
                    title={item.name}
                    onClick={() => setActive(i)}
                  >
                    <span className="today-mini-thumb" style={{ backgroundImage: imgCss(item.pic) }}>
                      {rt > 0 ? <em className="today-mini-score">{rt.toFixed(1)}</em> : null}
                    </span>
                    <span className="today-mini-name">{item.name}</span>
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      </div>
    </>
  )
}