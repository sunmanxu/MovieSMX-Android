import { useEffect, useMemo, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import type { FavoriteItem, FollowItem, HistoryGroup, HistoryItem } from '@shared/types'
import { Poster } from '@/components/Poster'
import { Icon } from '@/components/Icon'
import { useLongPress, type DoubanMarkExtra } from '@/components/DoubanMarkMenu'
import { fmtTime, relativeTime, watchPercent } from '@/lib/format'
import {
  checkFollowsNow,
  loadLibrary,
  markFollowRead,
  muteFollow,
  refreshFollows,
  removeFollow,
  useStore
} from '@/store'

type View = 'card' | 'list'
type Tab = 'all' | 'follow' | 'history' | 'fav'

const VIEW_KEY = 'moviesmx.continue.view'

const TABS: { key: Tab; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'follow', label: '追剧中' },
  { key: 'history', label: '最近观看' },
  { key: 'fav', label: '收藏' }
]

const EMPTY_TIP: Record<Tab, string> = {
  all: '还没有播放记录、追剧或收藏，先去找一部片。',
  follow: '还没追剧。打开剧集、动漫或综艺详情页点「追剧」，有新集时会在这里亮橙边提醒。',
  history: '还没有播放记录，先去看一部。',
  fav: '还没收藏。详情页点一下「收藏」就会出现在这里。'
}

type FollowRuntime = FollowItem & {
  year?: string
  area?: string
  lineIndex?: number
  latestEpisodes?: number
  lineEpisodes?: number
  doubanId?: string
}
type FavoriteRuntime = FavoriteItem & {
  year?: string
  area?: string
  typeName?: string
  doubanId?: string
}

interface Entry {
  key: string
  name: string
  year?: string
  pic: string
  siteId: string
  vodId: string
  siteName?: string
  history?: { group: HistoryGroup; item: HistoryItem }
  follow?: FollowRuntime
  favorite?: FavoriteRuntime
  updatedAt: number
}

function parseTab(search: string): Tab {
  const v = new URLSearchParams(search).get('tab')
  return v === 'follow' || v === 'history' || v === 'fav' ? v : 'all'
}

function normTitle(s: string): string {
  return s
    .replace(/[\s·・:：\-—()（）.\[\]【】!！?？,，'"“”‘’《》<>]/g, '')
    .toLowerCase()
}

function followHasUpdate(f: FollowItem | undefined): boolean {
  return Boolean(f && !f.muted && f.latestCount > (f.readCount ?? 0))
}

function followStateText(f: FollowItem): string {
  if (f.muted) return '已暂停'
  return followHasUpdate(f) ? '有更新' : '已追平'
}

function latestEpisodeText(f: FollowItem): string {
  const remark = (f.lastRemarks || f.remarks || '').trim()
  const epText = f.latestCount > 0 ? `第 ${f.latestCount} 集` : '集数未知'
  return remark ? `${remark}${f.latestCount > 0 && !remark.includes(String(f.latestCount)) ? ` · ${epText}` : ''}` : epText
}

function buildEntries(
  history: HistoryGroup[],
  follows: FollowItem[],
  favorites: FavoriteItem[]
): Entry[] {
  const entries: Entry[] = []
  const buckets = new Map<string, Entry[]>()

  const put = (seed: Entry): void => {
    const normalized = normTitle(seed.name)
    const yr = (seed.year || '').trim().slice(0, 4)
    let cur: Entry | undefined
    if (!normalized) {
      cur = entries.find((e) => e.siteId === seed.siteId && e.vodId === seed.vodId)
    } else {
      const list = buckets.get(normalized) || []
      cur = list.find((e) => !yr || !(e.year || '').trim() || (e.year || '').trim().slice(0, 4) === yr)
      if (!cur) {
        const created: Entry = { ...seed, key: `${seed.siteId}:${seed.vodId}` }
        list.push(created)
        buckets.set(normalized, list)
        entries.push(created)
        return
      }
    }
    if (!cur) {
      const created: Entry = { ...seed, key: `${seed.siteId}:${seed.vodId}` }
      entries.push(created)
      return
    }
    if (!cur.history && seed.history) cur.history = seed.history
    if (!cur.follow && seed.follow) cur.follow = seed.follow
    if (!cur.favorite && seed.favorite) cur.favorite = seed.favorite
    if (!cur.pic && seed.pic) cur.pic = seed.pic
    if (!cur.year && seed.year) cur.year = seed.year
    if (!cur.siteName && seed.siteName) cur.siteName = seed.siteName
  }

  for (const group of history) {
    const item = group.items[0]
    if (!item) continue
    put({
      key: '',
      name: group.name,
      year: (item as HistoryItem & { year?: string }).year,
      pic: item.pic || group.pic,
      siteId: item.siteId,
      vodId: item.vodId,
      siteName: item.siteName,
      history: { group, item },
      updatedAt: item.updatedAt || 0
    })
  }
  for (const it of follows) {
    const f = it as FollowRuntime
    put({
      key: '',
      name: f.name,
      year: f.year,
      pic: f.pic,
      siteId: f.siteId,
      vodId: f.vodId,
      siteName: f.siteName,
      follow: f,
      updatedAt: f.lastCheckAt || f.updatedAt || f.addedAt || 0
    })
  }
  for (const it of favorites) {
    const fav = it as FavoriteRuntime
    put({
      key: '',
      name: fav.name,
      year: fav.year,
      pic: fav.pic,
      siteId: fav.siteId,
      vodId: fav.vodId,
      siteName: fav.siteName,
      favorite: fav,
      updatedAt: fav.addedAt || 0
    })
  }

  for (const entry of entries) {
    entry.updatedAt = entryTime(entry)
  }
  return entries
}

function historyPlayPath(item: HistoryItem, name: string): string {
  return `/play/${encodeURIComponent(item.siteId)}/${encodeURIComponent(item.vodId)}/${item.lineIndex}/${item.epIndex}?n=${encodeURIComponent(name)}`
}

function followPlayableCount(f: FollowRuntime): number {
  return Math.max(
    Number(f.latestCount) || 0,
    Number(f.latestEpisodes) || 0,
    Number(f.lineEpisodes) || 0
  )
}

function followPlayPath(f: FollowRuntime): string | null {
  const total = followPlayableCount(f)
  if (total <= 0) return null
  const lineIdx = Math.max(0, Number(f.lineIndex) || 0)
  return `/play/${encodeURIComponent(f.siteId)}/${encodeURIComponent(f.vodId)}/${lineIdx}/${total - 1}?n=${encodeURIComponent(f.name)}`
}

function detailPath(siteId: string, vodId: string): string {
  return `/detail/${encodeURIComponent(siteId)}/${encodeURIComponent(vodId)}`
}

function followDetailState(f: FollowRuntime): Record<string, unknown> {
  return {
    siteId: f.siteId,
    siteName: f.siteName || '',
    vodId: f.vodId,
    name: f.name,
    pic: f.pic || '',
    remarks: f.remarks || '',
    typeName: f.typeName || '',
    year: f.year || '',
    area: f.area || '',
    lang: '',
    actor: '',
    director: '',
    content: '',
    score: ''
  }
}

function favoriteDetailState(f: FavoriteRuntime): Record<string, unknown> {
  return {
    siteId: f.siteId,
    siteName: f.siteName || '',
    vodId: f.vodId,
    name: f.name,
    pic: f.pic || '',
    remarks: f.remarks || '',
    typeName: f.typeName || '',
    year: f.year || '',
    area: f.area || '',
    lang: '',
    actor: '',
    director: '',
    content: '',
    score: f.score || ''
  }
}

function targetOf(e: Entry): { to: string; state?: Record<string, unknown> } {
  if (e.history) return { to: historyPlayPath(e.history.item, e.name) }
  if (e.follow) {
    const play = followPlayPath(e.follow)
    if (play) return { to: play }
    return { to: detailPath(e.follow.siteId, e.follow.vodId), state: followDetailState(e.follow) }
  }
  if (e.favorite) {
    return { to: detailPath(e.favorite.siteId, e.favorite.vodId), state: favoriteDetailState(e.favorite) }
  }
  return { to: '/continue' }
}

function canPlay(e: Entry): boolean {
  return Boolean(e.history) || Boolean(e.follow && followPlayableCount(e.follow) > 0)
}

function entryTime(e: Entry): number {
  return Math.max(
    e.history?.item.updatedAt || 0,
    e.follow?.lastCheckAt || e.follow?.updatedAt || e.follow?.addedAt || 0,
    e.favorite?.addedAt || 0
  )
}

function entrySub(e: Entry): string {
  const bits: string[] = []
  if (e.history) {
    const item = e.history.item
    bits.push(
      item.duration > item.position ? `还剩 ${fmtTime(item.duration - item.position)}` : relativeTime(item.updatedAt)
    )
  }
  if (e.follow) {
    bits.push(followStateText(e.follow))
  }
  if (!e.history && e.favorite) {
    bits.push(e.favorite.remarks || e.siteName || '已收藏')
  }
  return bits.filter(Boolean).join(' · ') || '—'
}

function entryStatus(e: Entry): string {
  const bits: string[] = []
  if (e.follow) bits.push(`追剧 · ${followStateText(e.follow)}`)
  if (e.history) bits.push('看过')
  if (e.favorite) bits.push('收藏')
  return bits.join(' · ') || '—'
}

function entryNote(e: Entry): string {
  if (e.history) {
    const item = e.history.item
    return item.duration > item.position ? `还剩 ${fmtTime(item.duration - item.position)}` : '已看完'
  }
  if (e.follow) {
    const f = e.follow
    return f.latestCount > 0 ? `最新第 ${f.latestCount} 集` : latestEpisodeText(f)
  }
  if (e.favorite) return e.favorite.remarks || '已收藏'
  return '—'
}

function EntryFlags({ entry }: { entry: Entry }): JSX.Element | null {
  const f = entry.follow
  const hasUpdate = followHasUpdate(f)
  if (!f && !entry.favorite && !hasUpdate) return null
  return (
    <span className="ucc-flags">
      {f ? (
        <span
          className={`ucc-badge is-follow${f.muted ? ' is-paused' : ''}`}
          title={`追剧状态：${followStateText(f)}`}
        >
          追剧
        </span>
      ) : null}
      {hasUpdate ? <span className="ucc-badge is-update">新集</span> : null}
      {f?.error ? (
        <span className="ucc-badge is-error" title={`片源检查失败：${f.error}`}>
          异常
        </span>
      ) : null}
      {entry.favorite ? <span className="ucc-badge is-fav">收藏</span> : null}
    </span>
  )
}

function removeHistory(group: HistoryGroup): void {
  // 一张继续观看卡可能合并了多个站点/片源的同名历史；按 (siteId, vodId) 去重后整组删除，
  // 避免只删当前展示的一条、下一条又顶上来还需要再删一次。
  const pairs = new Map<string, { siteId: string; vodId: string }>()
  for (const h of group.items) {
    const key = `${h.siteId}\u0000${h.vodId}`
    if (!pairs.has(key)) pairs.set(key, { siteId: h.siteId, vodId: h.vodId })
  }
  if (!pairs.size) return
  void Promise.all(
    [...pairs.values()].map(({ siteId, vodId }) => window.api.library.removeHistory(siteId, vodId))
  ).then(() => void loadLibrary())
}

function dropFavorite(f: FavoriteItem): void {
  void window.api.library.removeFavorite(f.siteId, f.vodId).then(() => void loadLibrary())
}

function entryExtras(entry: Entry): DoubanMarkExtra[] {
  const extras: DoubanMarkExtra[] = []
  const f = entry.follow
  if (f) {
    if (followHasUpdate(f)) {
      extras.push({
        label: '标记已看',
        onClick: () => {
          void markFollowRead(f.siteId, f.vodId)
        }
      })
    }
    extras.push({
      label: f.muted ? '恢复追剧提醒' : '暂停追剧提醒',
      onClick: () => {
        void muteFollow(f.siteId, f.vodId, !f.muted)
      }
    })
  }
  if (f) {
    extras.push({
      label: '移除追剧',
      danger: true,
      onClick: () => {
        void removeFollow(f.siteId, f.vodId)
      }
    })
  }
  if (entry.history) {
    const group = entry.history.group
    extras.push({ label: '删除观看记录', danger: true, pinTop: true, onClick: () => removeHistory(group) })
  }
  if (entry.favorite) {
    const fav = entry.favorite
    extras.push({ label: '取消收藏', danger: true, onClick: () => dropFavorite(fav) })
  }
  return extras
}

function entryCardRef(entry: Entry): { name: string; year?: string; doubanId?: string } {
  return {
    name: entry.name,
    year: entry.year,
    doubanId: entry.follow?.doubanId || entry.favorite?.doubanId
  }
}

function ContinueCard({ entry }: { entry: Entry }): JSX.Element {
  const target = targetOf(entry)
  const h = entry.history
  const p = h ? watchPercent(h.item) : null
  const hasUpdate = followHasUpdate(entry.follow)
  const muted = Boolean(entry.follow?.muted)
  const hasFlags = Boolean(entry.follow || entry.favorite || hasUpdate)
  const press = useLongPress(entryCardRef(entry), entryExtras(entry))
  const sub = entrySub(entry)
  return (
    <Link
      className={`continue-card${hasUpdate ? ' has-update' : ''}${hasFlags ? ' has-flags' : ''}${muted ? ' is-muted' : ''}`}
      to={target.to}
      state={target.state}
      title={sub === '—' ? entry.name : `${entry.name} · ${sub}`}
      {...press}
    >
      <div className="continue-poster">
        <Poster src={entry.pic} name={entry.name} siteId={entry.siteId} vodId={entry.vodId} noBadge />
        {h ? (
          <span className="continue-ep">{h.item.epName || `第 ${h.item.epIndex + 1} 集`}</span>
        ) : null}
        <EntryFlags entry={entry} />
        {canPlay(entry) ? (
          <span className="continue-play">
            <Icon name="play" size={18} />
          </span>
        ) : null}
        {p !== null ? (
          <span className="continue-bar">
            <span style={{ width: `${Math.max(2, p)}%` }} />
          </span>
        ) : null}
      </div>
      <div className="continue-title">{entry.name}</div>
      <div className="continue-sub" title={sub}>
        {sub}
      </div>
    </Link>
  )
}

function ContinueRow({ entry }: { entry: Entry }): JSX.Element {
  const target = targetOf(entry)
  const h = entry.history
  const p = h ? watchPercent(h.item) : null
  const f = entry.follow
  const seen = f ? Number(f.seenCount) || 0 : 0
  const latest = f ? Number(f.latestCount) || 0 : 0
  const press = useLongPress(entryCardRef(entry), entryExtras(entry))
  return (
    <Link className="cw-row" to={target.to} state={target.state} {...press}>
      <span className="cw-c1 cw-title">
        <span className="cw-poster">
          <Poster src={entry.pic} name={entry.name} siteId={entry.siteId} vodId={entry.vodId} noBadge />
        </span>
        <span className="cw-name">{entry.name}</span>
      </span>
      <span className="cw-c2">{entryStatus(entry)}</span>
      <span className="cw-c3">
        {p !== null ? (
          <span className="cw-prog">
            <span className="cw-bar">
              <span style={{ width: `${Math.max(2, p)}%` }} />
            </span>
            <span className="cw-pct">{Math.round(p)}%</span>
          </span>
        ) : f ? (
          <span className="muted">{seen > 0 ? `看到第 ${seen} 集` : latest > 0 ? `最新第 ${latest} 集` : '—'}</span>
        ) : (
          <span className="muted">—</span>
        )}
      </span>
      <span className="cw-c4">
        {entry.history?.item.siteName || f?.siteName || entry.favorite?.siteName || '—'}
      </span>
      <span className="cw-c5">{relativeTime(entryTime(entry))}</span>
      <span className="cw-c6">{entryNote(entry)}</span>
    </Link>
  )
}

export function Continue(): JSX.Element {
  const location = useLocation()
  const navigate = useNavigate()
  const history = useStore((s) => s.history)
  const follows = useStore((s) => s.follows)
  const favorites = useStore((s) => s.favorites)
  const [view, setView] = useState<View>(() => (localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'card'))
  const [tab, setTab] = useState<Tab>(() => parseTab(location.search))
  const [checking, setChecking] = useState(false)

  // 进页面刷一次追剧和片库即可；切 Tab 只改地址参数，不重复触发网络检查
  useEffect(() => {
    void refreshFollows({ reload: true, check: true, silent: true })
    void loadLibrary()
  }, [])

  useEffect(() => {
    setTab(parseTab(location.search))
  }, [location.search])

  const entries = useMemo(() => buildEntries(history, follows, favorites), [history, follows, favorites])

  const counts = useMemo(
    () => ({
      all: entries.length,
      follow: entries.filter((e) => e.follow).length,
      history: entries.filter((e) => e.history).length,
      fav: entries.filter((e) => e.favorite).length
    }),
    [entries]
  )

  const visible = useMemo(() => {
    let list = entries
    if (tab === 'follow') list = list.filter((e) => e.follow)
    else if (tab === 'history') list = list.filter((e) => e.history)
    else if (tab === 'fav') list = list.filter((e) => e.favorite)
    const sortAt = (e: Entry): number => {
      if (tab === 'history') return e.history?.item.updatedAt || 0
      if (tab === 'follow') return e.follow?.lastCheckAt || e.follow?.updatedAt || e.follow?.addedAt || 0
      if (tab === 'fav') return e.favorite?.addedAt || 0
      return entryTime(e)
    }
    return [...list].sort((a, b) => {
      const ua = followHasUpdate(a.follow) ? 1 : 0
      const ub = followHasUpdate(b.follow) ? 1 : 0
      if (ua !== ub) return ub - ua
      return sortAt(b) - sortAt(a)
    })
  }, [entries, tab])

  const updateCount = follows.filter((f) => followHasUpdate(f)).length
  const lastCheck = follows.reduce((max, f) => Math.max(max, f.lastCheckAt || 0), 0)

  const pick = (v: View): void => {
    setView(v)
    localStorage.setItem(VIEW_KEY, v)
  }

  const pickTab = (k: Tab): void => {
    setTab(k)
    const target = k === 'all' ? '/continue' : `/continue?tab=${k}`
    if (`${location.pathname}${location.search}` !== target) navigate(target, { replace: true })
    document.querySelector('.app-content')?.scrollTo({ top: 0 })
  }

  const doCheck = (): void => {
    if (checking) return
    setChecking(true)
    void checkFollowsNow().finally(() => setChecking(false))
  }

  const lastCheckTitle = lastCheck ? `上次检查：${new Date(lastCheck).toLocaleString()}` : ''

  return (
    <div className="page follow-page continue-page">
      <div className="cat-bar continue-head">
        <div className="continue-titlebar">
          <h2 className="page-title">继续观看</h2>
          <div className="seg seg-sm continue-filter" role="group" aria-label="片单筛选">
            {TABS.map((t) => (
              <button
                type="button"
                key={t.key}
                className={tab === t.key ? 'on' : ''}
                aria-pressed={tab === t.key}
                onClick={() => pickTab(t.key)}
              >
                {t.label}
                {counts[t.key] > 0 ? <span className="seg-n">{counts[t.key]}</span> : null}
              </button>
            ))}
          </div>
        </div>
        <div className="cat-tools">
          {visible.length ? (
            <span className="cat-count">
              {visible.length} 部{updateCount ? ` · ${updateCount} 部有更新` : ''}
            </span>
          ) : null}
          {lastCheck ? (
            <span className="cat-count continue-last-check" title={lastCheckTitle}>
              上次检查 {relativeTime(lastCheck)}
            </span>
          ) : null}
          <button
            type="button"
            className="btn btn-sm follow-check-btn"
            disabled={checking || !follows.length}
            title={lastCheck ? lastCheckTitle : '检查追的剧有没有新集'}
            onClick={doCheck}
          >
            {checking ? <span className="spin" /> : <Icon name="refresh" size={13} />}
            {checking ? '检查中…' : '检查更新'}
          </button>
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
              title="列表：带状态、进度、片源和最近时间"
              onClick={() => pick('list')}
            >
              <Icon name="list" size={14} /> 列表
            </button>
          </div>
        </div>
      </div>

      {visible.length ? (
        view === 'card' ? (
          <div className="continue-grid">
            {visible.map((entry) => (
              <ContinueCard key={entry.key} entry={entry} />
            ))}
          </div>
        ) : (
          <div className="cw-list">
            <div className="cw-head">
              <span className="cw-c1">影片</span>
              <span className="cw-c2">状态</span>
              <span className="cw-c3">进度</span>
              <span className="cw-c4">片源</span>
              <span className="cw-c5">最近</span>
              <span className="cw-c6">备注</span>
            </div>
            {visible.map((entry) => (
              <ContinueRow key={entry.key} entry={entry} />
            ))}
          </div>
        )
      ) : (
        <div className="empty">
          <Icon name={tab === 'fav' ? 'star' : tab === 'follow' ? 'bell' : 'continue'} size={24} />
          <p>{EMPTY_TIP[tab]}</p>
          {tab !== 'all' ? (
            <button type="button" className="btn btn-sm" onClick={() => pickTab('all')}>
              查看全部
            </button>
          ) : (
            <Link className="btn btn-primary" to="/">
              去首页
            </Link>
          )}
        </div>
      )}
    </div>
  )
}