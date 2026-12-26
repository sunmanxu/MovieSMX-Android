import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import type { CatKey, Vod } from '@shared/types'
import {
  rankingDefsForCat,
  type RankingChart,
  type RankingDef,
  type RankingEntry
} from '@shared/ranking'
import { Icon } from '@/components/Icon'
import { Poster } from '@/components/Poster'
import { CardBackdrop } from '@/components/CardBackdrop'
import { useLongPress } from '@/components/DoubanMarkMenu'
import { regionIdOf } from '@shared/catfilter'
import { useLayout } from '@/lib/layout'
import { useStore } from '@/store'

/**
 * 分类页榜单大卡片：
 * - 动漫：Bangumi 热门排行 / AniList 当季热门 / 当季新番 / 高分动漫；
 * - 电影 / 剧集 / 综艺 / 纪录片：整体热门 / 国内 / 海外 / 高分各 4 张（豆瓣）；
 * - 国内、海外、高分等卡片在外部榜单拉不到或筛选为空时，用当前分类采集站 area 字段兜底，绝不留空卡；
 * - 大卡迷你海报只展示当前分类片源里能匹配到的片；
 * - 「全部」弹层保留数据源原始排名 1..N；已匹配的直接进详情，未匹配的跳搜索页。
 */

const LS_KEY = 'moviesmx.rankings.v1'
const SHEET_VIEW_KEY = 'moviesmx.discview'

interface RankingCache {
  charts: Record<string, RankingChart>
}

function thumbCoverUrl(raw?: string): string {
  const u = String(raw ?? '').trim()
  if (!u) return ''
  return u
    .replace(
      /^https?:\/\/(?:lain\.bgm\.tv|lain\.agm\.lat|lain\.chii\.sarl|bgmimg\.anibt\.net)\//i,
      'https://lain.agm.lat/'
    )
    .replace(/\/pic\/cover\/l\//i, '/pic/cover/m/')
    .replace(/(anilistcdn\/media\/anime\/cover)\/large\//i, '$1/medium/')
    .replace(
      /^(https?:\/\/[^/]*hdslb\.com\/[^?@]+)(?:@[^?]+)?(\?.*)?$/i,
      '$1@240w_360h_1c.webp$2'
    )
}

function readRankingCache(): Record<string, RankingChart> {
  try {
    const raw = localStorage.getItem(LS_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as RankingCache
    const charts = parsed?.charts
    if (!charts || typeof charts !== 'object') return {}
    const out: Record<string, RankingChart> = {}
    for (const [id, chart] of Object.entries(charts)) {
      if (!chart || !Array.isArray(chart.items) || !chart.items.length) continue
      out[id] = {
        ...chart,
        items: chart.items.map((item) => {
          const cover = thumbCoverUrl(item.cover)
          return cover && cover !== item.cover ? { ...item, cover } : item
        })
      }
    }
    return out
  } catch {
    return {}
  }
}

function writeRankingCache(charts: Record<string, RankingChart>): void {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify({ charts }))
  } catch {
    /* 缓存写不进去不影响当前展示 */
  }
}

/** 统一片名：去掉空格、标点、大小写差异 */
function normTitle(input: string): string {
  return String(input ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s·•・:：;；,，.。!！?？'"“”‘’()（）[\]【】《》<>〈〉「」『』/\\|_\-—–~～+＋&＆]/g, '')
}

function stripSeason(s: string): string {
  return s.replace(/(第[一二三四五六七八九十百零〇两\d]+[季期部]|season\d+|s\d{1,2}|part\d+)$/g, '')
}

function titleVariants(raw: string): string[] {
  const full = normTitle(raw)
  if (!full) return []
  const out = new Set<string>()
  const add = (s: string): void => {
    if (s.length >= 2) out.add(s)
  }
  add(full)
  add(stripSeason(full))
  const head = String(raw ?? '').split(/[:：]/)[0]
  const headNorm = normTitle(head)
  add(headNorm)
  add(stripSeason(headNorm))
  return [...out]
}

function yearOf(v: { year?: string }): number {
  const m = /(\d{4})/.exec(String(v.year ?? ''))
  return m ? Number(m[1]) : 0
}

type LocalFallbackKind = 'hot' | 'domestic' | 'overseas' | 'high'

function fallbackKindOf(def: RankingDef): LocalFallbackKind | null {
  if (def.cat === 'anime' && def.id === 'bili_anime_domestic') return 'domestic'
  if (!['movie', 'tv', 'show', 'doc'].includes(def.cat)) return null
  if (def.id.endsWith('_high') || def.id.endsWith('_top250')) return 'high'
  if (def.id.endsWith('_cn')) return 'domestic'
  if (def.id.endsWith('_global')) return 'overseas'
  if (def.id.endsWith('_hot')) return 'hot'
  return null
}

function isDomesticVod(v: Vod): boolean {
  const id = regionIdOf(v.area)
  return id === 'cn' || id === 'hk' || id === 'tw'
}

function vodScore(v: Vod): number {
  const n = Number.parseFloat(String(v.score ?? ''))
  return Number.isFinite(n) && n > 0 && n <= 10 ? n : 0
}

/** 无 Key / 外部榜单失败时的站内兜底：按分类片源 area、年份、评分生成榜单，保证不留空卡 */
function buildLocalFallback(def: RankingDef, items: Vod[]): RankingChart | null {
  const kind = fallbackKindOf(def)
  if (!kind) return null
  const seen = new Set<string>()
  const pool: Vod[] = []
  for (const v of items) {
    if (!v || !v.name || !v.pic || !v.siteId || !v.vodId) continue
    if (/预告|花絮|解说|片段|速看|混剪|reaction/i.test(v.name)) continue
    const key = `${v.name}|${v.year ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    pool.push(v)
  }
  if (!pool.length) return null

  let picked = pool.slice()
  if (kind === 'domestic') picked = picked.filter(isDomesticVod)
  else if (kind === 'overseas') {
    picked = picked.filter((v) => String(v.area ?? '').trim() && !isDomesticVod(v))
  }

  if (kind === 'high') {
    const scored = picked
      .filter((v) => vodScore(v) > 0)
      .sort((a, b) => vodScore(b) - vodScore(a) || yearOf(b) - yearOf(a))
    picked = scored.length >= 4 ? scored : picked.slice().sort((a, b) => vodScore(b) - vodScore(a) || yearOf(b) - yearOf(a))
  } else {
    picked = picked.slice().sort((a, b) => yearOf(b) - yearOf(a) || vodScore(b) - vodScore(a))
  }

  // 地区筛选不到时退回整类片单，只保证卡片有内容，不隐藏卡片
  if (!picked.length && kind !== 'hot') {
    picked = pool.slice().sort((a, b) => yearOf(b) - yearOf(a) || vodScore(b) - vodScore(a))
  }
  picked = picked.slice(0, 30)
  if (!picked.length) return null

  const entries: RankingEntry[] = picked.map((v, i) => ({
    rank: i + 1,
    title: v.name,
    originalTitle: v.sub || undefined,
    aliases: Array.from(new Set([v.name, v.sub].map((s) => String(s ?? '').trim()).filter(Boolean))),
    year: v.year || undefined,
    score: vodScore(v) || undefined,
    cover: v.pic,
    area: v.area || undefined,
    subtitle: [v.area, v.typeName || v.remarks].filter(Boolean).join(' · ') || undefined
  }))
  return {
    id: def.id,
    title: def.title,
    subtitle: def.sub,
    source: def.source,
    sourceLabel: '站内片单',
    updatedAt: Date.now(),
    items: entries
  }
}

interface LocalEntry {
  vod: Vod
  full: string
  keys: Set<string>
  year: number
  hasPic: boolean
}

function buildLocalIndex(items: Vod[]): Map<string, LocalEntry[]> {
  const map = new Map<string, LocalEntry[]>()
  const seen = new Set<string>()
  for (const vod of items) {
    if (!vod?.name || !vod.siteId || !vod.vodId) continue
    const id = `${vod.siteId}-${vod.vodId}`
    if (seen.has(id)) continue
    seen.add(id)
    const keys = new Set<string>()
    for (const raw of [vod.name, vod.sub ?? '']) {
      for (const k of titleVariants(raw)) keys.add(k)
    }
    if (!keys.size) continue
    const entry: LocalEntry = {
      vod,
      full: normTitle(vod.name),
      keys,
      year: yearOf(vod),
      hasPic: Boolean(vod.pic)
    }
    for (const k of keys) {
      const arr = map.get(k)
      if (arr) arr.push(entry)
      else map.set(k, [entry])
    }
  }
  return map
}

function matchVod(
  entry: RankingEntry,
  index: Map<string, LocalEntry[]>,
  used: Set<string>
): Vod | null {
  const rawNames = [entry.title, entry.originalTitle ?? '', ...(entry.aliases ?? [])].filter(Boolean)
  const exact = new Set<string>()
  const keys = new Set<string>()
  for (const raw of rawNames) {
    const full = normTitle(raw)
    if (full) exact.add(full)
    for (const k of titleVariants(raw)) keys.add(k)
  }
  const cands = new Map<string, LocalEntry>()
  for (const k of keys) {
    for (const c of index.get(k) ?? []) cands.set(`${c.vod.siteId}-${c.vod.vodId}`, c)
  }
  let best: LocalEntry | null = null
  let bestScore = -1
  const entryYear = Number(String(entry.year ?? '').match(/\d{4}/)?.[0]) || 0
  for (const c of cands.values()) {
    const id = `${c.vod.siteId}-${c.vod.vodId}`
    if (used.has(id)) continue
    let score = exact.has(c.full) ? 100 : 45
    if (entryYear && c.year) {
      if (entryYear === c.year) score += 45
      else if (Math.abs(entryYear - c.year) <= 1) score += 18
    }
    if (c.hasPic) score += 12
    if (score > bestScore) {
      bestScore = score
      best = c
    }
  }
  if (!best) return null
  used.add(`${best.vod.siteId}-${best.vod.vodId}`)
  return best.vod
}

function scoreText(def: RankingDef, score?: number): string {
  if (!score || score <= 0) return ''
  if (def.source === 'anilist') return `AniList ${Math.round(score)}%`
  if (def.source === 'bangumi') return `Bangumi ${score.toFixed(1)}`
  if (def.source === 'bilibili') return `B站 ${score.toFixed(1)}`
  return `豆瓣 ${score.toFixed(1)}`
}

interface RowView {
  entry: RankingEntry
  vod: Vod | null
}

interface ChartView {
  def: RankingDef
  chart?: RankingChart
  rows: RowView[]
  matched: { entry: RankingEntry; vod: Vod }[]
  preview: { entry: RankingEntry; vod: Vod }[]
  minis: { entry: RankingEntry; vod: Vod | null }[]
}

function MiniCard({ v, eager, onOpen }: { v: Vod; eager: boolean; onOpen: () => void }): JSX.Element {
  const press = useLongPress({
    name: v.name,
    year: v.year,
    doubanId: (v as Vod & { doubanId?: string }).doubanId
  })
  return (
    <button type="button" className="disc-mini" title={v.name} {...press} onClick={onOpen}>
      <Poster
        className="disc-mini-poster"
        src={v.pic}
        name={v.name}
        year={v.year}
        siteId={v.siteId}
        vodId={v.vodId}
        noBadge
        eager={eager}
      />
      <span className="disc-mini-name">{v.name}</span>
      {String(v.year ?? '').trim() ? <span className="disc-mini-year">{String(v.year).trim()}</span> : null}
    </button>
  )
}

function ExtMiniCard({
  entry,
  vod,
  eager,
  onOpen
}: {
  entry: RankingEntry
  vod: Vod | null
  eager: boolean
  onOpen: () => void
}): JSX.Element {
  const title = vod?.name || entry.title
  const year = vod?.year || entry.year || ''
  const press = useLongPress({
    name: title,
    year,
    doubanId: vod ? (vod as Vod & { doubanId?: string }).doubanId : undefined
  })
  return (
    <button type="button" className="disc-mini" title={title} {...press} onClick={onOpen}>
      <Poster
        className="disc-mini-poster"
        src={vod?.pic || entry.cover || ''}
        name={title}
        year={year}
        siteId={vod?.siteId}
        vodId={vod?.vodId}
        noBadge
        eager={eager}
      />
      <span className="disc-mini-name">{title}</span>
      {String(year).trim() ? <span className="disc-mini-year">{String(year).trim()}</span> : null}
    </button>
  )
}

function PreviewRow({
  def,
  entry,
  vod,
  onOpen
}: {
  def: RankingDef
  entry: RankingEntry
  vod: Vod
  onOpen: () => void
}): JSX.Element {
  const st = scoreText(def, entry.score)
  const press = useLongPress({
    name: vod.name,
    year: vod.year,
    doubanId: (vod as Vod & { doubanId?: string }).doubanId
  })
  return (
    <button type="button" className="disc-row" {...press} onClick={onOpen}>
      <Poster
        className="disc-thumb"
        src={vod.pic}
        name={vod.name}
        year={vod.year}
        siteId={vod.siteId}
        vodId={vod.vodId}
        noBadge
        eager={false}
      />
      <span className="disc-row-text">
        <span className="disc-row-name">{vod.name}</span>
        <span className="disc-row-meta">
          {[entry.year, vod.typeName || vod.remarks].filter(Boolean).join(' · ') || '影片'}
        </span>
      </span>
      {st ? (
        <span className="disc-score">
          <Icon name="star" size={10} /> {st.replace(/^(豆瓣|Bangumi|AniList|B站)\s*/, '')}
        </span>
      ) : null}
    </button>
  )
}

function SheetRankRow({
  def,
  row,
  index,
  onOpen
}: {
  def: RankingDef
  row: RowView
  index: number
  onOpen: () => void
}): JSX.Element {
  const { entry, vod } = row
  const cover = vod?.pic || entry.cover || ''
  const title = vod?.name || entry.title
  const st = scoreText(def, entry.score)
  const meta =
    [vod ? '可播' : '点按搜索', entry.year, entry.subtitle].filter(Boolean).join(' · ') || '暂无信息'
  return (
    <button type="button" className={`disc-rank-row is-ext${vod ? ' can-play' : ''}`} onClick={onOpen}>
      <span className={`disc-rank-no${entry.rank <= 3 ? ' top' : ''}`}>{entry.rank}</span>
      <Poster
        className="disc-rank-thumb"
        src={cover}
        name={title}
        year={entry.year}
        siteId={vod?.siteId}
        vodId={vod?.vodId}
        noBadge
        eager={index < 10}
      />
      <span className="disc-row-text">
        <span className="disc-row-name">{title}</span>
        <span className="disc-row-meta">{meta}</span>
      </span>
      <span className={`disc-rank-score${st ? '' : ' muted'}`}>{st || '暂无评分'}</span>
    </button>
  )
}

function SheetPosterCard({
  def,
  row,
  onOpen
}: {
  def: RankingDef
  row: RowView
  onOpen: () => void
}): JSX.Element {
  const { entry, vod } = row
  const cover = vod?.pic || entry.cover || ''
  const title = vod?.name || entry.title
  const st = scoreText(def, entry.score)
  const meta = [vod ? '可播' : '点按搜索', entry.year].filter(Boolean).join(' · ')
  return (
    <button type="button" className={`disc-poster-card is-ext${vod ? ' can-play' : ''}`} onClick={onOpen}>
      <span className="disc-poster-pic">
        <span className={`disc-poster-no${entry.rank <= 3 ? ' top' : ''}`}>{entry.rank}</span>
        <Poster
          src={cover}
          name={title}
          year={entry.year}
          siteId={vod?.siteId}
          vodId={vod?.vodId}
          noBadge
          eager={entry.rank <= 18}
        />
      </span>
      <span className="disc-poster-name">{title}</span>
      <span className="disc-poster-meta">{meta}</span>
      <span className={`disc-poster-score${st ? '' : ' muted'}`}>{st || '暂无评分'}</span>
    </button>
  )
}

export function CategoryRankings({
  cat,
  items,
  mosaic = false,
  children
}: {
  cat: CatKey
  items: Vod[]
  /** 平板分类页：把榜单大卡与普通影片卡放进同一拼图网格（大卡靠左，右侧 2 张普通卡） */
  mosaic?: boolean
  children?: ReactNode
}): JSX.Element | null {
  const navigate = useNavigate()
  const layout = useLayout()
  const lite = useStore((s) => Boolean(s.settings.liteMode || s.settings.ultraLite))
  const defs = useMemo(() => rankingDefsForCat(cat), [cat])
  const isPhone = layout.effective === 'phone'
  const wideTablet = layout.effective === 'tablet' && layout.width >= 1100
  const miniCount = lite ? 3 : wideTablet ? 8 : layout.effective === 'tablet' || layout.width > layout.height ? 6 : 8

  const [charts, setCharts] = useState<Record<string, RankingChart>>(() => readRankingCache())
  const chartsRef = useRef(charts)
  chartsRef.current = charts
  const [loadingIds, setLoadingIds] = useState<Record<string, boolean>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [tick, setTick] = useState(0)
  const [resolved, setResolved] = useState<Record<string, Vod>>({})
  const resolvedRef = useRef(resolved)
  resolvedRef.current = resolved
  const startedResolveRef = useRef<Set<string>>(new Set())
  const [openId, setOpenId] = useState('')
  const [sheetView, setSheetView] = useState<'poster' | 'list'>(() => {
    try {
      return localStorage.getItem(SHEET_VIEW_KEY) === 'list' ? 'list' : 'poster'
    } catch {
      return 'poster'
    }
  })

  useEffect(() => {
    if (!defs.length) return
    let alive = true
    for (const def of defs) {
      setLoadingIds((prev) => ({
        ...prev,
        [def.id]: !(chartsRef.current[def.id]?.items?.length)
      }))
      setErrors((prev) => ({ ...prev, [def.id]: '' }))
      window.api
        .ranking(def.id, tick > 0)
        .then((chart) => {
          if (!alive) return
          setCharts((prev) => {
            const next = { ...prev, [def.id]: chart }
            writeRankingCache(next)
            return next
          })
        })
        .catch((e) => {
          if (!alive) return
          setErrors((prev) => ({ ...prev, [def.id]: String((e as Error)?.message ?? '榜单加载失败') }))
        })
        .finally(() => {
          if (!alive) return
          setLoadingIds((prev) => ({ ...prev, [def.id]: false }))
        })
    }
    return () => {
      alive = false
    }
  }, [defs, tick])

  const localIndex = useMemo(() => buildLocalIndex(items), [items])

  /** 每张榜单只补一批：把前几条当前片源没匹配到的片名丢给本地快搜，拿到可播 Vod 填迷你海报 */
  useEffect(() => {
    if (!defs.length) return
    for (const def of defs) {
      if (startedResolveRef.current.has(def.id)) continue
      const chart = charts[def.id]
      if (!chart?.items?.length) continue
      startedResolveRef.current.add(def.id)
      const used = new Set<string>()
      const todo: RankingEntry[] = []
      for (const entry of chart.items) {
        const key = `${def.id}|${entry.rank}`
        const localHit = matchVod(entry, localIndex, used)
        if (localHit) continue
        if (resolvedRef.current[key]) continue
        todo.push(entry)
        if (todo.length >= 12) break
      }
      if (!todo.length) continue
      const queries = todo.map((entry) => ({
        names: [entry.title, entry.originalTitle ?? '', ...(entry.aliases ?? [])].filter(Boolean),
        year: entry.year,
        translate: def.source === 'anilist'
      }))
      window.api
        .rankingResolve(queries)
        .then((list) => {
          if (!list?.length) return
          setResolved((prev) => {
            const next = { ...prev }
            todo.forEach((entry, i) => {
              const v = list[i]
              if (v) next[`${def.id}|${entry.rank}`] = v
            })
            return next
          })
        })
        .catch(() => {
          /* 匹配不到就保持空位，不阻塞其他内容 */
        })
    }
  }, [defs, charts, localIndex])

  const views = useMemo<ChartView[]>(() => {
    return defs.map((def) => {
      const rawChart = charts[def.id]
      const fallback = !rawChart?.items?.length ? buildLocalFallback(def, items) : null
      const chart = rawChart?.items?.length ? rawChart : fallback || rawChart
      const used = new Set<string>()
      const rows: RowView[] = []
      const matched: { entry: RankingEntry; vod: Vod }[] = []
      for (const entry of chart?.items ?? []) {
        let vod = matchVod(entry, localIndex, used)
        if (!vod) {
          const rv = resolved[`${def.id}|${entry.rank}`]
          const rid = rv ? `${rv.siteId}-${rv.vodId}` : ''
          if (rv && rid && !used.has(rid)) {
            used.add(rid)
            vod = rv
          }
        }
        rows.push({ entry, vod })
        if (vod) matched.push({ entry, vod })
      }
      const minis: { entry: RankingEntry; vod: Vod | null }[] = matched
        .slice(0, miniCount)
        .map(({ entry, vod }) => ({ entry, vod }))
      // 外部榜单有封面但本地暂未匹配到可播片源时，先用榜单封面占位，保证大卡不留空
      if (minis.length < miniCount) {
        const usedRanks = new Set(minis.map((m) => m.entry.rank))
        for (const entry of chart?.items ?? []) {
          if (minis.length >= miniCount) break
          if (!entry.cover || usedRanks.has(entry.rank)) continue
          usedRanks.add(entry.rank)
          minis.push({ entry, vod: null })
        }
      }
      return {
        def,
        chart,
        rows,
        matched,
        preview: matched.slice(0, 3),
        minis
      }
    })
  }, [defs, charts, localIndex, miniCount, resolved, items])

  const openView = openId ? views.find((v) => v.def.id === openId) ?? null : null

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

  if (!defs.length) return mosaic && children ? <>{children}</> : null

  const openVod = (v: Vod): void => {
    navigate(`/detail/${encodeURIComponent(v.siteId)}/${encodeURIComponent(v.vodId)}`, { state: v })
  }
  const openRow = (row: RowView): void => {
    setOpenId('')
    if (row.vod) openVod(row.vod)
    else navigate(`/search?wd=${encodeURIComponent(row.entry.title)}`)
  }
  const anyError = defs.some((d) => {
    if (!errors[d.id]) return false
    const view = views.find((v) => v.def.id === d.id)
    return !view?.chart?.items?.length
  })
  const anyStale = views.some((v) => v.chart?.stale)

  return (
    <>
      <section
        className={`home-showcase cat-rankings${mosaic ? ' is-rank-mosaic' : ''}`}
        aria-label="外部榜单"
      >
        {anyError || anyStale ? (
          <div className="home-showcase-stale" role="status">
            <span>{anyStale ? '榜单刷新失败，暂时显示上次内容' : '部分榜单暂时没拉到，可重试'}</span>
            <button type="button" onClick={() => setTick((n) => n + 1)}>
              重试
            </button>
          </div>
        ) : null}
        <div
          className={`home-showcase-grid cat-rankings-grid${
            mosaic ? ' is-mosaic is-rank-mosaic' : views.length === 1 ? ' is-single' : ''
          }`}
        >
          {views.map(({ def, chart, preview, minis }) => {
            const loading = Boolean(loadingIds[def.id]) && !chart?.items?.length
            const error = errors[def.id]
            const meta = chart?.items?.length
              ? `${def.sub} · ${chart.items.length} 部${chart.seeded ? ' · 离线快照' : chart.stale ? ' · 缓存' : ''}`
              : loading
                ? '正在同步榜单…'
                : error
                  ? '暂时没拉到榜单'
                  : '等待同步'
            return (
              <article className={`disc-card tone-${def.tone}`} key={def.id}>
                <div className="disc-card-surface">
                  <CardBackdrop
                    resetKey={minis.map(({ entry, vod }) => vod?.pic || entry.cover || '').join('|')}
                  />
                  <div className="disc-card-blur" />
                  <div className="disc-card-shade" />
                  <header className="disc-card-head">
                    <div className="disc-card-titlewrap">
                      <div className="disc-card-titles">
                        <h3 className="disc-card-title">{def.title}</h3>
                        <span className="disc-card-sub">{meta}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="disc-card-all"
                      disabled={!chart?.items?.length}
                      onClick={() => setOpenId(def.id)}
                      aria-label={`查看${def.title}全部榜单`}
                    >
                      全部 <Icon name="chevron-right" size={13} />
                    </button>
                  </header>
                  {minis.length ? (
                    <div
                      className={`disc-minis${minis.length >= 5 ? ' is-spread' : ''}`}
                      aria-label={`${def.title}榜单推荐`}
                    >
                      {minis.map(({ entry, vod }) => (
                        <ExtMiniCard
                          key={`rank-mini-${vod ? `${vod.siteId}-${vod.vodId}` : `ext-${entry.rank}`}`}
                          entry={entry}
                          vod={vod}
                          eager={false}
                          onOpen={() => {
                            if (vod) openVod(vod)
                            else navigate(`/search?wd=${encodeURIComponent(entry.title)}`)
                          }}
                        />
                      ))}
                    </div>
                  ) : (
                    <div className="cat-rankings-empty">
                      {loading ? (
                        <>
                          <span className="spin" /> 正在同步榜单…
                        </>
                      ) : error ? (
                        <button type="button" className="btn btn-sm" onClick={() => setTick((n) => n + 1)}>
                          <Icon name="refresh" size={12} /> 重试
                        </button>
                      ) : chart?.items?.length ? (
                        '榜单已更新，当前片源暂未匹配到可播条目'
                      ) : (
                        '暂未同步榜单'
                      )}
                    </div>
                  )}
                  {!isPhone ? (
                    <div className="disc-card-body">
                      {preview.length ? (
                        preview.map(({ entry, vod }) => (
                          <PreviewRow
                            key={`rank-row-${entry.rank}-${vod.siteId}-${vod.vodId}`}
                            def={def}
                            entry={entry}
                            vod={vod}
                            onOpen={() => openVod(vod)}
                          />
                        ))
                      ) : (
                        <div className="disc-card-empty">
                          {loading ? '正在同步榜单…' : error ? error : '暂无匹配片源'}
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>
              </article>
            )
          })}
          {mosaic ? children : null}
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
                className={`disc-sheet is-${sheetView} is-external`}
                role="dialog"
                aria-modal="true"
                aria-label={`${openView.def.title}榜单`}
              >
                <header className="disc-sheet-head">
                  <div className="disc-sheet-titling">
                    <h3>{openView.def.title}</h3>
                    <span>
                      {openView.def.sub} · 共 {openView.chart?.items.length ?? 0} 部 ·{' '}
                      {openView.chart?.sourceLabel || openView.def.sourceLabel}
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
                            localStorage.setItem(SHEET_VIEW_KEY, 'poster')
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
                            localStorage.setItem(SHEET_VIEW_KEY, 'list')
                          } catch {
                            /* ignore */
                          }
                        }}
                      >
                        列表
                      </button>
                    </div>
                    <button
                      type="button"
                      className="disc-sheet-close"
                      aria-label="关闭"
                      onClick={() => setOpenId('')}
                    >
                      <Icon name="close" size={18} />
                    </button>
                  </div>
                </header>
                {sheetView === 'poster' ? (
                  <div className="disc-poster-grid">
                    {openView.rows.map((row) => (
                      <SheetPosterCard
                        key={`ext-p-${row.entry.rank}`}
                        def={openView.def}
                        row={row}
                        onOpen={() => openRow(row)}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="disc-sheet-list">
                    {openView.rows.map((row, i) => (
                      <SheetRankRow
                        key={`ext-r-${row.entry.rank}`}
                        def={openView.def}
                        row={row}
                        index={i}
                        onOpen={() => openRow(row)}
                      />
                    ))}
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