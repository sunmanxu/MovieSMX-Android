import { useCallback, useEffect, useMemo, useState } from 'react'
import type { DownloadTask } from '@shared/types'
import { Icon } from '@/components/Icon'
import { toast } from '@/store'
import { fmtBytes } from '@/lib/format'
import { setDirectPayload } from './DirectPlayer'

const STATUS_LABEL: Record<string, string> = {
  queued: '排队中',
  running: '下载中',
  done: '已完成',
  error: '失败',
  paused: '已暂停'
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
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void reload()
    }, 1200)
    return () => window.clearInterval(timer)
  }, [reload])

  const counts = useMemo(() => {
    const active = list.filter((t) => t.status === 'running' || t.status === 'queued').length
    const done = list.filter((t) => t.status === 'done').length
    return { all: list.length, active, done }
  }, [list])

  const shown = useMemo(() => {
    const s = list.filter((t) => {
      if (tab === 'active') return t.status === 'running' || t.status === 'queued' || t.status === 'paused' || t.status === 'error'
      if (tab === 'done') return t.status === 'done'
      return true
    })
    return s.sort((a, b) => b.createdAt - a.createdAt)
  }, [list, tab])

  const act = async (fn: () => Promise<unknown>, okMsg?: string): Promise<void> => {
    try {
      await fn()
      if (okMsg) toast(okMsg)
      await reload()
    } catch (e) {
      toast((e as Error)?.message || '操作失败')
    }
  }

  const play = (t: DownloadTask): void => {
    const url = window.api.downloads.playableUrl(t)
    if (!url) {
      toast('离线文件不存在，可能已被清理')
      return
    }
    setDirectPayload({
      url,
      title: t.name,
      subtitle: t.epName,
      local: true,
      hls: Boolean(t.hls),
      startAt: 0
    })
  }

  const remove = (t: DownloadTask): void => {
    if (!window.confirm(`删除离线文件“${t.name} ${t.epName}”？文件会从手机里一并删除。`)) return
    void act(() => window.api.downloads.remove(t.id), '已删除')
  }

  return (
    <div className="page downloads-page">
      <div className="page-head">
        <div>
          <h1>我的下载</h1>
          <div className="page-sub">离线缓存到手机本地，无网也能看；HLS 剧集会把分片全部存下来</div>
        </div>
        <button
          type="button"
          className="btn"
          disabled={!counts.done}
          onClick={() => {
            if (!window.confirm('清除所有已完成的下载记录和文件？')) return
            void act(() => window.api.downloads.clearDone(), '已清理完成的下载')
          }}
        >
          <Icon name="trash" size={15} /> 清理已完成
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
          <div className="empty-title">{tab === 'all' ? '还没有下载任务' : tab === 'active' ? '没有进行中的任务' : '还没有完成的下载'}</div>
          <div className="empty-sub">在影片详情页点「下载」，勾选要缓存的集数，就会出现在这里</div>
        </div>
      ) : (
        <div className="dlv-list">
          {shown.map((t) => {
            const pct = Math.max(0, Math.min(100, Math.round((t.progress || 0) * 100)))
            const active = t.status === 'running' || t.status === 'queued'
            return (
              <div key={t.id} className={`dlv-card is-${t.status}`}>
                <div className="dlv-poster">{t.pic ? <img src={t.pic} alt="" loading="lazy" /> : <Icon name="download" size={22} />}</div>
                <div className="dlv-body">
                  <div className="dlv-title">
                    <span className="dlv-name">{t.name}</span>
                    <span className="dlv-ep">{t.epName}</span>
                    <span className={`dlv-badge is-${t.status}`}>{STATUS_LABEL[t.status] || t.status}</span>
                  </div>
                  <div className="dlv-bar">
                    <i style={{ width: `${t.status === 'done' ? 100 : pct}%` }} />
                  </div>
                  <div className="dlv-meta">
                    {t.status === 'error' ? (
                      <span className="dlv-err">{t.error || '下载失败'}</span>
                    ) : t.status === 'done' ? (
                      <span>{t.totalBytes ? fmtBytes(t.totalBytes) : fmtBytes(t.doneBytes)} · 可离线播放</span>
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
                    <button type="button" className="btn btn-sm btn-primary" onClick={() => play(t)}>
                      <Icon name="play" size={14} /> 播放
                    </button>
                  ) : null}
                  {active ? (
                    <button type="button" className="btn btn-sm" onClick={() => void act(() => window.api.downloads.pause(t.id), '已暂停')}>
                      暂停
                    </button>
                  ) : null}
                  {t.status === 'paused' || t.status === 'error' ? (
                    <button type="button" className="btn btn-sm" onClick={() => void act(() => window.api.downloads.retry(t.id), '已重新加入队列')}>
                      重试
                    </button>
                  ) : null}
                  {!active ? (
                    <button type="button" className="btn btn-sm btn-ghost danger" onClick={() => remove(t)}>
                      <Icon name="trash" size={14} />
                    </button>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}