import { memo, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import type { Vod, VodBundle } from '@shared/types'
import { regionIdOf } from '@shared/catfilter'
import { Poster } from '@/components/Poster'
import { Icon } from '@/components/Icon'
import { primeRatings } from '@/store'
import { useLongPress } from '@/components/DoubanMarkMenu'

const RECENT_KEY = 'mx.recentSearch'
const RECENT_MAX = 8

type SortKey = 'default' | 'year_desc' | 'year_asc' | 'sources'
type YearKey = 'all' | '2020s' | '2010s' | '2000s' | 'older'
type TypeKey = 'all' | 'movie' | 'tv' | 'show' | 'anime' | 'doc'
type RegionKey = 'all' | 'cn' | 'west' | 'jpkr' | 'other'

const SORT_OPTIONS: Array<{ value: SortKey; label: string }> = [
  { value: 'default', label: '默认' },
  { value: 'year_desc', label: '年份 新→旧' },
  { value: 'year_asc', label: '年份 旧→新' },
  { value: 'sources', label: '来源最多' }
]

const YEAR_OPTIONS: Array<{ value: YearKey; label: string }> = [
  { value: 'all', label: '全部' },
  { value: '2020s', label: '2020 后' },
  { value: '2010s', label: '2010 年代' },
  { value: '2000s', label: '2000 年代' },
  { value: 'older', label: '更早' }
]

const TYPE_OPTIONS: Array<{ value: TypeKey; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'movie', label: '电影' },
  { value: 'tv', label: '剧集' },
  { value: 'show', label: '综艺' },
  { value: 'anime', label: '动漫' },
  { value: 'doc', label: '纪录片' }
]

const REGION_OPTIONS: Array<{ value: RegionKey; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'cn', label: '国产' },
  { value: 'west', label: '欧美' },
  { value: 'jpkr', label: '日韩' },
  { value: 'other', label: '其他' }
]

const DETAIL_YEAR_TIMEOUT = 7000
const detailYearCache = new Map<string, string>()
const detailYearInflight = new Map<string, Promise<string>>()

function yearKey(v: Vod): string {
  return `${v.siteId}/${v.vodId}`
}

function cleanYear(raw: unknown): string {
  const m = String(raw ?? '').match(/(?:19|20)\d{2}/)
  return m ? m[0] : ''
}

function inferYear(...texts: Array<string | undefined>): string {
  for (const raw of texts) {
    const text = String(raw ?? '')
      .replace(/\d{2,4}\s*[x×*]\s*\d{3,4}/gi, ' ')
      .replace(/\d{3,4}\s*[pP]\b/g, ' ')
    const m =
      text.match(/(?:19|20)\d{2}\s*年/) ||
      text.match(/[（(【\[]\s*((?:19|20)\d{2})\s*[）)】\]]/) ||
      text.match(/(?:^|[^\d])((?:19|20)\d{2})(?!\d)/)
    if (m) {
      const y = cleanYear(m[0])
      if (y) return y
    }
  }
  return ''
}

/** 年份优先级：接口显式年份 → 合并进来的其它源年份 → 详情接口补齐 → 片名/备注推断 */
function resolvedYearString(b: VodBundle, extraYears?: Record<string, string>): string {
  const own = cleanYear(b.year)
  if (own) return own
  for (const v of b.items) {
    const y = cleanYear(v.year)
    if (y) return y
  }
  const first = b.items[0]
  if (first && extraYears) {
    const fromDetail = extraYears[yearKey(first)]
    if (fromDetail) return fromDetail
  }
  return inferYear(b.name, b.remarks, ...b.items.map((v) => v.remarks))
}

function bundleYear(b: VodBundle, extraYears?: Record<string, string>): number | null {
  const s = resolvedYearString(b, extraYears)
  if (!s) return null
  const y = Number(s)
  return Number.isFinite(y) ? y : null
}

function fetchDetailYear(siteId: string, vodId: string, name: string, remarks: string): Promise<string> {
  const key = `${siteId}/${vodId}`
  const cached = detailYearCache.get(key)
  if (cached !== undefined) return Promise.resolve(cached)
  const pending = detailYearInflight.get(key)
  if (pending) return pending
  const task = Promise.race([
    window.api
      .detail(siteId, vodId)
      .then((d) => cleanYear(d?.year))
      .catch(() => ''),
    new Promise<string>((resolve) => window.setTimeout(() => resolve(''), DETAIL_YEAR_TIMEOUT))
  ]).then((explicit) => {
    const y = explicit || inferYear(name, remarks)
    detailYearCache.set(key, y)
    detailYearInflight.delete(key)
    return y
  })
  detailYearInflight.set(key, task)
  return task
}

function bundleType(b: VodBundle): TypeKey {
  const raw = `${b.items[0]?.typeName ?? ''} ${b.items[0]?.classes ?? ''}`.toLowerCase()
  if (!raw.trim()) return 'all'
  if (/纪录片|紀錄片|纪实|记录/.test(raw)) return 'doc'
  if (/综艺|真人秀|脱口秀|选秀|访谈/.test(raw)) return 'show'
  if (/动漫|动画|動畫|番剧|卡通/.test(raw)) return 'anime'
  // 先认「电视剧 / 连续剧」，再认带「片」的电影类型（剧情片、科幻片、喜剧片等）
  if (/电视剧|连续剧|短剧|剧集|电视/.test(raw)) return 'tv'
  if (/电影|電影|片/.test(raw)) return 'movie'
  if (/剧/.test(raw)) return 'tv'
  return 'all'
}

function bundleRegion(b: VodBundle): RegionKey {
  const id = regionIdOf(b.items[0]?.area)
  if (!id || id === 'other') return 'other'
  if (id === 'cn' || id === 'hk' || id === 'tw') return 'cn'
  if (id === 'jp' || id === 'kr') return 'jpkr'
  if (id === 'us' || id === 'gb' || id === 'fr' || id === 'de') return 'west'
  return 'other'
}

function matchesYear(b: VodBundle, filter: YearKey, extraYears?: Record<string, string>): boolean {
  if (filter === 'all') return true
  const y = bundleYear(b, extraYears)
  if (y === null) return false
  if (filter === '2020s') return y >= 2020
  if (filter === '2010s') return y >= 2010 && y <= 2019
  if (filter === '2000s') return y >= 2000 && y <= 2009
  return y < 2000
}

function readRecent(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string').slice(0, RECENT_MAX) : []
  } catch {
    return []
  }
}

const SearchResultCard = memo(function SearchResultCard({
  bundle,
  year
}: {
  bundle: VodBundle
  year: string
}): JSX.Element {
  const first = bundle.items[0]
  const press = useLongPress({
    name: bundle.name,
    year: year || bundle.year,
    sub: (bundle as VodBundle & { sub?: string }).sub,
    doubanId: (first as typeof first & { doubanId?: string }).doubanId
  })
  return (
    <Link
      className="result-card"
      to={`/detail/${encodeURIComponent(first.siteId)}/${encodeURIComponent(first.vodId)}`}
      state={first}
      {...press}
    >
      <div className="result-poster">
        <Poster
          src={bundle.pic}
          name={bundle.name}
          year={year || bundle.year}
          sub={(bundle as { sub?: string }).sub}
          siteId={first.siteId}
          vodId={first.vodId}
        />
        {bundle.items.length > 1 ? <span className="result-badge">{bundle.items.length} 个源</span> : null}
      </div>
      <div className="result-name" title={bundle.name}>
        {bundle.name}
      </div>
      <div className="result-sub">
        {[bundle.remarks, year || '年份未知'].filter(Boolean).join(' · ')}
      </div>
    </Link>
  )
})

/** 本站结果列表单独 memo：加载态、错误提示、最近搜索变化时不重建整批结果卡片 */
const SiteResults = memo(function SiteResults({
  items,
  extraYears
}: {
  items: VodBundle[]
  extraYears: Record<string, string>
}): JSX.Element {
  return (
    <div className="poster-grid">
      {items.map((bundle) => (
        <SearchResultCard
          key={`${bundle.items[0].siteId}-${bundle.items[0].vodId}`}
          bundle={bundle}
          year={resolvedYearString(bundle, extraYears)}
        />
      ))}
    </div>
  )
})

export function Search(): JSX.Element {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const wd = params.get('wd') ?? ''
  const [items, setItems] = useState<VodBundle[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [recent, setRecent] = useState<string[]>(readRecent)
  const [sort, setSort] = useState<SortKey>('default')
  const [yearFilter, setYearFilter] = useState<YearKey>('all')
  const [typeFilter, setTypeFilter] = useState<TypeKey>('all')
  const [regionFilter, setRegionFilter] = useState<RegionKey>('all')
  const [multiOnly, setMultiOnly] = useState(false)
  const [extraYears, setExtraYears] = useState<Record<string, string>>({})

  // 搜过一次就记下来，下次空着进来能点回去
  useEffect(() => {
    const q = wd.trim()
    if (!q) return
    setRecent((prev) => {
      const next = [q, ...prev.filter((x) => x !== q)].slice(0, RECENT_MAX)
      try {
        localStorage.setItem(RECENT_KEY, JSON.stringify(next))
      } catch {
        /* 存储满了就算了，不打断搜索 */
      }
      return next
    })
  }, [wd])

  const clearRecent = (): void => {
    try {
      localStorage.removeItem(RECENT_KEY)
    } catch {
      /* ignore */
    }
    setRecent([])
  }

  useEffect(() => {
    let alive = true
    // 换关键词时重置筛选，避免把上一个词的条件带过来
    setSort('default')
    setYearFilter('all')
    setTypeFilter('all')
    setRegionFilter('all')
    setMultiOnly(false)
    if (!wd.trim()) {
      setItems([])
      setLoading(false)
      setError('')
      return
    }
    setLoading(true)
    setError('')
    const streamId = `${Date.now()}-${Math.random()}`
    const off = window.api.onSearchChunk((sid, list) => {
      if (alive && sid === streamId) setItems(list)
    })
    window.api
      .search(wd, streamId)
      .then((list) => {
        if (alive) setItems(list)
      })
      .catch((err: Error) => {
        if (alive) setError(err.message)
      })
      .finally(() => {
        if (alive) setLoading(false)
        off()
      })
    return () => {
      alive = false
      off()
    }
  }, [wd])

  // 搜索列表接口经常不带年份，后台用详情接口把缺的年份慢慢补齐；只补当前结果里缺年份的片
  useEffect(() => {
    if (!items.length) return
    let disposed = false
    let flushTimer: number | null = null
    const seed: Record<string, string> = {}
    const jobs: Array<{ key: string; siteId: string; vodId: string; name: string; remarks: string }> = []
    for (const bundle of items) {
      if (bundleYear(bundle)) continue
      const first = bundle.items[0]
      if (!first) continue
      const key = yearKey(first)
      const cached = detailYearCache.get(key)
      if (cached) {
        seed[key] = cached
        continue
      }
      if (cached === '') continue
      jobs.push({ key, siteId: first.siteId, vodId: first.vodId, name: bundle.name, remarks: bundle.remarks })
    }
    if (Object.keys(seed).length) {
      setExtraYears((prev) => ({ ...prev, ...seed }))
    }
    if (!jobs.length) return

    let started = false
    const timer = window.setTimeout(() => {
      if (disposed || started) return
      started = true
      let next = 0
      const buffer: Record<string, string> = {}
      const push = (key: string, y: string): void => {
        buffer[key] = y
        if (flushTimer !== null) return
        flushTimer = window.setTimeout(() => {
          flushTimer = null
          const patch = { ...buffer }
          for (const k of Object.keys(buffer)) delete buffer[k]
          if (!disposed) setExtraYears((prev) => ({ ...prev, ...patch }))
        }, 150)
      }
      const worker = async (): Promise<void> => {
        while (!disposed) {
          const job = jobs[next++]
          if (!job) return
          const y = await fetchDetailYear(job.siteId, job.vodId, job.name, job.remarks)
          if (y && !disposed) push(job.key, y)
        }
      }
      const concurrency = Math.min(6, jobs.length)
      for (let i = 0; i < concurrency; i++) void worker()
    }, 450)

    return () => {
      disposed = true
      window.clearTimeout(timer)
      if (flushTimer !== null) window.clearTimeout(flushTimer)
    }
  }, [items])

  const sources = useMemo(() => items.reduce((n, b) => n + b.items.length, 0), [items])

  const filterActive =
    sort !== 'default' ||
    yearFilter !== 'all' ||
    typeFilter !== 'all' ||
    regionFilter !== 'all' ||
    multiOnly

  const resetFilters = (): void => {
    setSort('default')
    setYearFilter('all')
    setTypeFilter('all')
    setRegionFilter('all')
    setMultiOnly(false)
  }

  const visibleItems = useMemo(() => {
    const filtered = items.filter((b) => {
      if (multiOnly && b.items.length < 2) return false
      if (!matchesYear(b, yearFilter, extraYears)) return false
      if (typeFilter !== 'all' && bundleType(b) !== typeFilter) return false
      if (regionFilter !== 'all' && bundleRegion(b) !== regionFilter) return false
      return true
    })
    if (sort === 'default') return filtered
    return [...filtered].sort((a, b) => {
      if (sort === 'sources') {
        return (
          b.items.length - a.items.length ||
          (bundleYear(b, extraYears) ?? 0) - (bundleYear(a, extraYears) ?? 0)
        )
      }
      const ya = bundleYear(a, extraYears)
      const yb = bundleYear(b, extraYears)
      if (ya === null && yb === null) return 0
      if (ya === null) return 1
      if (yb === null) return -1
      if (ya !== yb) return sort === 'year_desc' ? yb - ya : ya - yb
      return b.items.length - a.items.length
    })
  }, [items, multiOnly, regionFilter, sort, typeFilter, yearFilter, extraYears])

  // 搜索结果里带年份，缓存过的角标一次点亮
  useEffect(() => {
    if (!items.length) return
    void primeRatings(
      items.map((b) => ({
        name: b.name,
        year: resolvedYearString(b, extraYears),
        sub: (b as { sub?: string }).sub ?? ''
      }))
    )
    // 年份补全只影响展示/筛选，不必每补一批就重复预热整页角标
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items])

  return (
    <div className="page">
      <div className="page-head search-head">
        <div className="search-head-main">
          <div className="search-title-row">
            <h1 className="page-title">聚合搜索</h1>
            {items.length ? (
              <div className="search-phone-sorts" role="group" aria-label="按年份排序">
                <button
                  type="button"
                  className={`search-filter-chip${sort === 'year_desc' ? ' on' : ''}`}
                  aria-pressed={sort === 'year_desc'}
                  title="再点一次恢复默认排序"
                  onClick={() => setSort((s) => (s === 'year_desc' ? 'default' : 'year_desc'))}
                >
                  年份 新→旧
                </button>
                <button
                  type="button"
                  className={`search-filter-chip${sort === 'year_asc' ? ' on' : ''}`}
                  aria-pressed={sort === 'year_asc'}
                  title="再点一次恢复默认排序"
                  onClick={() => setSort((s) => (s === 'year_asc' ? 'default' : 'year_asc'))}
                >
                  年份 旧→新
                </button>
              </div>
            ) : null}
          </div>
          <p className="page-sub">
            {!wd
              ? '在顶部输入片名回车'
              : items.length
                ? `「${wd}」· ${items.length} 部片 · ${sources} 个来源${loading ? ' · 还在搜其他站点…' : ''}`
                : loading
                  ? '正在同时问所有站点…'
                  : `「${wd}」没搜到`}
          </p>
        </div>
      </div>

      {error ? <div className="notice error">搜索失败：{error}</div> : null}

      {!wd && recent.length ? (
        <div className="search-recent">
          <div className="search-recent-head">
            <span>最近搜索</span>
            <button type="button" className="link-btn" onClick={clearRecent}>
              清空
            </button>
          </div>
          <div className="chip-row">
            {recent.map((q) => (
              <button
                type="button"
                className="chip"
                key={q}
                title={q}
                onClick={() => navigate(`/search?wd=${encodeURIComponent(q)}`)}
              >
                {q}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {items.length ? (
        <div className="search-filters" role="group" aria-label="搜索结果筛选">
          <div className="search-filter-group">
            <span className="search-filter-label">排序</span>
            <div className="search-filter-chips">
              {SORT_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`search-filter-chip${sort === opt.value ? ' on' : ''}`}
                  onClick={() => setSort(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="search-filter-group">
            <span className="search-filter-label">年份</span>
            <div className="search-filter-chips">
              {YEAR_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`search-filter-chip${yearFilter === opt.value ? ' on' : ''}`}
                  onClick={() => setYearFilter(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="search-filter-group">
            <span className="search-filter-label">类型</span>
            <div className="search-filter-chips">
              {TYPE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`search-filter-chip${typeFilter === opt.value ? ' on' : ''}`}
                  onClick={() => setTypeFilter(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="search-filter-group">
            <span className="search-filter-label">地区</span>
            <div className="search-filter-chips">
              {REGION_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`search-filter-chip${regionFilter === opt.value ? ' on' : ''}`}
                  onClick={() => setRegionFilter(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="search-filter-group">
            <span className="search-filter-label">范围</span>
            <div className="search-filter-chips">
              <button
                type="button"
                className={`search-filter-chip${multiOnly ? ' on' : ''}`}
                title="只看有 2 个及以上站点来源的结果"
                aria-pressed={multiOnly}
                onClick={() => setMultiOnly((v) => !v)}
              >
                只看多源
              </button>
            </div>
          </div>

          {filterActive ? (
            <>
              <button type="button" className="search-filter-reset" onClick={resetFilters}>
                重置
              </button>
              <span className="search-filter-count">
                {visibleItems.length} / {items.length} 部
              </span>
            </>
          ) : null}
        </div>
      ) : null}

      {!loading && !items.length && wd ? (
        <div className="empty">
          <Icon name="search" size={24} />
          <p>没搜到。换个片名试试，或者去「设置」确认站点都在线。</p>
        </div>
      ) : null}

      {items.length > 0 && !visibleItems.length && filterActive ? (
        <div className="empty">
          <Icon name="search" size={24} />
          <p>当前筛选条件下没有匹配结果。</p>
          <button type="button" className="btn btn-sm" onClick={resetFilters}>
            重置筛选
          </button>
        </div>
      ) : null}

      <SiteResults items={visibleItems} extraYears={extraYears} />

      {loading && !items.length ? (
        <div className="poster-grid">
          {Array.from({ length: 10 }, (_, i) => (
            <div className="result-card" key={i}>
              <span className="skeleton sk-poster" />
              <span className="skeleton sk-line" style={{ marginTop: 8 }} />
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}