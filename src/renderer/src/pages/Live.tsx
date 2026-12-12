import { useEffect, useMemo, useRef, useState } from 'react'
import Artplayer from 'artplayer'
import Hls from 'hls.js'
import type { LiveChannel } from '@shared/types'
import { Icon } from '@/components/Icon'

/** 「公开直播源·IPv4（txt）·央视频道」→「央视频道」，分组名前那串源名对本机没意义 */
function groupLabel(name: string): string {
  const parts = name.split('·').filter(Boolean)
  return parts.length ? (parts[parts.length - 1] as string) : name
}

export function Live(): JSX.Element {
  const [groups, setGroups] = useState<{ name: string; channels: LiveChannel[] }[]>([])
  const [active, setActive] = useState(0)
  const [query, setQuery] = useState('')
  const [playing, setPlaying] = useState<LiveChannel | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const stageRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let alive = true
    setLoading(true)
    window.api
      .live()
      .then((g) => {
        if (alive) setGroups(g)
      })
      .catch((err: Error) => {
        if (alive) setError(err.message)
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [])

  const group = groups[active]
  const channels = useMemo(() => {
    const list = group?.channels ?? []
    const q = query.trim()
    const seen = new Set<string>()
    return list.filter((c) => {
      if (q && !c.name.includes(q)) return false
      if (seen.has(c.name)) return false // 同一个频道在源里往往有重复线路，只留第一条
      seen.add(c.name)
      return true
    })
  }, [group, query])

  // 起直播播放器
  useEffect(() => {
    if (!playing || !stageRef.current) return
    const stage = stageRef.current
    let art: Artplayer | null = null
    const isHls = /\.m3u8(\?|$)/i.test(playing.url)
    art = new Artplayer({
      container: stage,
      url: playing.url,
      ...(isHls
        ? {
            type: 'm3u8' as const,
            customType: {
              m3u8: (video: HTMLVideoElement, url: string, instance: Artplayer): void => {
                if (!Hls.isSupported()) {
                  video.src = url
                  return
                }
                const hls = new Hls({ maxBufferLength: 20, manifestLoadingMaxRetry: 3 })
                hls.loadSource(url)
                hls.attachMedia(video)
                instance.on('destroy', () => hls.destroy())
              }
            }
          }
        : {}),
      autoplay: true,
      fullscreen: true,
      fullscreenWeb: true,
      setting: true,
      hotkey: true,
      playbackRate: false,
      theme: '#3b82f6',
      lang: 'zh-CN'
    })
    return () => {
      try {
        art?.destroy()
      } catch {
        /* ignore */
      }
    }
  }, [playing])

  const total = groups.reduce((n, g) => n + g.channels.length, 0)

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">电视直播</h1>
          <p className="page-sub">
            {loading
              ? '正在拉取直播源…'
              : `${groups.length} 个分组 · ${total} 个频道 · 点频道名直接开播`}
          </p>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => {
            setLoading(true)
            void window.api
              .live(true)
              .then(setGroups)
              .finally(() => setLoading(false))
          }}
        >
          <Icon name="refresh" size={14} /> 重新拉取
        </button>
      </div>

      {error ? <div className="notice error">直播源读取失败：{error}</div> : null}

      {playing ? (
        <div className="live-player">
          <div className="live-stage" ref={stageRef} />
          <div className="live-bar">
            <span className="live-dot" />
            <strong>{playing.name}</strong>
            <span className="muted fs-12">{groupLabel(groups[active]?.name ?? '')}</span>
            <button type="button" className="btn btn-sm" onClick={() => setPlaying(null)}>
              关闭
            </button>
          </div>
        </div>
      ) : null}

      <div className="live-layout">
        <aside className="live-groups">
          <div className="live-search">
            <Icon name="search" size={14} />
            <input
              value={query}
              placeholder="搜频道"
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          {groups.map((g, i) => (
            <button
              type="button"
              key={g.name}
              className={`live-group${i === active ? ' active' : ''}`}
              onClick={() => {
                setActive(i)
                setQuery('')
              }}
            >
              <span>{groupLabel(g.name)}</span>
              <span className="live-count">{g.channels.length}</span>
            </button>
          ))}
        </aside>

        <div className="live-channels">
          {channels.map((c) => (
            <button
              type="button"
              key={`${c.name}-${c.url}`}
              className={`live-channel${playing?.url === c.url ? ' active' : ''}`}
              title={c.url}
              onClick={() => setPlaying(c)}
            >
              {c.name}
            </button>
          ))}
          {!channels.length && !loading ? <p className="muted">这个分组里没有频道。</p> : null}
        </div>
      </div>
    </div>
  )
}
