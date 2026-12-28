import { useCallback, useEffect, useMemo, useState } from 'react'
import type { DownloadTask } from '@shared/types'
import { Icon } from '@/components/Icon'
import { toast } from '@/store'
import { fmtBytes, fmtTime } from '@/lib/format'
import { clearDownloadProgress, getDownloadProgress } from '@/lib/downloadProgress'
import { updateSettings, useStore } from '@/store'
import { setDirectPayload } from '@/lib/directPayload'

const STATUS_LABEL: Record<string, string> = {
  queued: '排队中',
  running: '下载中',
  done: '已完成',
  error: '失败',
  paused: '已暂停'
}

interface DlGroup {
  key: string
  name: string
  pic: string
  tasks: DownloadTask[]
  createdAt: number
}

function seriesKey(t: DownloadTask): string {
  return `${t.siteId}|${t.vodId}`
}

function groupTasks(tasks: DownloadTask[]): DlGroup[] {
  const map = new Map<string, DlGroup>()
  for (const t of tasks) {
    const key = seriesKey(t)
    let g = map.get(key)
    if (!g) {
      g = { key, name: t.name || '未命名影片', pic: t.pic || '', tasks: [], createdAt: t.createdAt || 0 }
      map.set(key, g)
    }
    if (!g.pic && t.pic) g.pic = t.pic
    g.tasks.push(t)
    g.createdAt = Math.max(g.createdAt, t.createdAt || 0)
  }
  for (const g of map.values()) {
    g.tasks.sort((a, b) => a.epIndex - b.epIndex || a.createdAt - b.createdAt)
  }
  return [...map.values()].sort((a, b) => b.createdAt - a.createdAt)
}

/** 上次看到哪里：已看到尾部 10 秒内、或者还没开始，就从头播 */
function resumeAt(taskId: string): number {
  const p = getDownloadProgress(taskId)
  if (!p || p.dur <= 0) return 0
  if (p.pos < 2 || p.pos >= p.dur - 10) return 0
  return Math.floor(p.pos)
}

function etaText(t: DownloadTask): string {
  if (t.status === 'running' && t.speed > 0 && t.totalBytes > t.doneBytes) {
    const left = (t.totalBytes - t.doneBytes) / t.speed
    if (left < 3600) return `剩余约 ${Math.max(1, Math.round(left))} 秒`
    return `剩余约 ${Math.round(left / 60)} 分钟`
  }
  return ''
}

export function Downloads(): JSX.Element {
  const [list, setList] = useState<DownloadTask[]>([])
  const [ready, setReady] = useState(false)
  const [tab, setTab] = useState<'all' | 'active' | 'done'>('all')
  const settings = useStore((s) => s.settings)
  const wifiOnly = settings.downloadWifiOnly === true
  const autoClean = settings.autoCleanWatched === true
  /** 当前打开的剧集分组 key；为空时显示第一层的剧集列表 */
  const [seriesKeySel, setSeriesKeySel] = useState<string | null>(null)

  const reload = useCallback(async () => {
    try {
      const next = await window.api.downloads.list()
      setList(next)
    } catch {
      /* ignore */
    }
    setReady(true)
  }, [])

  useEffect(() => {
    void reload()
    void window.api.downloads.kick?.()
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void reload()
    }, 1200)
    return () => window.clearInterval(timer)
  }, [reload])

  const allGroups = useMemo(() => groupTasks(list), [list])

  const counts = useMemo(() => {
    const active = allGroups.filter((g) =>
      g.tasks.some((t) => t.status === 'running' || t.status === 'queued' || t.status === 'paused' || t.status === 'error')
    ).length
    const done = allGroups.filter((g) => g.tasks.some((t) => t.status === 'done')).length
    return { all: allGroups.length, active, done }
  }, [allGroups])

  const shown = useMemo(() => {
    const filtered = list.filter((t) => {
      if (tab === 'active') return t.status === 'running' || t.status === 'queued' || t.status === 'paused' || t.status === 'error'
      if (tab === 'done') return t.status === 'done'
      return true
    })
    return groupTasks(filtered)
  }, [list, tab])

  const activeGroup = seriesKeySel ? allGroups.find((g) => g.key === seriesKeySel) || null : null

  // 分组里的剧集被删空后自动退回第一层
  useEffect(() => {
    if (ready && seriesKeySel && !activeGroup) setSeriesKeySel(null)
  }, [activeGroup, ready, seriesKeySel])

  const act = async (fn: () => Promise<unknown>, okMsg?: string): Promise<void> => {
    try {
      await fn()
      if (okMsg) toast(okMsg)
      await reload()
    } catch (e) {
      toast((e as Error)?.message || '操作失败')
    }
  }

  const playEpisode = (group: DlGroup, task: DownloadTask): void => {
    const readyList = group.tasks
      .map((t) => ({ task: t, url: window.api.downloads.playableUrl(t) }))
      .filter((x): x is { task: DownloadTask; url: string } => x.task.status === 'done' && Boolean(x.url))
    const startIndex = readyList.findIndex((x) => x.task.id === task.id)
    if (startIndex < 0) {
      toast('离线文件不存在，可能已被清理')
      return
    }
    const playlist = readyList.map((x) => ({
      url: x.url,
      subtitle: x.task.epName,
      local: true,
      hls: Boolean(x.task.hls),
      progressKey: x.task.id,
      startAt: resumeAt(x.task.id)
    }))
    const cur = readyList[startIndex]
    setDirectPayload({
      url: cur.url,
      title: group.name,
      subtitle: cur.task.epName,
      local: true,
      hls: Boolean(cur.task.hls),
      progressKey: cur.task.id,
      startAt: playlist[startIndex].startAt,
      playlist,
      playlistIndex: startIndex
    })
  }

  const remove = (t: DownloadTask): void => {
    if (!window.confirm(`删除离线文件“${t.name} ${t.epName}”？文件会从手机里一并删除。`)) return
    clearDownloadProgress(t.id)
    void act(async () => {
      await window.api.downloads.remove(t.id)
    }, '已删除')
  }

  const clearDone = (): void => {
    const doneTasks = list.filter((t) => t.status === 'done')
    if (!window.confirm('清除所有已完成的下载记录和文件？')) return
    for (const t of doneTasks) clearDownloadProgress(t.id)
    void act(() => window.api.downloads.clearDone(), '已清理完成的下载')
  }

  const groupSummary = (g: DlGroup): string => {
    const done = g.tasks.filter((t) => t.status === 'done').length
    const running = g.tasks.filter((t) => t.status === 'running' || t.status === 'queued').length
    const pending = g.tasks.filter((t) => t.status === 'paused' || t.status === 'error').length
    return [
      done ? `已完成 ${done} 集` : '',
      running ? `下载中 ${running} 集` : '',
      pending ? `待处理 ${pending} 集` : ''
    ]
      .filter(Boolean)
      .join(' · ')
  }

  const groupPct = (g: DlGroup): number => {
    if (!g.tasks.length) return 0
    const sum = g.tasks.reduce(
      (n, t) => n + (t.status === 'done' ? 100 : Math.max(0, Math.min(100, Math.round((t.progress || 0) * 100)))),
      0
    )
    return Math.round(sum / g.tasks.length)
  }

  if (activeGroup) {
    const doneCount = activeGroup.tasks.filter((t) => t.status === 'done').length
    return (
      <div className="page downloads-page">
        <div className="page-head dl-series-top">
          <div className="dl-series-heading">
            <button
              type="button"
              className="dl-back-btn"
              aria-label="返回我的下载"
              onClick={() => setSeriesKeySel(null)}
            >
              <Icon name="left" size={19} />
            </button>
            <div className="dl-series-headtext">
              <h1>{activeGroup.name}</h1>
              <div className="page-sub">
                共 {activeGroup.tasks.length} 集 · 已完成 {doneCount} 集 · 点击已下载剧集离线播放，播完自动下一集
              </div>
            </div>
          </div>
        </div>

        <div className="dl-ep-list">
          {activeGroup.tasks.map((t) => {
            const pct = Math.max(0, Math.min(100, Math.round((t.progress || 0) * 100)))
            const active = t.status === 'running' || t.status === 'queued'
            const seen = resumeAt(t.id)
            return (
              <div key={t.id} className={`dlv-card dl-ep-card is-${t.status}`}>
                <div className="dlv-body">
                  <div className="dlv-title">
                    <span className="dlv-name">{t.epName}</span>
                    <span className={`dlv-badge is-${t.status}`}>{STATUS_LABEL[t.status] || t.status}</span>
                  </div>
                  <div className="dlv-bar">
                    <i style={{ width: `${t.status === 'done' ? 100 : pct}%` }} />
                  </div>
                  <div className="dlv-meta">
                    {t.status === 'error' ? (
                      <span className="dlv-err">{t.error || '下载失败'}</span>
                    ) : t.status === 'done' ? (
                      <span>
                        {t.totalBytes ? fmtBytes(t.totalBytes) : fmtBytes(t.doneBytes)} ·{' '}
                        {seen ? `看到 ${fmtTime(seen)}` : '可离线播放'}
                      </span>
                    ) : t.status === 'queued' && t.error ? (
                      <span className="dlv-err">{t.error}</span>
                    ) : (
                      <>
                        <span>
                          {pct}%{t.totalBytes ? ` · ${fmtBytes(t.doneBytes)} / ${fmtBytes(t.totalBytes)}` : ''}
                        </span>
                        {t.status === 'running' && t.speed > 0 ? <span> · {fmtBytes(t.speed)}/s</span> : null}
                        {etaText(t) ? <span> · {etaText(t)}</span> : null}
                      </>
                    )}
                  </div>
                </div>
                <div className="dlv-actions">
                  {t.status === 'done' ? (
                    <button type="button" className="btn btn-sm btn-primary" onClick={() => playEpisode(activeGroup, t)}>
                      <Icon name="play" size={14} /> {seen ? '继续播放' : '播放'}
                    </button>
                  ) : null}
                  {active ? (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void act(() => window.api.downloads.pause(t.id), '已暂停')}
                    >
                      暂停
                    </button>
                  ) : null}
                  {t.status === 'queued' ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm dl-move-btn"
                        title="队列提前"
                        aria-label="队列提前"
                        onClick={() => void act(() => window.api.downloads.move(t.id, -1))}
                      >
                        <Icon name="arrow-up" size={13} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm dl-move-btn"
                        title="队列延后"
                        aria-label="队列延后"
                        onClick={() => void act(() => window.api.downloads.move(t.id, 1))}
                      >
                        <Icon name="chevron-down" size={13} />
                      </button>
                    </>
                  ) : null}
                  {t.status === 'paused' || t.status === 'error' ? (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        void act(() => window.api.downloads.retry(t.id), t.status === 'paused' ? '已继续下载' : '已重新加入队列')
                      }
                    >
                      {t.status === 'paused' ? '继续' : '重试'}
                    </button>
                  ) : null}
                  {!active ? (
                    <button type="button" className="btn btn-sm btn-ghost danger" onClick={() => remove(t)} aria-label="删除">
                      <Icon name="trash" size={14} />
                    </button>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    )
  }

  return (
    <div className="page downloads-page">
      <div className="page-head">
        <div>
          <h1>我的下载</h1>
          <div className="page-sub">按剧名归类；点进剧集再选集播放，离线续播、播完自动下一集</div>
        </div>
        <button type="button" className="btn" disabled={!counts.done} onClick={clearDone}>
          <Icon name="trash" size={15} /> 清理已完成
        </button>
      </div>

      <div className="dl-opt-row">
        <button
          type="button"
          className={`chip${wifiOnly ? ' active' : ''}`}
          aria-pressed={wifiOnly}
          onClick={() => updateSettings({ downloadWifiOnly: !wifiOnly })}
        >
          仅 Wi-Fi 下载：{wifiOnly ? '开' : '关'}
        </button>
        <button
          type="button"
          className={`chip${autoClean ? ' active' : ''}`}
          aria-pressed={autoClean}
          onClick={() => updateSettings({ autoCleanWatched: !autoClean })}
        >
          看完自动清理：{autoClean ? '开' : '关'}
        </button>
      </div>

      <div className="seg seg-inline downloads-tabs">
        {(
          [
            ['all', '全部', counts.all],
            ['active', '进行中', counts.active],
            ['done', '已完成', counts.done]
          ] as const
        ).map(([id, label, n]) => (
          <button key={id} type="button" className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>
            {label} {n ? <span className="seg-count">{n}</span> : null}
          </button>
        ))}
      </div>

      {!ready ? (
        <div className="state-line">
          <span className="spin" /> 正在读取下载列表…
        </div>
      ) : shown.length === 0 ? (
        <div className="empty-panel">
          <Icon name="download" size={34} />
          <div className="empty-title">
            {tab === 'all' ? '还没有下载任务' : tab === 'active' ? '没有进行中的任务' : '还没有完成的下载'}
          </div>
          <div className="empty-sub">在影片详情页或播放页点「下载」，勾选要缓存的集数，就会出现在这里</div>
        </div>
      ) : (
        <div className="dlv-list">
          {shown.map((g) => {
            const pct = groupPct(g)
            const running = g.tasks.some((t) => t.status === 'running' || t.status === 'queued')
            const allDone = g.tasks.every((t) => t.status === 'done')
            const hasError = g.tasks.some((t) => t.status === 'error')
            const hasPaused = g.tasks.some((t) => t.status === 'paused')
            const badge = running
              ? { text: '下载中', cls: 'running' }
              : allDone
                ? { text: '已完成', cls: 'done' }
                : hasError
                  ? { text: '有失败项', cls: 'error' }
                  : hasPaused
                    ? { text: '已暂停', cls: 'paused' }
                    : null
            return (
              <div
                key={g.key}
                className="dlv-card dl-series-card"
                role="button"
                tabIndex={0}
                onClick={() => setSeriesKeySel(g.key)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    setSeriesKeySel(g.key)
                  }
                }}
              >
                <div className="dlv-poster">
                  {g.pic ? <img src={g.pic} alt="" loading="lazy" /> : <Icon name="download" size={22} />}
                </div>
                <div className="dlv-body">
                  <div className="dlv-title">
                    <span className="dlv-name">{g.name}</span>
                    <span className="dlv-ep">{g.tasks.length} 集</span>
                    {badge ? <span className={`dlv-badge is-${badge.cls}`}>{badge.text}</span> : null}
                  </div>
                  <div className="dlv-bar">
                    <i style={{ width: `${pct}%` }} />
                  </div>
                  <div className="dlv-meta">
                    <span>{groupSummary(g)}</span>
                  </div>
                </div>
                <Icon name="chevron-right" size={18} className="dl-series-arrow" />
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}