import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Poster } from '@/components/Poster'
import { Icon } from '@/components/Icon'
import { useLongPress } from '@/components/DoubanMarkMenu'
import { fmtTime, relativeTime, watchPercent } from '@/lib/format'
import { loadLibrary, useStore } from '@/store'
import type { HistoryGroup } from '@shared/types'

type View = 'card' | 'list'

const VIEW_KEY = 'moviesmx.continue.view'

function removeHistory(group: HistoryGroup): void {
  const item = group.items[0]
  if (!item) return
  void window.api.library.removeHistory(item.siteId, item.vodId).then(() => void loadLibrary())
}

function ContinueCard({ group }: { group: HistoryGroup }): JSX.Element | null {
  const item = group.items[0]
  if (!item) return null
  const p = watchPercent(item)
  const press = useLongPress(
    { name: group.name },
    [{ label: '删除记录', danger: true, onClick: () => removeHistory(group) }]
  )
  return (
    <Link
      className="continue-card"
      to={`/play/${encodeURIComponent(item.siteId)}/${encodeURIComponent(item.vodId)}/${item.lineIndex}/${item.epIndex}?n=${encodeURIComponent(group.name)}`}
      {...press}
    >
      <div className="continue-poster">
        <Poster
          src={item.pic || group.pic}
          name={group.name}
          siteId={item.siteId}
          vodId={item.vodId}
          noBadge
        />
        <span className="continue-play">
          <Icon name="play" size={18} />
        </span>
        <span className="continue-ep">{item.epName || `第 ${item.epIndex + 1} 集`}</span>
        {p !== null ? (
          <span className="continue-bar">
            <span style={{ width: `${Math.max(2, p)}%` }} />
          </span>
        ) : null}
      </div>
      <div className="continue-title" title={group.name}>
        {group.name}
      </div>
      <div className="continue-sub">
        {item.duration > item.position ? `还剩 ${fmtTime(item.duration - item.position)}` : relativeTime(item.updatedAt)}
      </div>
    </Link>
  )
}

function ContinueRow({ group }: { group: HistoryGroup }): JSX.Element | null {
  const item = group.items[0]
  if (!item) return null
  const p = watchPercent(item)
  const press = useLongPress(
    { name: group.name },
    [{ label: '删除记录', danger: true, onClick: () => removeHistory(group) }]
  )
  return (
    <Link
      className="cw-row"
      to={`/play/${encodeURIComponent(item.siteId)}/${encodeURIComponent(item.vodId)}/${item.lineIndex}/${item.epIndex}?n=${encodeURIComponent(group.name)}`}
      {...press}
    >
      <span className="cw-c1 cw-title">
        <span className="cw-poster">
          <Poster
            src={item.pic || group.pic}
            name={group.name}
            siteId={item.siteId}
            vodId={item.vodId}
            noBadge
          />
        </span>
        <span className="cw-name">{group.name}</span>
      </span>
      <span className="cw-c2">{item.epName || `第 ${item.epIndex + 1} 集`}</span>
      <span className="cw-c3">
        {p !== null ? (
          <span className="cw-prog">
            <span className="cw-bar">
              <span style={{ width: `${Math.max(2, p)}%` }} />
            </span>
            <span className="cw-pct">{Math.round(p)}%</span>
          </span>
        ) : (
          <span className="muted">—</span>
        )}
      </span>
      <span className="cw-c4">{item.siteName || '—'}</span>
      <span className="cw-c5">{relativeTime(item.updatedAt)}</span>
      <span className="cw-c6">
        {item.duration > item.position ? `还剩 ${fmtTime(item.duration - item.position)}` : '已看完'}
      </span>
    </Link>
  )
}

export function Continue(): JSX.Element {
  const history = useStore((s) => s.history)
  const [view, setView] = useState<View>(() => (localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'card'))

  const pick = (v: View): void => {
    setView(v)
    localStorage.setItem(VIEW_KEY, v)
  }

  return (
    <div className="page">
      <div className="cat-bar">
        <h2 className="page-title">继续观看</h2>
        <div className="cat-tools">
          {history.length ? <span className="cat-count">{history.length} 部</span> : null}
          <div className="seg seg-sm" role="group" aria-label="展示方式">
            <button
              type="button"
              className={view === 'card' ? 'on' : ''}
              title="海报网格"
              onClick={() => pick('card')}
            >
              <Icon name="grid" size={14} /> 海报
            </button>
            <button
              type="button"
              className={view === 'list' ? 'on' : ''}
              title="列表：带上次观看时间、片源和进度"
              onClick={() => pick('list')}
            >
              <Icon name="list" size={14} /> 列表
            </button>
          </div>
        </div>
      </div>

      {history.length ? (
        view === 'card' ? (
          <div className="continue-grid">
            {history.map((group) => (
              <ContinueCard key={group.key} group={group} />
            ))}
          </div>
        ) : (
          <div className="cw-list">
            <div className="cw-head">
              <span className="cw-c1">影片</span>
              <span className="cw-c2">集数</span>
              <span className="cw-c3">进度</span>
              <span className="cw-c4">片源</span>
              <span className="cw-c5">上次观看</span>
              <span className="cw-c6" />
            </div>
            {history.map((group) => (
              <ContinueRow key={group.key} group={group} />
            ))}
          </div>
        )
      ) : (
        <div className="empty">
          <Icon name="continue" size={24} />
          <p>还没有播放记录，先去看一部。</p>
          <Link className="btn btn-primary" to="/">
            去首页
          </Link>
        </div>
      )}
    </div>
  )
}