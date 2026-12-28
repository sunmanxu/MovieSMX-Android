import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import type { LocalVideoItem, NasEntry } from '@shared/types'
import { Icon } from '@/components/Icon'
import { fmtBytes, fmtTime } from '@/lib/format'
import { parseMediaName } from '@/lib/mediaParse'
import { toast } from '@/store'
import { setDirectPayload } from '@/lib/directPayload'

type NasType = 'jellyfin' | 'emby' | 'plex' | 'webdav'

interface NasCfg {
  type: NasType
  url: string
  username: string
  password: string
  token: string
}

const KIND_LABEL: Record<NasType, string> = {
  jellyfin: 'Jellyfin',
  emby: 'Emby',
  plex: 'Plex',
  webdav: 'WebDAV'
}

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url.replace(/^https?:\/\//i, '').replace(/\/.*$/, '') || url
  }
}

function localTitle(it: LocalVideoItem): string {
  return it.scrapedTitle || parseMediaName(it.name).title || it.name
}

function nasHeaders(cfg: NasCfg): Record<string, string> | undefined {
  if (cfg.type !== 'webdav' || (!cfg.username && !cfg.password)) return undefined
  try {
    const bytes = new TextEncoder().encode(`${cfg.username}:${cfg.password}`)
    let bin = ''
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!)
    return { Authorization: `Basic ${btoa(bin)}` }
  } catch {
    return undefined
  }
}

/**
 * 空壳模式首页（对齐 PC 端）：只聚合本地视频和 NAS 片库，不请求在线分类与推荐。
 * 订阅、收藏、观看历史和设置都没删，退出模式就回到在线首页。
 */
export function LibraryHome(): JSX.Element {
  const navigate = useNavigate()
  const location = useLocation()
  const q = useMemo(() => new URLSearchParams(location.search).get('q')?.trim() ?? '', [location.search])

  const [videos, setVideos] = useState<LocalVideoItem[]>([])
  const [localBusy, setLocalBusy] = useState(true)
  const [picking, setPicking] = useState(false)
  const [cfg, setCfg] = useState<NasCfg>({ type: 'jellyfin', url: '', username: '', password: '', token: '' })
  const [cfgLoaded, setCfgLoaded] = useState(false)
  const [nasHits, setNasHits] = useState<NasEntry[]>([])
  const [nasSearchBusy, setNasSearchBusy] = useState(false)
  const [nasSearchNote, setNasSearchNote] = useState('')

  const loadLocal = useCallback(async () => {
    try {
      const list = await window.api.localVideos.list()
      setVideos(Array.isArray(list) ? list : [])
    } catch {
      setVideos([])
    } finally {
      setLocalBusy(false)
    }
  }, [])

  const loadNasCfg = useCallback(async () => {
    try {
      const c = await window.api.nas.config()
      setCfg({ type: c.type, url: c.url, username: c.username, password: c.password, token: c.token })
    } catch {
      /* 读取失败按未配置处理 */
    } finally {
      setCfgLoaded(true)
    }
  }, [])

  useEffect(() => {
    document.title = '我的片库 · MovieSMX'
    return () => {
      document.title = 'MovieSMX'
    }
  }, [])

  useEffect(() => {
    void loadLocal()
    void loadNasCfg()
    const onVis = (): void => {
      if (document.visibilityState === 'visible') {
        void loadLocal()
        void loadNasCfg()
      }
    }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [loadLocal, loadNasCfg])

  const nasConfigured = Boolean(cfgLoaded && cfg.url.trim())

  useEffect(() => {
    if (!q) {
      setNasHits([])
      setNasSearchNote('')
      setNasSearchBusy(false)
      return
    }
    if (!cfgLoaded) return
    if (!cfg.url.trim()) {
      setNasHits([])
      setNasSearchNote('还没有配置 NAS 片库，先连接 WebDAV / Emby / Jellyfin / Plex 再搜索。')
      setNasSearchBusy(false)
      return
    }
    let alive = true
    setNasSearchBusy(true)
    setNasSearchNote('')
    window.api.nas
      .list('', cfg)
      .then((list) => {
        if (!alive) return
        const kw = q.toLowerCase()
        setNasHits((Array.isArray(list) ? list : []).filter((e) => e.name.toLowerCase().includes(kw)).slice(0, 60))
      })
      .catch((e: unknown) => {
        if (!alive) return
        setNasHits([])
        setNasSearchNote((e as Error)?.message || 'NAS 片库读取失败')
      })
      .finally(() => {
        if (alive) setNasSearchBusy(false)
      })
    return () => {
      alive = false
    }
  }, [q, cfg, cfgLoaded])

  async function pickLocal(): Promise<void> {
    if (picking) return
    setPicking(true)
    try {
      const r = await window.api.localVideos.pick()
      if (!r.ok) {
        if (r.error && r.error !== '已取消' && r.error !== '没有选择视频') toast(r.error)
        return
      }
      setVideos(r.items || [])
      toast(`已添加 ${r.items?.length ?? 0} 个本地视频`)
    } catch (e) {
      toast((e as Error)?.message || '选择视频失败')
    } finally {
      setPicking(false)
    }
  }

  function playLocal(it: LocalVideoItem): void {
    const url = window.api.localVideos.playableUrl(it.uri)
    if (!url) {
      toast('这个文件的地址不可用')
      return
    }
    setDirectPayload({
      url,
      title: localTitle(it),
      subtitle: it.size ? `${fmtBytes(it.size)}${it.duration ? ` · ${fmtTime(it.duration)}` : ''}` : '',
      local: true,
      localId: it.id,
      startAt: it.position
    })
  }

  function playNas(e: NasEntry): void {
    if (!e.playUrl) {
      navigate('/nas')
      return
    }
    let url = e.playUrl
    const headers0 = nasHeaders(cfg)
    const headers = headers0 ? { ...headers0 } : undefined
    if (cfg.type === 'webdav' && headers) {
      try {
        const u = new URL(url)
        u.username = ''
        u.password = ''
        url = u.toString()
      } catch {
        /* ignore */
      }
    }
    setDirectPayload({
      url,
      title: e.name,
      subtitle: hostOf(cfg.url),
      headers,
      local: false,
      hls: /\.m3u8(\?|$)/i.test(url),
      preferNative: true
    })
  }

  const localHits = useMemo(() => {
    const kw = q.toLowerCase()
    if (!kw) return []
    return videos.filter(
      (it) => it.name.toLowerCase().includes(kw) || localTitle(it).toLowerCase().includes(kw)
    )
  }, [q, videos])

  const recent = useMemo(
    () =>
      [...videos].sort((a, b) => {
        const ap = a.position > 5 ? 1 : 0
        const bp = b.position > 5 ? 1 : 0
        if (ap !== bp) return bp - ap
        return 0
      }),
    [videos]
  )

  const emptyLibrary = !localBusy && !videos.length && !nasConfigured

  return (
    <div className="page library-page">
      <div className="cat-bar">
        <h2 className="page-title">我的片库</h2>
        <div className="cat-tools">
          <span className="library-mode-pill">
            <Icon name="layers" size={13} /> 空壳模式
          </span>
          <button type="button" className="btn btn-sm" disabled={picking} onClick={() => void pickLocal()}>
            {picking ? <span className="spin" /> : <Icon name="folder" size={14} />} 打开本地视频
          </button>
          <button type="button" className="btn btn-sm" onClick={() => navigate('/nas')}>
            <Icon name="nas" size={14} /> 管理 NAS 片库
          </button>
        </div>
      </div>

      {q ? (
        <>
          <div className="library-search-head">
            <div>
              <div className="library-search-title">搜索「{q}」</div>
              <div className="muted">
                本地视频 {localHits.length} 个 · NAS 根目录 {nasHits.length} 个
                {nasSearchBusy ? ' · 正在搜索 NAS…' : ''}
              </div>
            </div>
            <button type="button" className="btn btn-sm" onClick={() => navigate('/library')}>
              返回我的片库
            </button>
          </div>
          {nasSearchNote ? <div className="library-search-note">{nasSearchNote}</div> : null}

          {localHits.length ? (
            <>
              <div className="section-head lib-sec-head">
                <h3 className="section-title">本地视频</h3>
                <span className="section-more muted">来自本地视频库</span>
              </div>
              <div className="lib-local-list">
                {localHits.map((it) => (
                  <LocalRow key={it.id} item={it} onOpen={() => playLocal(it)} />
                ))}
              </div>
            </>
          ) : null}

          {nasHits.length ? (
            <>
              <div className="section-head lib-sec-head">
                <h3 className="section-title">NAS 片库</h3>
                <span className="section-more muted">{KIND_LABEL[cfg.type]} · 根目录</span>
              </div>
              <div className="library-nas-results">
                {nasHits.map((e) => (
                  <button
                    key={e.path}
                    type="button"
                    className="library-nas-result"
                    onClick={() => (e.playUrl ? playNas(e) : navigate('/nas'))}
                  >
                    <span className="library-nas-result-ic">
                      <Icon name={e.playUrl ? 'play' : 'folder'} size={18} />
                    </span>
                    <span className="library-nas-result-main">
                      <span className="library-nas-result-name">{e.name}</span>
                      <span className="library-nas-result-sub">
                        {KIND_LABEL[cfg.type]} · {hostOf(cfg.url)}
                      </span>
                    </span>
                    <span className="library-nas-result-go">{e.playUrl ? '播放' : '文件夹'}</span>
                  </button>
                ))}
              </div>
            </>
          ) : null}

          {!localHits.length && !nasHits.length && !nasSearchBusy ? (
            <div className="empty-tip">
              本地视频和 NAS 根目录里都没有找到「{q}」。可以换个关键词，或者去 NAS 片库按目录浏览。
            </div>
          ) : null}
        </>
      ) : (
        <>
          <div className="library-banner">
            <Icon name="layers" size={16} />
            <span>
              空壳模式已开启，首页只显示本地视频和 NAS 片库。在线订阅、收藏和观看历史都原样保留，退出模式即可恢复。
            </span>
          </div>

          {!localBusy && !cfgLoaded ? (
            <div className="library-empty-small">正在读取本地视频和 NAS 配置…</div>
          ) : emptyLibrary ? (
            <div className="library-welcome">
              <div className="library-welcome-ic">
                <Icon name="layers" size={30} />
              </div>
              <h3>片库还是空的</h3>
              <p>
                先添加本地视频，或者在 NAS 片库里接入 WebDAV、Emby、Jellyfin、Plex。
                接入后会一直留在这里，下次打开直接看。
              </p>
              <div className="library-welcome-actions">
                <button type="button" className="btn btn-primary" disabled={picking} onClick={() => void pickLocal()}>
                  <Icon name="folder" size={14} /> 添加本地视频
                </button>
                <button type="button" className="btn" onClick={() => navigate('/nas')}>
                  <Icon name="nas" size={14} /> 连接 NAS 片库
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="library-quick-grid">
                <button type="button" className="library-quick-card" disabled={picking} onClick={() => void pickLocal()}>
                  <span className="library-quick-ic">
                    <Icon name="folder" size={22} />
                  </span>
                  <span className="library-quick-main">
                    <span className="library-quick-title">本地视频</span>
                    <span className="library-quick-sub">
                      {videos.length ? `${videos.length} 个本地视频` : '添加手机里的视频就能直接播'}
                    </span>
                  </span>
                  <Icon name="chevron-right" size={16} />
                </button>
                <button type="button" className="library-quick-card" onClick={() => navigate('/nas')}>
                  <span className="library-quick-ic">
                    <Icon name="nas" size={22} />
                  </span>
                  <span className="library-quick-main">
                    <span className="library-quick-title">NAS 片库</span>
                    <span className="library-quick-sub">
                      {nasConfigured
                        ? `${KIND_LABEL[cfg.type]} · ${hostOf(cfg.url)}`
                        : '连接 WebDAV / Emby / Jellyfin / Plex'}
                    </span>
                  </span>
                  <Icon name="chevron-right" size={16} />
                </button>
              </div>

              <div className="section-head lib-sec-head">
                <h3 className="section-title">本地视频</h3>
                <button type="button" className="link-btn" onClick={() => navigate('/local')}>
                  查看全部
                </button>
              </div>
              {localBusy ? (
                <div className="library-empty-small">正在读取本地视频…</div>
              ) : recent.length ? (
                <div className="lib-local-list">
                  {recent.slice(0, 12).map((it) => (
                    <LocalRow key={it.id} item={it} onOpen={() => playLocal(it)} />
                  ))}
                </div>
              ) : (
                <div className="library-empty-small">
                  还没有本地视频。点「打开本地视频」选一个文件，之后会一直留在这里。
                </div>
              )}

              <div className="section-head lib-sec-head">
                <h3 className="section-title">NAS 片库</h3>
                <button type="button" className="link-btn" onClick={() => navigate('/nas')}>
                  管理连接
                </button>
              </div>
              {!cfgLoaded ? (
                <div className="library-empty-small">正在读取 NAS 配置…</div>
              ) : nasConfigured ? (
                <div className="library-nas-grid">
                  <button type="button" className="library-nas-card" onClick={() => navigate('/nas')}>
                    <span className="library-nas-ic">
                      <Icon name="nas" size={20} />
                    </span>
                    <span className="library-nas-main">
                      <span className="library-nas-name">{KIND_LABEL[cfg.type]} 片库</span>
                      <span className="library-nas-sub">{hostOf(cfg.url)}</span>
                    </span>
                    <span className="library-nas-state is-on">已配置</span>
                  </button>
                </div>
              ) : (
                <div className="library-empty-small">
                  还没有 NAS 连接。去「NAS 片库」添加 WebDAV、Emby、Jellyfin 或 Plex。
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  )
}

function LocalRow({ item, onOpen }: { item: LocalVideoItem; onOpen: () => void }): JSX.Element {
  const title = localTitle(item)
  const pos = item.position || 0
  const dur = item.duration || 0
  const pct = dur > 0 ? Math.min(100, Math.round((pos / dur) * 100)) : 0
  return (
    <button type="button" className="lib-local-row" onClick={onOpen}>
      <span className="lib-local-ic">
        <Icon name="play" size={14} />
      </span>
      <span className="lib-local-meta">
        <span className="lib-local-name" title={item.name}>
          {title}
        </span>
        <span className="lib-local-sub">
          {dur ? `${fmtTime(pos)} / ${fmtTime(dur)}` : pos > 5 ? `看到 ${fmtTime(pos)}` : item.size ? fmtBytes(item.size) : '本地视频'}
          {pct ? ` · ${pct}%` : ''}
        </span>
      </span>
    </button>
  )
}