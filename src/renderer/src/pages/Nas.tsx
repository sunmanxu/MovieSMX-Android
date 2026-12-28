import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { NasEntry } from '@shared/types'
import { cleanNasPort, composeNasUrl, defaultNasPort, splitNasAddress } from '@shared/nasUrl'
import { Icon } from '@/components/Icon'
import { fmtBytes } from '@/lib/format'
import { parseMediaName } from '@/lib/mediaParse'
import { toast } from '@/store'
import { LibraryModeDialogs, useLibraryModeControl } from '@/components/LibraryModeControl'
import { setDirectPayload } from '@/lib/directPayload'

type NasType = 'jellyfin' | 'emby' | 'plex' | 'webdav'

const TYPES: { id: NasType; label: string; hint: string }[] = [
  { id: 'jellyfin', label: 'Jellyfin', hint: '如 192.168.1.10 或 https://nas.example.com/路径' },
  { id: 'emby', label: 'Emby', hint: '如 192.168.1.10 或 https://emby.example.com/路径' },
  { id: 'plex', label: 'Plex', hint: '如 192.168.1.10 或 https://plex.example.com' },
  { id: 'webdav', label: 'WebDAV', hint: '如 192.168.1.10 或 https://dav.example.com/dav' }
]

interface Cfg {
  type: NasType
  url: string
  username: string
  password: string
  token: string
}

interface NasScrape {
  title?: string
  year?: string
  ep?: string
  poster?: string
  rating?: number
}

export function Nas(): JSX.Element {
  const libraryMode = useLibraryModeControl()
  const [cfg, setCfg] = useState<Cfg>({ type: 'jellyfin', url: '', username: '', password: '', token: '' })
  const [address, setAddress] = useState('')
  const [port, setPort] = useState(() => defaultNasPort('jellyfin'))
  const [loaded, setLoaded] = useState(false)
  const [showCfg, setShowCfg] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testMsg, setTestMsg] = useState('')
  const [testOk, setTestOk] = useState(false)
  const [stack, setStack] = useState<{ path: string; name: string }[]>([{ path: '', name: '根目录' }])
  const [items, setItems] = useState<NasEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [connected, setConnected] = useState(false)
  const [scrapes, setScrapes] = useState<Record<string, NasScrape>>({})
  const triedScrapeRef = useRef<Set<string>>(new Set())

  /* NAS 视频刮削：按文件名识别剧名/年份/季集并拉豆瓣海报评分（按路径缓存，本次会话不重复请求） */
  useEffect(() => {
    const files = items
      .filter((e) => !e.isDir && e.playUrl && !triedScrapeRef.current.has(e.path))
      .slice(0, 10)
    if (!files.length) return
    let cancelled = false
    void (async () => {
      for (const e of files) {
        if (cancelled) break
        triedScrapeRef.current.add(e.path)
        const p = parseMediaName(e.name)
        if (!p.title) continue
        const year = p.year ? String(p.year) : ''
        const ep = [
          typeof p.season === 'number' ? `S${String(p.season).padStart(2, '0')}` : '',
          typeof p.episode === 'number' ? `E${String(p.episode).padStart(2, '0')}` : ''
        ]
          .filter(Boolean)
          .join('')
        const info: NasScrape = {
          title: p.title,
          ...(year ? { year } : {}),
          ...(ep ? { ep } : {})
        }
        try {
          const meta = await window.api.meta.detail(p.title, year)
          const d = meta?.douban
          if (d) {
            if (d.title) info.title = d.title
            if (d.pic) info.poster = d.pic
            if (d.rating) info.rating = d.rating
            if (!info.year && d.year) info.year = d.year
          }
        } catch {
          /* 断网时保留文件名解析出的剧名 */
        }
        if (cancelled) break
        setScrapes((prev) => ({ ...prev, [e.path]: info }))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [items])

  useEffect(() => {
    void (async () => {
      try {
        const c = await window.api.nas.config()
        const parts = splitNasAddress(c.url, c.type)
        setCfg({ type: c.type, url: c.url, username: c.username, password: c.password, token: c.token })
        setAddress(parts.address)
        setPort(parts.port)
        if (!c.url) setShowCfg(true)
      } catch {
        /* ignore */
      }
      setLoaded(true)
    })()
  }, [])

  const cur = stack[stack.length - 1]!

  const browse = useCallback(async (path: string, c?: Cfg): Promise<void> => {
    const useCfg = c || cfg
    setLoading(true)
    setError('')
    try {
      const list = await window.api.nas.list(path, useCfg)
      setItems(list)
      setConnected(true)
    } catch (e) {
      const msg = (e as Error)?.message || '读取 NAS 失败'
      setError(msg)
      setItems([])
      setConnected(false)
    } finally {
      setLoading(false)
    }
  }, [cfg])

  useEffect(() => {
    if (loaded && cfg.url && !connected && !loading && !error) {
      void browse('', cfg)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded])

  const isHttpUrl = (v: string): boolean => /^https?:\/\//i.test(v.trim())

  const syncDraft = (): void => {
    const raw = address.trim()
    if (!raw) return
    // 粘贴 https://域名 这类反代地址时，端口框还停在 8096 默认值的话自动采用 443，避免被强加上 8096
    let usePort = port
    if (/^https:\/\//i.test(raw)) {
      const rawParts = splitNasAddress(raw, cfg.type)
      if (rawParts.port === '443' && (!port.trim() || port.trim() === defaultNasPort(cfg.type))) {
        usePort = '443'
      }
    }
    const built = composeNasUrl(raw, usePort, cfg.type)
    const parts = splitNasAddress(built, cfg.type)
    setAddress(parts.address)
    setPort(parts.port)
  }

  const switchType = (nextType: NasType): void => {
    const prevDefault = defaultNasPort(cfg.type)
    const nextDefault = defaultNasPort(nextType)
    setPort((p) => (!p.trim() || p.trim() === prevDefault ? nextDefault : p))
    setCfg((c) => ({ ...c, type: nextType }))
    setTestMsg('')
    setConnected(false)
  }

  const save = async (): Promise<Cfg> => {
    const builtUrl = composeNasUrl(address, port, cfg.type)
    const next = { ...cfg, url: builtUrl }
    const saved = await window.api.nas.setConfig(next)
    const parts = splitNasAddress(saved.url, saved.type)
    setCfg({ type: saved.type, url: saved.url, username: saved.username, password: saved.password, token: saved.token })
    setAddress(parts.address)
    setPort(parts.port)
    return saved as Cfg
  }

  const onTest = async (): Promise<void> => {
    if (!address.trim()) {
      toast('先填写服务器地址')
      return
    }
    const builtUrl = composeNasUrl(address, port, cfg.type)
    if (!isHttpUrl(builtUrl)) {
      toast('地址需要是 http:// 或 https://，或直接填 IP / 域名')
      return
    }
    setTesting(true)
    setTestMsg('')
    try {
      const saved = await save()
      const r = await window.api.nas.test(saved)
      setTestOk(r.ok)
      setTestMsg(r.message)
      if (r.ok) {
        setConnected(false)
        setStack([{ path: '', name: '根目录' }])
        void browse('', saved)
      }
    } catch (e) {
      setTestOk(false)
      setTestMsg((e as Error)?.message || '连接失败')
    } finally {
      setTesting(false)
    }
  }

  const openDir = (e: NasEntry): void => {
    const nextStack = [...stack, { path: e.path, name: e.name }]
    setStack(nextStack)
    void browse(e.path)
  }

  const jump = (i: number): void => {
    const next = stack.slice(0, i + 1)
    setStack(next)
    void browse(next[next.length - 1]!.path)
  }

  const webdavHeaders = useMemo((): Record<string, string> | undefined => {
    if (cfg.type !== 'webdav' || (!cfg.username && !cfg.password)) return undefined
    try {
      const raw = `${cfg.username}:${cfg.password}`
      const bytes = new TextEncoder().encode(raw)
      let bin = ''
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!)
      return { Authorization: `Basic ${btoa(bin)}` }
    } catch {
      return undefined
    }
  }, [cfg.type, cfg.username, cfg.password])

  const play = (e: NasEntry): void => {
    if (!e.playUrl) return
    let url = e.playUrl
    const headers = webdavHeaders ? { ...webdavHeaders } : undefined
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
      subtitle: cur.name,
      headers,
      local: false,
      hls: /\.m3u8(\?|$)/i.test(url),
      preferNative: true
    })
  }

  const playable = (e: NasEntry): boolean => Boolean(e.playUrl)

  return (
    <div className="page nas-page">
      <div className="page-head">
        <div>
          <h1>NAS 片库</h1>
          <div className="page-sub">连接家里的 Jellyfin / Emby / Plex / WebDAV，直接浏览和在线播放，不占手机空间</div>
        </div>
        <div className="head-actions">
          <button
            type="button"
            className={`btn${libraryMode.on ? ' nas-mode-on' : ''}`}
            title={
              libraryMode.on
                ? '退出空壳模式，恢复在线找片'
                : '开启空壳模式：首页只显示本地视频和 NAS 片库'
            }
            onClick={() => {
              if (libraryMode.on) void libraryMode.exitLibraryMode()
              else libraryMode.setStage(1)
            }}
          >
            <Icon name={libraryMode.on ? 'home' : 'layers'} size={14} />{' '}
            {libraryMode.on ? '退出空壳模式' : '空壳模式'}
          </button>
          <button
            type="button"
            className={`btn${showCfg ? '' : ' btn-primary'}`}
            onClick={() => setShowCfg((v) => !v)}
          >
            <Icon name={showCfg ? 'settings' : 'plus'} size={15} /> {showCfg ? '收起设置' : '添加连接'}
          </button>
        </div>
      </div>

      {showCfg ? (
        <div className="panel nas-cfg">
          <div className="seg seg-inline nas-types">
            {TYPES.map((t) => (
              <button
                key={t.id}
                type="button"
                className={cfg.type === t.id ? 'on' : ''}
                onClick={() => switchType(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div className="nas-cfg-grid">
            <div className="nas-addr-field">
              <span>服务器地址</span>
              <div className="nas-addr-row">
                <input
                  className="input"
                  value={address}
                  inputMode="url"
                  autoCapitalize="off"
                  autoCorrect="off"
                  placeholder={TYPES.find((t) => t.id === cfg.type)?.hint}
                  onChange={(e) => setAddress(e.target.value)}
                  onBlur={syncDraft}
                />
                <label className="nas-port-field">
                  <span>端口</span>
                  <input
                    className="input"
                    value={port}
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder={defaultNasPort(cfg.type) || '可选'}
                    onChange={(e) => setPort(e.target.value.replace(/\D/g, '').slice(0, 5))}
                    onBlur={() => setPort(cleanNasPort(port) || defaultNasPort(cfg.type))}
                  />
                </label>
              </div>
            </div>
            {cfg.type === 'plex' ? (
              <label>
                <span>Plex Token</span>
                <input
                  className="input"
                  type="password"
                  value={cfg.token}
                  autoComplete="off"
                  placeholder="X-Plex-Token"
                  onChange={(e) => setCfg((c) => ({ ...c, token: e.target.value }))}
                />
              </label>
            ) : (
              <>
                <label>
                  <span>{cfg.type === 'webdav' ? '用户名（可选）' : '用户名'}</span>
                  <input
                    className="input"
                    value={cfg.username}
                    autoCapitalize="off"
                    autoCorrect="off"
                    autoComplete="off"
                    onChange={(e) => setCfg((c) => ({ ...c, username: e.target.value }))}
                  />
                </label>
                <label>
                  <span>{cfg.type === 'webdav' ? '密码（可选）' : '密码'}</span>
                  <input
                    className="input"
                    type="password"
                    value={cfg.password}
                    autoComplete="off"
                    onChange={(e) => setCfg((c) => ({ ...c, password: e.target.value }))}
                  />
                </label>
                {cfg.type !== 'webdav' ? (
                  <label>
                    <span>API Key（可选，填了可跳过账号密码）</span>
                    <input
                      className="input"
                      type="password"
                      value={cfg.token}
                      autoComplete="off"
                      onChange={(e) => setCfg((c) => ({ ...c, token: e.target.value }))}
                    />
                  </label>
                ) : null}
              </>
            )}
          </div>
          <div className="nas-cfg-foot">
            <button type="button" className="btn" disabled={testing} onClick={() => void save().then(() => toast('设置已保存'))}>
              保存
            </button>
            <button type="button" className="btn btn-primary" disabled={testing} onClick={() => void onTest()}>
              {testing ? <span className="spin" /> : null} 测试连接并浏览
            </button>
            {testMsg ? <span className={`nas-test ${testOk ? 'ok' : 'bad'}`}>{testMsg}</span> : null}
          </div>
        </div>
      ) : null}

      <div className="nas-bar panel">
        <div className="nas-crumbs">
          {stack.map((s, i) => (
            <span key={`${s.path}-${i}`} className="nas-crumb-wrap">
              {i > 0 ? <Icon name="chevron-right" size={14} /> : <Icon name="folder" size={15} />}
              <button type="button" className={`nas-crumb${i === stack.length - 1 ? ' on' : ''}`} onClick={() => jump(i)}>
                {s.name}
              </button>
            </span>
          ))}
        </div>
        <button type="button" className="btn btn-sm" disabled={loading} onClick={() => void browse(cur.path)}>
          <Icon name="refresh" size={14} /> 刷新
        </button>
      </div>

      {loading ? (
        <div className="state-line">
          <span className="spin" /> 正在读取 {cur.name}…
        </div>
      ) : error ? (
        <div className="empty-panel">
          <Icon name="alert" size={32} />
          <div className="empty-title">连不上 NAS</div>
          <div className="empty-sub">{error}</div>
          <div className="nas-err-actions">
            <button type="button" className="btn btn-primary" onClick={() => void browse(cur.path)}>
              重试
            </button>
            <button type="button" className="btn" onClick={() => setShowCfg(true)}>
              检查连接设置
            </button>
          </div>
        </div>
      ) : items.length === 0 ? (
        <div className="empty-panel">
          <Icon name="folder" size={32} />
          <div className="empty-title">这个目录是空的</div>
          <div className="empty-sub">{cfg.url ? '换个目录看看，或者检查 NAS 上是否有这个媒体库' : '点右上角「添加连接」填写 NAS 地址'}</div>
        </div>
      ) : (
        <div className="nas-list">
          {items.map((e, i) => {
            const info = scrapes[e.path]
            const shownName = info?.title || e.name
            const badges = [info?.year, info?.ep, info?.rating ? `★ ${info.rating.toFixed(1)}` : ''].filter(Boolean).join(' · ')
            return (
              <button
                key={`${e.path}-${i}`}
                type="button"
                className={`nas-row${e.isDir ? ' is-dir' : ''}${playable(e) ? ' is-playable' : ''}${info?.poster ? ' has-poster' : ''}`}
                disabled={!e.isDir && !playable(e)}
                onClick={() => (e.isDir ? openDir(e) : play(e))}
              >
                <span
                  className="nas-ico"
                  style={info?.poster ? { backgroundImage: `url("${info.poster}")` } : undefined}
                >
                  {!info?.poster ? <Icon name={e.isDir ? 'folder' : playable(e) ? 'play-circle' : 'file'} size={18} /> : null}
                </span>
                <span className="nas-name">
                  {shownName}
                  {info && badges ? <i className="nas-badge">{badges}</i> : null}
                </span>
                <span className="nas-sub">
                  {e.isDir ? '文件夹' : e.size ? fmtBytes(e.size) : playable(e) ? '可播放' : '不支持的文件'}
                </span>
                {e.isDir || playable(e) ? <Icon name="chevron-right" size={16} /> : null}
              </button>
            )
          })}
        </div>
      )}
      {connected && !loading ? <div className="nas-foot muted">已连接：{cfg.type.toUpperCase()} · {cfg.url}</div> : null}
      <LibraryModeDialogs
        stage={libraryMode.stage}
        busy={libraryMode.busy}
        onCancel={() => libraryMode.setStage(0)}
        onBack={() => libraryMode.setStage(1)}
        onNext={() => libraryMode.setStage(2)}
        onConfirm={() => void libraryMode.enterLibraryMode()}
      />
    </div>
  )
}