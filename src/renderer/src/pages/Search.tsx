import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import type { VodBundle } from '@shared/types'
import { Poster } from '@/components/Poster'
import { Icon } from '@/components/Icon'
import { primeRatings } from '@/store'
import { useLongPress } from '@/components/DoubanMarkMenu'

const RECENT_KEY = 'mx.recentSearch'
const RECENT_MAX = 8

function readRecent(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string').slice(0, RECENT_MAX) : []
  } catch {
    return []
  }
}

function SearchResultCard({ bundle }: { bundle: VodBundle }): JSX.Element {
  const first = bundle.items[0]
  const press = useLongPress({
    name: bundle.name,
    year: bundle.year,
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
          year={bundle.year}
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
        {[bundle.remarks, bundle.year].filter(Boolean).join(' · ') || first.typeName || first.siteName}
      </div>
    </Link>
  )
}

export function Search(): JSX.Element {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const wd = params.get('wd') ?? ''
  const [items, setItems] = useState<VodBundle[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [recent, setRecent] = useState<string[]>(readRecent)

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

  const sources = items.reduce((n, b) => n + b.items.length, 0)

  // 搜索结果里带年份，缓存过的角标一次点亮
  useEffect(() => {
    if (!items.length) return
    void primeRatings(items.map((b) => ({ name: b.name, year: b.year ?? '', sub: (b as { sub?: string }).sub ?? '' })))
  }, [items])

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">聚合搜索</h1>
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

      {!loading && !items.length && wd ? (
        <div className="empty">
          <Icon name="search" size={24} />
          <p>没搜到。换个片名试试，或者去「设置」确认站点都在线。</p>
        </div>
      ) : null}

      <div className="poster-grid">
        {items.map((bundle) => (
          <SearchResultCard key={`${bundle.items[0].siteId}-${bundle.items[0].vodId}`} bundle={bundle} />
        ))}
      </div>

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
