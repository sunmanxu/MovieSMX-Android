import { useCallback, useEffect, useRef, useState } from 'react'
import type { LocalVideoItem } from '@shared/types'
import { Icon } from '@/components/Icon'
import { toast } from '@/store'
import { setDirectPayload } from '@/lib/directPayload'
import { fmtBytes } from '@/lib/format'
import { parseMediaName } from '@/lib/mediaParse'

function fmtDur(sec: number): string {
  if (!sec || sec <= 0) return ''
  const s = Math.floor(sec % 60)
  const m = Math.floor((sec / 60) % 60)
  const h = Math.floor(sec / 3600)
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`
}

export function Local(): JSX.Element {
  const [items, setItems] = useState<LocalVideoItem[]>([])
  const [ready, setReady] = useState(false)
  const [picking, setPicking] = useState(false)
  const [editId, setEditId] = useState('')
  const [editName, setEditName] = useState('')
  const [menuId, setMenuId] = useState('')
  const [scrapeBusy, setScrapeBusy] = useState(false)
  const triedScrapeRef = useRef<Set<string>>(new Set())
  const editRef = useRef<HTMLInputElement | null>(null)

  const reload = useCallback(async () => {
    try {
      setItems(await window.api.localVideos.list())
    } catch {
      setItems([])
    }
    setReady(true)
  }, [])

  useEffect(() => {
    void reload()
    const onVis = (): void => {
      if (document.visibilityState === 'visible') void reload()
    }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [reload])

  useEffect(() => {
    if (!menuId && !editId) return
    const onBack = (e: Event): void => {
      e.preventDefault()
      if (menuId) setMenuId('')
      else setEditId('')
    }
    window.addEventListener('mx:back', onBack)
    return () => window.removeEventListener('mx:back', onBack)
  }, [menuId, editId])

  /* 本地视频刮削：按文件名识别剧名/年份/季集，再拉豆瓣海报、简介、评分写回条目 */
  useEffect(() => {
    if (!ready || scrapeBusy) return
    const todo = items
      .filter((it) => !it.scrapedTitle && !triedScrapeRef.current.has(it.id))
      .map((it) => ({ it, p: parseMediaName(it.name) }))
      .filter((x) => Boolean(x.p.title))
      .slice(0, 5)
    if (!todo.length) return
    let cancelled = false
    setScrapeBusy(true)
    void (async () => {
      for (const { it, p } of todo) {
        if (cancelled) break
        triedScrapeRef.current.add(it.id)
        const year = p.year ? String(p.year) : ''
        const patch: {
          scrapedTitle: string
          year?: string
          season?: number
          episode?: number
          poster?: string
          overview?: string
          rating?: string
        } = {
          scrapedTitle: p.title,
          ...(year ? { year } : {}),
          ...(typeof p.season === 'number' ? { season: p.season } : {}),
          ...(typeof p.episode === 'number' ? { episode: p.episode } : {})
        }
        try {
          const meta = await window.api.meta.detail(p.title, year)
          const d = meta?.douban
          if (d) {
            if (d.pic) patch.poster = d.pic
            if (d.intro) patch.overview = d.intro.slice(0, 300)
            if (d.rating) patch.rating = String(d.rating)
            if (!patch.year && d.year) patch.year = d.year
            if (!patch.scrapedTitle && d.title) patch.scrapedTitle = d.title
          }
        } catch {
          /* 网络失败就只用文件名解析结果 */
        }
        if (cancelled) break
        try {
          const next = await window.api.localVideos.saveMeta(it.id, patch)
          if (!cancelled) setItems(next)
        } catch {
          /* ignore */
        }
      }
      if (!cancelled) setScrapeBusy(false)
    })()
    return () => {
      cancelled = true
    }
  }, [ready, items, scrapeBusy])

  const onPick = async (): Promise<void> => {
    if (picking) return
    setPicking(true)
    try {
      const r = await window.api.localVideos.pick()
      if (!r.ok) {
        if (r.error && r.error !== '已取消' && r.error !== '没有选择视频') toast(r.error)
        return
      }
      setItems(r.items || [])
      toast(`已添加 ${r.items?.length ?? 0} 个本地视频`)
    } catch (e) {
      toast((e as Error)?.message || '选择视频失败')
    } finally {
      setPicking(false)
    }
  }

  const play = (it: LocalVideoItem): void => {
    const url = window.api.localVideos.playableUrl(it.uri)
    if (!url) {
      toast('这个文件的地址不可用')
      return
    }
    setDirectPayload({
      url,
      title: it.scrapedTitle || parseMediaName(it.name).title || it.name,
      subtitle: it.size ? `${fmtBytes(it.size)}${it.duration ? ` · ${fmtDur(it.duration)}` : ''}` : '',
      local: true,
      localId: it.id,
      startAt: it.position
    })
  }

  const onRemove = async (it: LocalVideoItem): Promise<void> => {
    if (!window.confirm(`移除“${it.name}”？只从列表移除，不会删除手机里的原文件。`)) return
    try {
      const next = await window.api.localVideos.remove(it.id)
      setItems(next)
      setMenuId('')
      toast('已移除')
    } catch (e) {
      toast((e as Error)?.message || '移除失败')
    }
  }

  const startEdit = (it: LocalVideoItem): void => {
    setEditId(it.id)
    setEditName(it.name)
    setMenuId('')
    window.setTimeout(() => editRef.current?.focus(), 50)
  }

  const commitEdit = async (): Promise<void> => {
    const name = editName.trim()
    const id = editId
    if (!id) return
    setEditId('')
    if (!name) return
    try {
      const next = await window.api.localVideos.rename(id, name)
      setItems(next)
      toast('已重命名')
    } catch (e) {
      toast((e as Error)?.message || '重命名失败')
    }
  }

  return (
    <div className="page local-page" onClick={() => menuId && setMenuId('')}>
      <div className="page-head">
        <div>
          <h1>本地视频</h1>
          <div className="page-sub">
            直接播放手机里已有的视频，不占应用空间；支持续播、重命名、自动识别片名与海报
            {scrapeBusy ? ' · 正在刮削中…' : ''}
          </div>
        </div>
        <button type="button" className="btn btn-primary" disabled={picking} onClick={() => void onPick()}>
          {picking ? <span className="spin" /> : <Icon name="plus" size={16} />}
          添加本地视频
        </button>
      </div>

      {!ready ? (
        <div className="state-line">
          <span className="spin" /> 正在读取本地视频…
        </div>
      ) : items.length === 0 ? (
        <div className="empty-panel">
          <Icon name="folder" size={34} />
          <div className="empty-title">还没有本地视频</div>
          <div className="empty-sub">点右上角「添加本地视频」，从文件管理器里选一部电影或剧集，之后点开就能直接播放</div>
          <button type="button" className="btn btn-primary" onClick={() => void onPick()}>
            选择视频
          </button>
        </div>
      ) : (
        <div className="local-grid">
          {items.map((it) => {
            const pct = it.duration > 0 ? Math.max(0, Math.min(100, (it.position / it.duration) * 100)) : 0
            const parsed = parseMediaName(it.name)
            const shownTitle = it.scrapedTitle || parsed.title || it.name
            const shownYear = it.year || (parsed.year ? String(parsed.year) : '')
            const season = it.season ?? parsed.season
            const episode = it.episode ?? parsed.episode
            const epText =
              typeof season === 'number' || typeof episode === 'number'
                ? `${typeof season === 'number' ? `S${String(season).padStart(2, '0')}` : ''}${typeof episode === 'number' ? `E${String(episode).padStart(2, '0')}` : ''}`
                : ''
            return (
              <div key={it.id} className={`local-card${menuId === it.id ? ' menu-open' : ''}`}>
                <button
                  type="button"
                  className={`local-thumb${it.poster ? ' has-poster' : ''}`}
                  style={it.poster ? { backgroundImage: `url("${it.poster}")` } : undefined}
                  onClick={() => play(it)}
                  aria-label={`播放 ${shownTitle}`}
                >
                  {!it.poster ? <Icon name="play" size={28} /> : null}
                  {it.rating ? <span className="local-rate">★ {(Number(it.rating) || 0).toFixed(1)}</span> : null}
                  {shownYear || epText ? (
                    <span className="local-year">{[shownYear, epText].filter(Boolean).join(' · ')}</span>
                  ) : null}
                  {pct > 1 ? (
                    <span className="local-progress">
                      <i style={{ width: `${pct}%` }} />
                    </span>
                  ) : null}
                  {it.duration > 0 ? <span className="local-dur">{fmtDur(it.position || it.duration)}</span> : null}
                </button>
                <div className="local-meta">
                  {editId === it.id ? (
                    <input
                      ref={editRef}
                      className="local-edit"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      onBlur={() => void commitEdit()}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void commitEdit()
                        if (e.key === 'Escape') setEditId('')
                      }}
                    />
                  ) : (
                    <button type="button" className="local-name" title={it.name} onClick={() => play(it)}>
                      {shownTitle}
                      {epText ? <em className="local-ep"> {epText}</em> : null}
                    </button>
                  )}
                  <div className="local-sub">
                    {it.size ? fmtBytes(it.size) : ''}
                    {it.position > 5 && it.duration > 0 ? ` · 看到 ${fmtDur(it.position)}` : ''}
                    {it.episode != null ? ` · 第 ${it.episode} 集` : ''}
                  </div>
                  {it.overview ? <div className="local-overview">{it.overview}</div> : null}
                </div>
                <button
                  type="button"
                  className="local-more"
                  aria-label="更多操作"
                  onClick={(e) => {
                    e.stopPropagation()
                    setMenuId((v) => (v === it.id ? '' : it.id))
                  }}
                >
                  <Icon name="more" size={18} />
                </button>
                {menuId === it.id ? (
                  <div className="local-menu" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      onClick={() => {
                        setMenuId('')
                        play(it)
                      }}
                    >
                      <Icon name="play" size={15} /> 播放
                    </button>
                    <button type="button" onClick={() => startEdit(it)}>
                      <Icon name="edit" size={15} /> 重命名
                    </button>
                    <button type="button" className="danger" onClick={() => void onRemove(it)}>
                      <Icon name="trash" size={15} /> 移除
                    </button>
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
