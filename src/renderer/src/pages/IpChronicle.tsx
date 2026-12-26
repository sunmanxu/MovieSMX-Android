import { useMemo, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import type { Vod } from '@shared/types'
import { ipUniverseOf, type IpUniverse } from '@shared/ipdb'
import { Poster } from '@/components/Poster'
import { Icon } from '@/components/Icon'
import xmenLogo from '@/assets/ip-logos/xmen.png'
import ffLogo from '@/assets/ip-logos/ff.png'
import sonyLogo from '@/assets/ip-logos/sony.svg'
import { resolveStaticVod } from '@/components/VodCard'
import { useLongPress } from '@/components/DoubanMarkMenu'
import { toast, useStore } from '@/store'
import { metaKeyOf } from '@/lib/rating'

export type ChronSort = 'release' | 'timeline' | 'series'
export type ChronKind = 'all' | 'movie' | 'tv'

export interface ChronEntry {
  vod: Vod
  kind: 'movie' | 'tv'
  isTv: boolean
  universe: IpUniverse
  /** 现实上映年份（优先规则表，缺了回退 vod.year） */
  year: number
  /** 现实上映/首播日期 YYYY-MM-DD；有则优先于年份参与排序 */
  date?: string
  line: number
  series: string
  no: number
}

export const UNIVERSE_META: Record<IpUniverse, { label: string; color: string }> = {
  mcu: { label: 'MCU 主宇宙', color: '#e23636' },
  'marvel-side': { label: '漫威衍生支线', color: '#a855f7' },
  xmen: { label: 'X战警宇宙', color: '#f0a43c' },
  ff: { label: '神奇四侠宇宙', color: '#3b82f6' },
  sony: { label: '索尼蜘蛛侠宇宙', color: '#ec4899' },
  'marvel-classic': { label: '漫威经典', color: '#94a3b8' },
  dceu: { label: 'DC 扩展宇宙', color: '#3b82f6' },
  dcu: { label: 'DC 新宇宙', color: '#22d3ee' },
  batman: { label: '蝙蝠侠系列', color: '#f2c14e' },
  'dc-indie': { label: 'DC 独立电影', color: '#3b82f6' },
  'dc-tv': { label: 'DC 剧集宇宙', color: '#a78bfa' }
}

export const UNIVERSE_ORDER: Record<'marvel' | 'dc', IpUniverse[]> = {
  marvel: ['mcu', 'marvel-side', 'xmen', 'ff', 'sony', 'marvel-classic'],
  dc: ['dceu', 'dcu', 'batman', 'dc-indie', 'dc-tv']
}

const UNIVERSE_LOGO: Partial<Record<IpUniverse, { src: string; cls: string }>> = {
  xmen: { src: xmenLogo, cls: 'is-xmen' },
  ff: { src: ffLogo, cls: 'is-ff' },
  sony: { src: sonyLogo, cls: 'is-sony' }
}

function yearOfVod(v: Vod): number {
  const hit = /(\d{4})/.exec(String(v.year ?? ''))
  return hit ? Number(hit[1]) : 0
}

/**
 * 把片池整理成编年史条目：同一部片/同一季在多站重复时只留一张，
 * 优先留有封面的那张；同时补齐旧缓存里没有的 universe / year 字段。
 */
export function buildChronEntries(items: Vod[]): ChronEntry[] {
  const map = new Map<string, ChronEntry>()
  for (const v of items) {
    const ip = v.ip
    if (!ip) continue
    const kind: 'movie' | 'tv' = ip.kind === 'tv' ? 'tv' : 'movie'
    const year = Number(ip.year ?? yearOfVod(v)) || 0
    const line = ip.line ?? 999
    const no = ip.no ?? 1
    const universe = ip.universe ?? ipUniverseOf({ owner: ip.owner, kind, series: ip.series, line, year })
    const entry: ChronEntry = {
      vod: v,
      kind,
      isTv: kind === 'tv',
      universe,
      year,
      date: ip.date,
      line,
      series: ip.series,
      no
    }
    const key = `${ip.owner}|${ip.series}|${kind}|${no}|${year}`
    const prev = map.get(key)
    if (!prev || (!prev.vod.pic && v.pic)) map.set(key, entry)
  }
  return [...map.values()]
}

/** 精确到日的排序键；没有日期时退回年份 */
function releaseKey(e: ChronEntry): number {
  if (e.date && /^\d{4}-\d{2}-\d{2}$/.test(e.date)) return Number(e.date.replace(/-/g, ''))
  return (e.year || 0) * 10000
}

/** 时间倒序：左边最新，右边更早；同一天再按剧情线索号兜底 */
function byReleaseDesc(a: ChronEntry, b: ChronEntry): number {
  return releaseKey(b) - releaseKey(a) || a.line - b.line || a.no - b.no
}

function sortLane(list: ChronEntry[], sort: ChronSort, universe: IpUniverse): ChronEntry[] {
  const out = [...list]
  // 剧情时间线只对 MCU 主宇宙有意义；按 order 倒序展示，最新剧情在最左。
  // 所有主宇宙条目（含 Netflix 街头线和特工卡特）都按官方时间线排进同一条队列；
  // 多元/旧 TV 支线已拆到单独泳道。
  if (sort === 'timeline' && universe === 'mcu') {
    out.sort(
      (a, b) =>
        b.line - a.line ||
        (b.year || 0) - (a.year || 0) ||
        b.no - a.no
    )
    return out
  }
  if (sort === 'series') {
    const groups = new Map<string, ChronEntry[]>()
    for (const e of out) {
      const g = groups.get(e.series) ?? []
      g.push(e)
      groups.set(e.series, g)
    }
    const list = [...groups.entries()].map(([series, items]) => {
      // 系列内也是新作在前
      items.sort((a, b) => b.no - a.no || (b.year || 0) - (a.year || 0) || b.line - a.line)
      const maxYear = Math.max(...items.map((x) => x.year || 0))
      const maxLine = Math.max(...items.map((x) => x.line))
      return { series, items, maxYear, maxLine }
    })
    // 系列之间按最新一部的时间倒序
    list.sort((a, b) => b.maxYear - a.maxYear || b.maxLine - a.maxLine)
    return list.flatMap((g) => g.items)
  }
  out.sort(byReleaseDesc)
  return out
}

function ChronCard({ entry, hot, bigPoster }: { entry: ChronEntry; hot?: boolean; bigPoster?: boolean }): JSX.Element {
  const v = entry.vod
  const ratings = useStore((s) => s.ratings)
  const hint = ratings[metaKeyOf(v.name, v.year ?? '')]
  const score =
    typeof hint?.douban === 'number' ? hint.douban : typeof hint?.tomato === 'number' ? hint.tomato / 10 : 0
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const press = useLongPress({
    name: v.name,
    year: v.year,
    sub: v.sub,
    doubanId: (v as Vod & { doubanId?: string }).doubanId
  })
  const direct = v.siteId !== 'ipstatic'
  const to = `/detail/${encodeURIComponent(v.siteId)}/${encodeURIComponent(v.vodId)}`

  async function open(): Promise<void> {
    if (busy) return
    if (direct) {
      navigate(to, { state: v })
      return
    }
    setBusy(true)
    toast(`正在站内找《${v.name}》…`)
    try {
      const hit = await resolveStaticVod(v)
      if (!hit) {
        toast('站里暂时没搜到这部，等片源更新再点一次')
        return
      }
      navigate(`/detail/${encodeURIComponent(hit.siteId)}/${encodeURIComponent(hit.vodId)}`, {
        state: hit
      })
    } catch {
      toast('搜索出错了，稍后再试')
    } finally {
      setBusy(false)
    }
  }

  return (
    <a
      className={`ipc-card${entry.isTv ? ' is-tv' : ''}${bigPoster ? ' is-big' : ''}`}
      href={direct ? to : `/detail/ipstatic/${encodeURIComponent(v.vodId)}`}
      aria-busy={busy}
      title={`${v.name}${entry.date ? `（${entry.date}）` : entry.year ? `（${entry.year}）` : ''}`}
      {...press}
      onClick={(e) => {
        e.preventDefault()
        void open()
      }}
    >
      <span className="ipc-strip" aria-hidden />
      <span className="ipc-thumb">
        <Poster
          src={v.pic}
          name={v.name}
          year={String(v.year ?? '')}
          sub={v.sub}
          siteId={v.siteId}
          vodId={v.vodId}
          noBadge
        />
      </span>
      <span className="ipc-main">
        <span className="ipc-card-name">{v.name}</span>
        <span className="ipc-meta">
          <span className={`ipc-kind${entry.isTv ? ' tv' : ''}`}>{entry.isTv ? '剧集' : '电影'}</span>
          {entry.date || entry.year ? <span className="ipc-year">{entry.date || entry.year}</span> : null}
          {score > 0 ? <span className="ipc-score">豆瓣 {score.toFixed(1)}</span> : null}
        </span>
      </span>
      {hot ? <span className="ipc-new">NEW</span> : null}
    </a>
  )
}

/** 横向泳道：保留安卓原生触摸横滑，不做边缘渐隐 */
function ChronTrack({ children }: { children: ReactNode }): JSX.Element {
  return (
    <div className="ipc-track" role="list">
      {children}
    </div>
  )
}

interface Props {
  owner: 'marvel' | 'dc'
  entries: ChronEntry[]
  kind: ChronKind
  sort: ChronSort
  universe: IpUniverse | 'all'
  bigPoster?: boolean
  loading: boolean
  scanRunning: boolean
  scanDone: number
  scanTotal: number
}

export function IpChronicle({
  owner,
  entries,
  kind,
  sort,
  universe,
  bigPoster = false,
  loading,
  scanRunning,
  scanDone,
  scanTotal
}: Props): JSX.Element {
  const label = owner === 'marvel' ? '漫威' : 'DC'

  const sortInfo = useMemo(() => {
    if (sort === 'timeline') {
      return {
        title: '漫威剧情时间线（倒序）',
        desc: 'MCU 主宇宙按剧情时间线从新到旧排列，左边最新；其他宇宙按上映年份倒序。'
      }
    }
    if (sort === 'series') {
      return {
        title: '按系列（新→旧）',
        desc: '同系列作品聚在一起，系列内新作在左、旧作在右。'
      }
    }
    return {
      title: '上映时间（新→旧）',
      desc: '按现实上映 / 首播日期从新到旧排列，左边是最新，右边是以前。'
    }
  }, [sort])

  const lanes = useMemo(() => {
    const order = UNIVERSE_ORDER[owner]
    const active = universe === 'all' ? order : order.filter((u) => u === universe)
    return active
      .map((u) => {
        const list = entries.filter((e) => e.universe === u && (kind === 'all' || e.kind === kind))
        if (!list.length) return null
        const items = sortLane(list, sort, u)
        const years = items.map((e) => e.year).filter((y) => y > 0)
        const min = years.length ? Math.min(...years) : 0
        const max = years.length ? Math.max(...years) : 0
        const range = min ? (min === max ? `${max}` : `${max} → ${min}`) : ''
        return { u, meta: UNIVERSE_META[u], items, range, newest: max }
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
  }, [entries, owner, kind, sort, universe])

  if (!entries.length && (loading || scanRunning)) {
    return (
      <div className="ip-loading ipc-loading">
        <span className="spin" />
        {loading && !scanRunning
          ? `正在加载${label}宇宙片单…`
          : `正在扫片源 ${scanDone}/${scanTotal || '—'}…`}
      </div>
    )
  }

  if (!lanes.length) {
    return (
      <div className="cat-empty">
        <Icon name="folder" size={24} />
        <p>
          {entries.length
            ? `这个${universe === 'all' ? '' : UNIVERSE_META[universe].label + ' '}筛选下暂时没有${
                kind === 'tv' ? '剧集' : kind === 'movie' ? '电影' : '影片'
              }，换个类型或宇宙看看`
            : `${label}分类里还没扫到片子，片源里可能暂时没有，点右上角「重扫」再试一次`}
        </p>
      </div>
    )
  }

  return (
    <div className={`ipc-body${bigPoster ? ' is-big' : ''}`}>
      {lanes.map((lane) => {
        const logo = UNIVERSE_LOGO[lane.u]
        return (
          <section
            className="ipc-lane"
            key={lane.u}
            style={{ '--lane': lane.meta.color } as CSSProperties}
            aria-label={lane.meta.label}
          >
            <div className="ipc-lane-head">
              <span className="ipc-lane-dot" />
              <div className="ipc-lane-title">
                {logo ? (
                  <span
                    className={`ipc-lane-logo ${logo.cls}`}
                    style={
                      {
                        WebkitMaskImage: `url(${logo.src})`,
                        maskImage: `url(${logo.src})`
                      } as CSSProperties
                    }
                    aria-hidden="true"
                  />
                ) : null}
                <h3 className="ipc-lane-name">{lane.meta.label}</h3>
                <span className="ipc-lane-sub">
                  {lane.items.length} 部{lane.range ? ` · ${lane.range}` : ''}
                </span>
              </div>
            </div>
            <ChronTrack>
              <div className="ipc-track-inner">
                {lane.items.map((entry) => (
                  <ChronCard
                    key={`${entry.vod.siteId}-${entry.vod.vodId}`}
                    entry={entry}
                    hot={lane.newest >= 2025 && entry.year === lane.newest}
                    bigPoster={bigPoster}
                  />
                ))}
              </div>
            </ChronTrack>
          </section>
        )
      })}
    </div>
  )
}