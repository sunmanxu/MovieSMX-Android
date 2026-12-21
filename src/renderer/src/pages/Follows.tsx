import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import type { FollowItem, HistoryGroup } from '@shared/types'
import { Poster } from '@/components/Poster'
import { Icon } from '@/components/Icon'
import { useLongPress } from '@/components/DoubanMarkMenu'
import { relativeTime } from '@/lib/format'
import {
  checkFollowsNow,
  markFollowRead,
  muteFollow,
  refreshFollows,
  removeFollow,
  useStore
} from '@/store'

function watchedOf(history: HistoryGroup[], f: FollowItem): number {
  let max = 0
  for (const g of history) {
    for (const h of g.items) {
      if (h.siteId === f.siteId && h.vodId === f.vodId && h.epIndex >= 0) {
        max = Math.max(max, h.epIndex + 1)
      }
    }
  }
  return max
}

function detailState(f: FollowItem): Record<string, unknown> {
  return {
    siteId: f.siteId,
    siteName: f.siteName,
    vodId: f.vodId,
    name: f.name,
    pic: f.pic,
    remarks: f.remarks,
    typeName: f.typeName,
    year: '',
    area: '',
    lang: '',
    actor: '',
    director: '',
    content: '',
    score: ''
  }
}

function FollowCard({ f, watched }: { f: FollowItem; watched: number }): JSX.Element {
  const seen = Math.max(f.seenCount || 0, watched)
  const unread = !f.muted && f.latestCount > (f.readCount ?? 0)
  const epText = f.latestCount > 0 ? `第 ${f.latestCount} 集` : '集数未知'
  const remark = (f.lastRemarks || f.remarks || '').trim()
  const [busy, setBusy] = useState('')
  const press = useLongPress({
    name: f.name,
    year: String((f as FollowItem & { year?: string }).year ?? ''),
    doubanId: (f as FollowItem & { doubanId?: string }).doubanId
  })

  const run = (key: string, fn: () => Promise<void>): void => {
    if (busy) return
    setBusy(key)
    void fn().finally(() => setBusy(''))
  }

  return (
    <div className={`follow-card${unread ? ' has-update' : ''}${f.muted ? ' is-muted' : ''}`}>
      <Link
        className="follow-poster"
        to={`/detail/${encodeURIComponent(f.siteId)}/${encodeURIComponent(f.vodId)}`}
        state={detailState(f)}
        aria-label={`查看 ${f.name}`}
        {...press}
      >
        <Poster src={f.pic} name={f.name} siteId={f.siteId} vodId={f.vodId} noBadge />
        {unread ? <span className="follow-new">更新</span> : null}
        {f.muted ? <span className="follow-muted">已暂停</span> : null}
      </Link>
      <div className="follow-main">
        <Link
          className="follow-name"
          to={`/detail/${encodeURIComponent(f.siteId)}/${encodeURIComponent(f.vodId)}`}
          state={detailState(f)}
          title={f.name}
          {...press}
        >
          {f.name}
        </Link>
        <div className="follow-status">
          <span className={`follow-pill${unread ? ' hot' : ''}`}>
            {f.muted ? '提醒已暂停' : unread ? '有更新' : '已追平'}
          </span>
          <span className="follow-latest">
            {remark || epText}
            {remark && f.latestCount > 0 && !remark.includes(String(f.latestCount))
              ? ` · ${epText}`
              : ''}
          </span>
        </div>
        <div className="follow-meta">
          已看至 {seen > 0 ? `第 ${Math.min(seen, f.latestCount || seen)} 集` : '还未开始'}
          {f.siteName ? ` · ${f.siteName}` : ''}
          {f.lastCheckAt ? ` · ${relativeTime(f.lastCheckAt)}检查` : ''}
        </div>
        {f.error ? <div className="follow-err">片源检查失败：{f.error}</div> : null}
        <div className="follow-actions">
          <Link
            className={`btn btn-sm${unread ? ' btn-primary' : ''}`}
            to={`/detail/${encodeURIComponent(f.siteId)}/${encodeURIComponent(f.vodId)}`}
            state={detailState(f)}
          >
            <Icon name="play" size={12} /> {unread ? '看更新' : '查看'}
          </Link>
          {unread ? (
            <button
              type="button"
              className="btn btn-sm"
              title="标为已看（清除更新提醒）"
              disabled={!!busy}
              onClick={() => run('read', () => markFollowRead(f.siteId, f.vodId))}
            >
              已看
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-sm"
            title={f.muted ? '恢复追剧更新提醒' : '暂停追剧更新提醒'}
            disabled={!!busy}
            onClick={() => run('mute', () => muteFollow(f.siteId, f.vodId, !f.muted))}
          >
            {f.muted ? '恢复' : '暂停'}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-danger"
            disabled={!!busy}
            onClick={() => {
              if (window.confirm(`不再追《${f.name}》？`)) {
                run('remove', () => removeFollow(f.siteId, f.vodId))
              }
            }}
          >
            移除
          </button>
        </div>
      </div>
    </div>
  )
}

export function Follows(): JSX.Element {
  const follows = useStore((s) => s.follows)
  const history = useStore((s) => s.history)
  const [busy, setBusy] = useState(false)

  // 进页面顺手检查一遍：有更新直接亮出来
  useEffect(() => {
    void refreshFollows({ reload: true, check: true, silent: true })
  }, [])

  const { updates, rest } = useMemo(() => {
    const u: FollowItem[] = []
    const r: FollowItem[] = []
    for (const f of follows) {
      if (!f.muted && f.latestCount > (f.readCount ?? 0)) u.push(f)
      else r.push(f)
    }
    u.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    r.sort((a, b) => (b.updatedAt ?? b.lastCheckAt ?? 0) - (a.updatedAt ?? a.lastCheckAt ?? 0))
    return { updates: u, rest: r }
  }, [follows])

  const doCheck = (): void => {
    if (busy) return
    setBusy(true)
    void checkFollowsNow().finally(() => setBusy(false))
  }

  return (
    <div className="page follow-page">
      <div className="cat-bar">
        <h2 className="page-title">追剧</h2>
        <div className="cat-tools">
          {follows.length ? (
            <span className="cat-count">
              {follows.length} 部在追{updates.length ? ` · ${updates.length} 部有更新` : ''}
            </span>
          ) : null}
          <button type="button" className="btn btn-sm" disabled={busy || !follows.length} onClick={doCheck}>
            {busy ? <span className="spin" /> : <Icon name="refresh" size={13} />} 检查更新
          </button>
          <Link className="btn btn-sm" to="/settings" title="追剧提醒设置">
            <Icon name="bell" size={13} />
          </Link>
        </div>
      </div>

      {!follows.length ? (
        <div className="empty follow-empty">
          <Icon name="bell" size={28} />
          <p>还没有在追的剧。打开一部剧集 / 动漫 / 综艺的详情页，点底部的「追剧」，有新集数时就会在通知栏提醒你。</p>
          <Link className="btn btn-sm btn-primary" to="/">
            <Icon name="home" size={13} /> 去首页找剧
          </Link>
        </div>
      ) : (
        <>
          {updates.length ? (
            <section className="section follow-section">
              <div className="section-head">
                <h3 className="section-title">
                  <span className="follow-dot" /> 有更新
                </h3>
                <span className="section-more muted">{updates.length} 部</span>
              </div>
              <div className="follow-list">
                {updates.map((f) => (
                  <FollowCard key={`${f.siteId}:${f.vodId}`} f={f} watched={watchedOf(history, f)} />
                ))}
              </div>
            </section>
          ) : null}

          {rest.length ? (
            <section className="section follow-section">
              <div className="section-head">
                <h3 className="section-title">{updates.length ? '已追平 / 已暂停' : '在追的剧'}</h3>
                <span className="section-more muted">{rest.length} 部</span>
              </div>
              <div className="follow-list">
                {rest.map((f) => (
                  <FollowCard key={`${f.siteId}:${f.vodId}`} f={f} watched={watchedOf(history, f)} />
                ))}
              </div>
            </section>
          ) : null}

          <div className="follow-tip">
            追剧只比较片源最新集数是否变多，电影 / 单片不参与追更；后台检查受小米省电策略影响可能推迟，去
            <Link to="/settings"> 设置 → 追剧提醒</Link> 可调整间隔和通知权限。
          </div>
        </>
      )}
    </div>
  )
}