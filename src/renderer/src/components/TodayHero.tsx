import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { Vod } from '@shared/types'
import { Icon } from '@/components/Icon'
import { imgCss } from '@/lib/img'
import { metaKeyOf } from '@/lib/rating'
import { useStore } from '@/store'

const INTERVAL = 6500
const PICK_COUNT = 5
const DISMISS_KEY = 'moviesmx.hero.dismiss.v1'
const BATCH_KEY = 'moviesmx.hero.batch.v1.'
const DISMISS_TTL = 30 * 24 * 3600_000

type BackdropApi = (name: string, year: string) => Promise<{ url: string } | null>

function normName(s: string): string {
  return String(s ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
}

function readDismissed(): Record<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(DISMISS_KEY) ?? '{}')
    if (!raw || typeof raw !== 'object') return {}
    const now = Date.now()
    const out: Record<string, number> = {}
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === 'number' && v > now) out[k] = v
    }
    return out
  } catch {
    return {}
  }
}

function writeDismissed(map: Record<string, number>): void {
  try {
    localStorage.setItem(DISMISS_KEY, JSON.stringify(map))
  } catch {
    /* ignore */
  }
}

function readBatch(cat: string, day: number): number {
  try {
    const raw = JSON.parse(localStorage.getItem(BATCH_KEY + cat) ?? 'null')
    if (raw && raw.day === day && Number.isFinite(raw.n) && raw.n >= 0) return Math.floor(raw.n)
  } catch {
    /* ignore */
  }
  return 0
}

function writeBatch(cat: string, day: number, n: number): void {
  try {
    localStorage.setItem(BATCH_KEY + cat, JSON.stringify({ day, n }))
  } catch {
    /* ignore */
  }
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
 * 右下角 5 张迷你卡自动轮流切换，点击可立即切换；
 * 每部片的横图多线路抓取，失败再回退竖版封面模糊垫底。
 * 支持「换一张图 / 不感兴趣 / 换一批」，各分类各自记录候选与批次。
 */
export function TodayHero({ list, cat = 'picks', eyebrow }: TodayHeroProps): JSX.Element | null {
  const navigate = useNavigate()
  const ratings = useStore((s) => s.ratings)
  const day = Math.floor(Date.now() / 86400000)

  const [dismissed, setDismissed] = useState<Record<string, number>>(() => readDismissed())
  const [batch, setBatch] = useState<number>(() => readBatch(cat, day))
  const [busy, setBusy] = useState<'' | 'still' | 'dismiss' | 'refresh'>('')
  const [note, setNote] = useState('')
  const noteTimer = useRef(0)

  useEffect(() => {
    setBatch(readBatch(cat, day))
    setDismissed(readDismissed())
  }, [cat, day])

  const flash = useCallback((msg: string, ms = 2600): void => {
    window.clearTimeout(noteTimer.current)
    setNote(msg)
    noteTimer.current = window.setTimeout(() => setNote(''), ms)
  }, [])

  useEffect(
    () => () => {
      window.clearTimeout(noteTimer.current)
    },
    []
  )

  const picks = useMemo(() => {
    const now = Date.now()
    const seen = new Set<string>()
    const pool = list
      .filter((v) => v && v.siteId && v.vodId && v.pic)
      .filter((v) => {
        const nm = normName(v.name)
        if (!nm || seen.has(nm)) return false
        seen.add(nm)
        const exp = dismissed[nm] ?? 0
        return exp <= now
      })
      .slice(0, 36)
    if (!pool.length) return []
    const start = (((day % pool.length) + batch * PICK_COUNT) % pool.length + pool.length) % pool.length
    const n = Math.min(PICK_COUNT, pool.length)
    return Array.from({ length: n }, (_, i) => pool[(start + i) % pool.length]).filter(Boolean)
  }, [list, day, batch, dismissed])

  const [active, setActive] = useState(0)
  const [paused, setPaused] = useState(false)
  const [backdrops, setBackdrops] = useState<Record<string, string>>({})
  const inflight = useRef<Set<string>>(new Set())
  const loadedKeys = useRef<Set<string>>(new Set())
  const mounted = useRef(true)

  const safeActive = picks.length ? Math.min(active, picks.length - 1) : 0
  const vod = picks[safeActive] ?? null
  const vodKey = vod ? `${vod.siteId}-${vod.vodId}` : ''
  const picksKey = picks.map((v) => `${v.siteId}:${v.vodId}`).join('|')
  const backdrop = vodKey ? backdrops[vodKey] ?? '' : ''
  const loaded = Boolean(backdrop)

  const loadOne = useCallback((item: Vod): Promise<void> => {
    const key = `${item.siteId}-${item.vodId}`
    const api = (window.api.meta as unknown as { backdrop?: BackdropApi }).backdrop
    if (!api || !item.name || loadedKeys.current.has(key) || inflight.current.has(key)) return Promise.resolve()
    inflight.current.add(key)
    return api(item.name, item.year ?? '')
      .then((r) => {
        if (!r?.url) return
        return new Promise<void>((resolve) => {
          const img = new Image()
          img.onload = () => {
            loadedKeys.current.add(key)
            if (mounted.current) {
              setBackdrops((prev) => (prev[key] ? prev : { ...prev, [key]: r.url }))
            }
            resolve()
          }
          img.onerror = () => resolve()
          img.src = r.url
        })
      })
      .catch(() => undefined)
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

  useEffect(() => {
    setActive(0)
  }, [day, picks.length, batch])

  /* 当前候选立即加载横图；其余 4 部错峰预取，轮换时切图不闪 */
  useEffect(() => {
    if (vod) void loadOne(vod)
  }, [vodKey, loadOne])

  useEffect(() => {
    if (picks.length < 2) return
    const timers = picks.slice(1).map((item, i) =>
      window.setTimeout(() => {
        if (mounted.current) void loadOne(item)
      }, 500 + i * 450)
    )
    return () => timers.forEach((t) => window.clearTimeout(t))
  }, [picksKey, loadOne])

  /* 自动轮换 */
  useEffect(() => {
    if (paused || picks.length < 2) return
    const timer = window.setTimeout(() => {
      setActive((i) => (i + 1) % picks.length)
    }, INTERVAL)
    return () => window.clearTimeout(timer)
  }, [safeActive, paused, picks.length])

  if (!vod) return null

  const open = (): void => {
    navigate(`/detail/${encodeURIComponent(vod.siteId)}/${encodeURIComponent(vod.vodId)}`, { state: vod })
  }

  const doStillRetry = async (): Promise<void> => {
    if (!vod || busy) return
    const api = (window.api.meta as unknown as { backdropRefresh?: BackdropApi }).backdropRefresh
    if (!api) {
      flash('当前版本不支持换图')
      return
    }
    setBusy('still')
    const key = vodKey
    try {
      const r = await api(vod.name, vod.year ?? '')
      if (!r?.url) {
        flash('暂时没找到新的横版剧照，稍后再试')
        return
      }
      const ok = await new Promise<boolean>((resolve) => {
        const img = new Image()
        img.onload = () => resolve(true)
        img.onerror = () => resolve(false)
        img.src = r.url
      })
      if (!ok) {
        flash('新图加载失败，稍后再试')
        return
      }
      loadedKeys.current.add(key)
      if (mounted.current) {
        setBackdrops((prev) => ({ ...prev, [key]: r.url }))
        flash('已换一张横图')
      }
    } catch {
      flash('换图失败，稍后再试')
    } finally {
      setBusy('')
    }
  }

  const doDismiss = (): void => {
    if (!vod || busy) return
    setBusy('dismiss')
    const nm = normName(vod.name)
    window.setTimeout(() => {
      const next = { ...dismissed, [nm]: Date.now() + DISMISS_TTL }
      setDismissed(next)
      writeDismissed(next)
      setActive(0)
      setBusy('')
      flash('已减少这类推荐')
    }, 80)
  }

  const doRefreshBatch = (): void => {
    if (busy) return
    setBusy('refresh')
    window.setTimeout(() => {
      const next = batch + 1
      setBatch(next)
      writeBatch(cat, day, next)
      setActive(0)
      setBusy('')
      flash('已换一批推荐')
    }, 60)
  }

  const meta = [vod.year, vod.typeName, vod.remarks].filter(Boolean).join(' · ')
  const currentRating = ratings[metaKeyOf(vod.name, vod.year)]?.douban ?? 0
  const label = eyebrow || '今日精选'

  return (
    <section
      className={`today-hero${loaded ? ' has-backdrop' : ''}${paused ? ' is-paused' : ''}`}
      aria-label={label}
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse') setPaused(true)
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === 'mouse') setPaused(false)
      }}
    >
      <div className="today-hero-art" key={`${vodKey}-${backdrop}`} style={{ backgroundImage: imgCss(backdrop || vod.pic) }} />
      <div className="today-hero-shade" />
      <div className="today-hero-copy">
        <span className="today-hero-tag">
          <Icon name="sparkle" size={13} /> {label}
        </span>
        <h2 className="today-hero-title">{vod.name}</h2>
        <div className="today-hero-meta">
          {currentRating > 0 ? (
            <span className="today-hero-score">
              <Icon name="star" size={12} /> {currentRating.toFixed(1)}
            </span>
          ) : null}
          {meta ? <span className="today-hero-metatext">{meta}</span> : null}
        </div>
        <div className="today-hero-actions">
          <button type="button" className="btn btn-primary btn-sm" onClick={open}>
            <Icon name="play" size={14} /> 立即观看
          </button>
          <button type="button" className="btn btn-sm today-hero-detail" onClick={open}>
            查看详情
          </button>
        </div>
      </div>

      <div className="today-hero-more" role="group" aria-label="今日精选反馈">
        <button type="button" disabled={Boolean(busy)} onClick={() => void doStillRetry()}>
          {busy === 'still' ? '换图中…' : '换一张图'}
        </button>
        <i>·</i>
        <button type="button" disabled={Boolean(busy)} onClick={doDismiss}>
          {busy === 'dismiss' ? '处理中…' : '不感兴趣'}
        </button>
        <i>·</i>
        <button type="button" disabled={Boolean(busy)} onClick={doRefreshBatch}>
          {busy === 'refresh' ? '正在换一批…' : '换一批'}
        </button>
      </div>

      {note ? <div className="today-hero-note">{note}</div> : null}

      <div className="today-minis" role="tablist" aria-label={`${label}候选`}>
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

      <div className="today-hero-progress" aria-hidden="true">
        <i
          key={`${safeActive}-${paused ? 'p' : 'r'}-${picksKey}`}
          style={{ animationDuration: `${INTERVAL}ms` }}
        />
      </div>
    </section>
  )
}