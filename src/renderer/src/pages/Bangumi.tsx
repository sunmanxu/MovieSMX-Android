import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type {
  BangumiItem,
  BangumiStatus,
  BangumiSyncState,
  FollowItem,
  HistoryGroup,
  Vod
} from '@shared/types'
import { Icon } from '@/components/Icon'
import { BangumiSyncPanel } from '@/components/BangumiSyncPanel'
import { useLongPress } from '@/components/DoubanMarkMenu'
import { toast, useStore } from '@/store'
import { watchPercent } from '@/lib/format'

const TABS: { key: BangumiStatus; label: string }[] = [
  { key: 'doing', label: '在看' },
  { key: 'want', label: '想看' },
  { key: 'done', label: '看过' },
  { key: 'hold', label: '搁置' },
  { key: 'drop', label: '抛弃' }
]

const LABEL: Record<BangumiStatus, string> = {
  doing: '在看',
  want: '想看',
  done: '看过',
  hold: '搁置',
  drop: '抛弃'
}

function normTitle(s: string): string {
  return s
    .replace(/[\s·・:：\-—()（）.\[\]【】!！?？,，'"“”‘’《》<>]/g, '')
    .toLowerCase()
}

function matchLocal(
  item: BangumiItem,
  history: HistoryGroup[],
  follows: FollowItem[]
): { kind: 'history'; history: HistoryGroup } | { kind: 'follow'; follow: FollowItem } | null {
  const target = normTitle(item.title)
  if (!target) return null
  for (const group of history) {
    if (normTitle(group.name) === target) return { kind: 'history', history: group }
  }
  for (const f of follows) {
    if (normTitle(f.name) === target) return { kind: 'follow', follow: f }
  }
  if (target.length <= 2) return null
  for (const group of history) {
    const n = normTitle(group.name)
    if (n.length > 2 && (n.includes(target) || target.includes(n))) return { kind: 'history', history: group }
  }
  for (const f of follows) {
    const n = normTitle(f.name)
    if (n.length > 2 && (n.includes(target) || target.includes(n))) return { kind: 'follow', follow: f }
  }
  return null
}

function followSeen(f: FollowItem): number {
  const extended = f as FollowItem & { seenEpisodes?: number; seenCount?: number }
  return Math.max(0, Number(extended.seenEpisodes ?? extended.seenCount ?? 0) || 0)
}

function historyProgress(group: HistoryGroup): { ep: string; pct: number | null } {
  const h = group.items[0]
  if (!h) return { ep: '', pct: null }
  const ep = h.epName || (Number.isFinite(h.epIndex) ? `第 ${h.epIndex + 1} 集` : '')
  const pct = watchPercent(h)
  return { ep, pct: pct === null ? null : Math.round(pct) }
}

function fmtDateTime(ts: number | undefined): string {
  if (!ts) return '还没同步过'
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  })
}

function chooseSearchVod(vods: Vod[], item: BangumiItem): Vod | null {
  if (!vods.length) return null
  const target = normTitle(item.title)
  if (!target) return null
  const year = String(item.year ?? '').slice(0, 4)
  const exact = (v: Vod): boolean => normTitle(v.name) === target
  const loose = (v: Vod): boolean => {
    if (target.length <= 2) return false
    const n = normTitle(v.name)
    return n.length > 2 && (n.includes(target) || target.includes(n))
  }
  const sameYear = (v: Vod): boolean => !year || !v.year || String(v.year).slice(0, 4) === year
  const find = (fn: (v: Vod) => boolean): Vod | undefined => vods.find(fn)
  return (
    find((v) => exact(v) && sameYear(v)) ??
    find(exact) ??
    find((v) => loose(v) && sameYear(v)) ??
    find(loose) ??
    null
  )
}

function PosterImg({ src, title }: { src: string; title: string }): JSX.Element {
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    setFailed(false)
  }, [src])
  if (!src || failed) {
    return (
      <span className="db-noimg" aria-hidden>
        {title.slice(0, 1) || '番'}
      </span>
    )
  }
  return (
    <img
      src={src}
      alt={title}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  )
}

interface CardProps {
  item: BangumiItem
  tab: BangumiStatus
  history: HistoryGroup[]
  follows: FollowItem[]
  onOpen: (item: BangumiItem, tab: BangumiStatus, match: ReturnType<typeof matchLocal>) => void
  onChange: (id: number, status: BangumiStatus) => void
}

function BangumiCard({ item, tab, history, follows, onOpen, onChange }: CardProps): JSX.Element {
  const match = useMemo(() => matchLocal(item, history, follows), [item, history, follows])
  const prog = match?.kind === 'history' ? historyProgress(match.history) : null
  const seen = match?.kind === 'follow' ? followSeen(match.follow) : 0
  const press = useLongPress({
    name: item.title,
    year: item.year,
    sub: item.name || item.nameCn,
    bangumiId: item.id,
    defaultTab: 'bangumi',
    onBangumiChanged: (status) => onChange(item.id, status)
  })
  const meta = [item.year, item.eps > 0 ? `${item.eps} 集` : ''].filter(Boolean).join(' · ')
  return (
    <article
      className="db-card bgm-card"
      role="button"
      tabIndex={0}
      title={`${item.title}${meta ? ` · ${meta}` : ''}（长按可改 Bangumi 状态）`}
      onClick={() => onOpen(item, tab, match)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpen(item, tab, match)
        }
      }}
      {...press}
    >
      <div className="db-poster bgm-poster">
        <PosterImg src={item.pic} title={item.title} />
        {item.score > 0 ? <span className="db-rate">{item.score.toFixed(1)}</span> : null}
        {match?.kind === 'history' ? <span className="bgm-badge is-history">本地有进度</span> : null}
        {match?.kind === 'follow' ? <span className="bgm-badge is-follow">追剧中</span> : null}
        {prog?.pct !== null && prog?.pct !== undefined ? (
          <span className="bgm-bar">
            <span style={{ width: `${Math.max(3, Math.min(100, prog.pct))}%` }} />
          </span>
        ) : null}
      </div>
      <div className="db-title" title={item.title}>
        {item.title}
      </div>
      <div className="db-year bgm-meta">{meta}</div>
      {match?.kind === 'history' ? (
        <div className="bgm-local">
          本地看到{prog?.ep ? ` ${prog.ep}` : '有记录'}
          {prog?.pct !== null && prog?.pct !== undefined ? ` · ${prog.pct}%` : ''}
        </div>
      ) : match?.kind === 'follow' ? (
        <div className="bgm-local">追剧中{seen > 0 ? ` · 看到第 ${seen} 集` : ''}</div>
      ) : (
        <div className="bgm-local is-none">本地未匹配</div>
      )}
    </article>
  )
}

export function Bangumi(): JSX.Element {
  const navigate = useNavigate()
  const history = useStore((s) => s.history)
  const follows = useStore((s) => s.follows)
  const [items, setItems] = useState<BangumiItem[]>([])
  const [syncState, setSyncState] = useState<BangumiSyncState | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [tab, setTab] = useState<BangumiStatus>('doing')
  const [busyOpen, setBusyOpen] = useState(false)
  /** Bangumi 账号与同步设置面板（从设置页移到这里，点「同步设置」展开） */
  const [settingsOpen, setSettingsOpen] = useState(false)
  const wasSyncing = useRef(false)

  const loadList = useCallback(async (showSkeleton = false): Promise<void> => {
    if (showSkeleton) setLoading(true)
    try {
      const [st, list] = await Promise.all([window.api.bangumi.status(), window.api.bangumi.list()])
      setSyncState(st)
      if (list.ok) {
        setItems(list.items)
        setError('')
      } else {
        setError(list.error || '读取本地 Bangumi 追番失败')
      }
    } catch (e) {
      setError((e as Error)?.message || '读取本地 Bangumi 追番失败')
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    void loadList(true)
  }, [loadList])

  useEffect(() => {
    const off = window.api.bangumi.onEvent((event) => {
      setSyncState(event.state)
      const nowSyncing = event.state.syncing
      if (wasSyncing.current && !nowSyncing) void loadList(false)
      wasSyncing.current = nowSyncing
    })
    return off
  }, [loadList])

  const counts = useMemo(() => {
    const c: Record<BangumiStatus, number> = { doing: 0, want: 0, done: 0, hold: 0, drop: 0 }
    for (const it of items) c[it.status]++
    return c
  }, [items])

  const visible = useMemo(
    () => items.filter((it) => it.status === tab).sort((a, b) => b.updatedAt - a.updatedAt),
    [items, tab]
  )

  const connected = Boolean(syncState?.connected)

  const refresh = async (): Promise<void> => {
    if (loading || refreshing) return
    setRefreshing(true)
    await loadList(false)
  }

  const applyStatus = useCallback((id: number, status: BangumiStatus): void => {
    setItems((prev) =>
      prev.map((it) => (it.id === id ? { ...it, status, updatedAt: Date.now() } : it))
    )
  }, [])

  const scrollPageTop = (): void => {
    window.requestAnimationFrame(() => {
      document.querySelector('.app-content')?.scrollTo({ top: 0, behavior: 'smooth' })
    })
  }
  const toggleSettings = (): void => {
    setSettingsOpen((v) => !v)
    scrollPageTop()
  }
  const showSettings = (): void => {
    setSettingsOpen(true)
    scrollPageTop()
  }

  const openAuth = (): void => {
    void window.api.openExternal('https://next.bgm.tv/demo/access-token')
  }

  const syncNow = async (): Promise<void> => {
    if (syncState?.syncing) return
    wasSyncing.current = true
    try {
      const r = await window.api.bangumi.syncNow()
      if (r.state) setSyncState(r.state)
      if (r.ok) {
        const parts: string[] = []
        if (r.uploaded) parts.push(`上传 ${r.uploaded} 条`)
        if (r.downloaded) parts.push(`补入 ${r.downloaded} 条`)
        toast(parts.length ? `Bangumi 同步完成：${parts.join('，')}` : 'Bangumi 同步完成')
      } else if (r.error) {
        toast(r.error)
      }
    } catch (e) {
      toast((e as Error)?.message || 'Bangumi 同步失败')
    } finally {
      wasSyncing.current = false
      await loadList(false)
    }
  }

  const openItem = async (
    item: BangumiItem,
    curTab: BangumiStatus,
    match: ReturnType<typeof matchLocal>
  ): Promise<void> => {
    if (match?.kind === 'history') {
      const h = match.history.items[0]
      if (h) {
        if (curTab === 'doing') {
          const name = encodeURIComponent(h.name || item.title)
          navigate(
            `/play/${encodeURIComponent(h.siteId)}/${encodeURIComponent(h.vodId)}/${h.lineIndex}/${h.epIndex}?n=${name}`
          )
        } else {
          navigate(`/detail/${encodeURIComponent(h.siteId)}/${encodeURIComponent(h.vodId)}`)
        }
        return
      }
    }
    if (match?.kind === 'follow') {
      const f = match.follow
      navigate(`/detail/${encodeURIComponent(f.siteId)}/${encodeURIComponent(f.vodId)}`)
      return
    }
    if (busyOpen) return
    setBusyOpen(true)
    try {
      const bundles = await window.api.search(item.title)
      const vods = bundles.flatMap((b) => b.items || [])
      const hit = chooseSearchVod(vods, item)
      if (!hit) {
        toast('站内没搜到')
        return
      }
      navigate(`/detail/${encodeURIComponent(hit.siteId)}/${encodeURIComponent(hit.vodId)}`, {
        state: hit
      })
    } catch {
      toast('站内没搜到')
    } finally {
      setBusyOpen(false)
    }
  }

  const syncing = Boolean(syncState?.syncing)
  const progress = syncState?.progress
  const progressPct =
    progress && progress.total > 0 ? Math.min(100, Math.round((progress.current / progress.total) * 100)) : 0
  const lastSync = fmtDateTime(syncState?.lastSyncAt)
  const autoHint = syncState?.enabled
    ? '自动同步已开启：修改追番状态会立即写回 Bangumi'
    : '自动同步已关闭：只改本地，点「立即同步追番」才双向合并'

  return (
    <div className="page db-page bgm-page">
      <div className="bgm-head">
        <div className="bgm-head-top">
          <h2 className="page-title">Bangumi</h2>
          <span className={`bgm-account${connected ? ' is-on' : ''}`}>
            {connected ? `@${syncState?.username}` : '未连接账号'}
          </span>
          <div className="bgm-head-actions">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={refreshing || loading}
              onClick={() => void refresh()}
              title="刷新本地追番列表"
            >
              <Icon name="refresh" size={14} /> {refreshing ? '刷新中…' : '刷新'}
            </button>
            <button
              type="button"
              className={`btn btn-ghost btn-sm${settingsOpen ? ' is-on' : ''}`}
              aria-expanded={settingsOpen}
              onClick={toggleSettings}
            >
              <Icon name="settings" size={14} /> {settingsOpen ? '收起设置' : '同步设置'}
            </button>
          </div>
        </div>
        <div className="bgm-head-tools">
          <div className="seg seg-sm bgm-tabs" role="tablist" aria-label="Bangumi 追番状态">
            {TABS.map((t) => (
              <button
                type="button"
                key={t.key}
                role="tab"
                aria-selected={tab === t.key}
                className={tab === t.key ? 'on' : ''}
                onClick={() => setTab(t.key)}
              >
                {t.label}
                <span className="seg-n">{counts[t.key]}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="bgm-stats" aria-label="各状态数量">
          {TABS.map((t) => (
            <span key={t.key} className={tab === t.key ? 'is-on' : ''}>
              {t.label} <b>{counts[t.key]}</b>
            </span>
          ))}
        </div>
      </div>

      {settingsOpen ? (
        <div className="bgm-settings-fold">
          <BangumiSyncPanel />
        </div>
      ) : null}

      {connected ? (
        settingsOpen ? null : (
        <div className="bgm-sync-bar">
          <div className="bgm-sync-row">
            <button
              type="button"
              className="btn btn-primary btn-sm bgm-sync-btn"
              disabled={syncing}
              onClick={() => void syncNow()}
            >
              {syncing ? <span className="spin" /> : <Icon name="repeat" size={14} />}
              {syncing ? '同步中…' : '立即同步追番'}
            </button>
            <span className={`bgm-sync-state${syncState?.enabled ? ' is-on' : ''}`}>
              {syncState?.enabled ? '自动同步：开' : '自动同步：关'}
              <span className="bgm-sync-sep">·</span>
              上次同步：{lastSync}
            </span>
          </div>
          {syncing ? (
            <div className="bgm-sync-progress">
              <div className="bgm-progress-track">
                <span style={{ width: `${progress?.total ? `${progressPct}%` : '35%'}` }} />
              </div>
              <span>
                {progress?.message || '正在同步 Bangumi 追番…'}
                {progress && progress.total > 0 ? `（${progress.current}/${progress.total}）` : ''}
              </span>
            </div>
          ) : syncState?.lastError ? (
            <div className="bgm-sync-error" role="alert">
              {syncState.lastError}
            </div>
          ) : (
            <div className="bgm-sync-hint">{autoHint}</div>
          )}
        </div>
        )
      ) : (
        <div className="db-login-hero bgm-hero">
          <div className="db-login-text">
            <div className="db-login-title">
              <span className="db-dot" /> 连接 Bangumi，追番状态双向同步
            </div>
            <div className="db-login-sub">
              点「连接 Bangumi 账号」填写 Access Token 并验证；未连接时也可以直接长按卡片本地标记，连上后再同步。
            </div>
          </div>
          <div className="bgm-hero-actions">
            <button type="button" className="btn btn-primary" onClick={showSettings}>
              连接 Bangumi 账号
            </button>
            <button type="button" className="btn" onClick={openAuth}>
              获取授权码
            </button>
          </div>
        </div>
      )}

      {error ? (
        <div className="bgm-error-box" role="alert">
          <span>{error}</span>
          <button type="button" className="btn btn-sm" onClick={() => void loadList(true)}>
            重试
          </button>
        </div>
      ) : loading ? (
        <div className="db-grid bgm-grid" aria-label="正在加载 Bangumi 追番">
          {Array.from({ length: 18 }).map((_, i) => (
            <div className="db-card db-skel" key={i}>
              <div className="db-poster" />
              <div className="db-title">加载中</div>
              <div className="db-year">占位</div>
            </div>
          ))}
        </div>
      ) : visible.length === 0 ? (
        <div className="bgm-empty">
          <div className="bgm-empty-title">「{LABEL[tab]}」里还没有追番</div>
          <p>
            可以在全站电影 / 剧集 / 动漫卡片上长按，切到 Bangumi 栏标记状态
            {connected ? '；也可以点「立即同步追番」把账号里的记录拉下来。' : '；连上账号后会自动同步。'}
          </p>
          <div className="bgm-empty-actions">
            {connected ? (
              <button type="button" className="btn btn-primary" disabled={syncing} onClick={() => void syncNow()}>
                立即同步追番
              </button>
            ) : (
              <button type="button" className="btn btn-primary" onClick={showSettings}>
                连接 Bangumi 账号
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="db-grid bgm-grid">
          {visible.map((it) => (
            <BangumiCard
              key={it.id}
              item={it}
              tab={tab}
              history={history}
              follows={follows}
              onOpen={(item, curTab, match) => void openItem(item, curTab, match)}
              onChange={applyStatus}
            />
          ))}
        </div>
      )}
    </div>
  )
}