import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import type { VodBundle } from '@shared/types'
import { Poster } from '@/components/Poster'
import { Icon } from '@/components/Icon'
import { primeRatings } from '@/store'

export function Search(): JSX.Element {
  const [params] = useSearchParams()
  const wd = params.get('wd') ?? ''
  const [items, setItems] = useState<VodBundle[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    if (!wd.trim()) {
      setItems([])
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

      {!loading && !items.length && wd ? (
        <div className="empty">
          <Icon name="search" size={24} />
          <p>没搜到。换个片名试试，或者去「设置」确认站点都在线。</p>
        </div>
      ) : null}

      <div className="poster-grid">
        {items.map((bundle) => {
          const first = bundle.items[0]
          return (
            <Link
              className="result-card"
              key={`${first.siteId}-${first.vodId}`}
              to={`/detail/${encodeURIComponent(first.siteId)}/${encodeURIComponent(first.vodId)}`}
              state={first}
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
                {bundle.items.length > 1 ? (
                  <span className="result-badge">{bundle.items.length} 个源</span>
                ) : null}
              </div>
              <div className="result-name" title={bundle.name}>
                {bundle.name}
              </div>
              <div className="result-sub">
                {bundle.remarks || bundle.year || first.typeName || first.siteName}
              </div>
            </Link>
          )
        })}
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
