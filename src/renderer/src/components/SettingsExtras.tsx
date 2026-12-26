import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { AppSettings, FollowSyncStatus } from '@shared/types'
import { Icon } from '@/components/Icon'
import { loadLibrary, loadSubs, refreshFollows, toast, updateSettings, useStore } from '@/store'
import { fmtBytes } from '@/lib/format'

export type SettingsExtraSectionId =
  | 'home'
  | 'play-extra'
  | 'danmaku-sources'
  | 'tmdb'
  | 'progress-sync'
  | 'sync'
  | 'backup'
  | 'diagnostics'
  | 'lan'

export type SettingsSectionClass = (id: SettingsExtraSectionId) => string

/* ------------------------------------------------------------------ 首页 */

function HomeSection({ sectionClass }: { sectionClass: SettingsSectionClass }): JSX.Element {
  const settings = useStore((s) => s.settings)
  const cols = settings.homeCols ?? 0
  return (
    <section className={sectionClass('home')}>
      <div className="section-head">
        <h3 className="section-title">首页布局</h3>
        <span className="section-more muted">改完回首页生效</span>
      </div>
      <div className="panel">
        <div className="kv">
          <div className="kv-key">今日精选大图</div>
          <div className="kv-value">
            <button
              type="button"
              role="switch"
              aria-checked={settings.homeHero !== false}
              className={`switch${settings.homeHero !== false ? ' on' : ''}`}
              onClick={() => updateSettings({ homeHero: !(settings.homeHero !== false) })}
            >
              <span />
            </button>
            <span className="muted kv-inline-hint">首页顶部展示今日精选 Hero 横图</span>
          </div>
        </div>
        <div className="kv">
          <div className="kv-key">每行卡片数</div>
          <div className="kv-value">
            <div className="seg seg-inline">
              {[
                { v: 0, label: '自动' },
                { v: 4, label: '4 列' },
                { v: 5, label: '5 列' },
                { v: 6, label: '6 列' }
              ].map((o) => (
                <button key={o.v} type="button" className={cols === o.v ? 'on' : ''} onClick={() => updateSettings({ homeCols: o.v })}>
                  {o.label}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="kv">
          <div className="kv-key">模块开关</div>
          <div className="kv-value look-toggles">
            <label className="look-check">
              <input
                type="checkbox"
                checked={settings.homeShowIp !== false}
                onChange={(e) => updateSettings({ homeShowIp: e.target.checked })}
              />
              <span>漫威 / DC 专区</span>
            </label>
            <label className="look-check">
              <input
                type="checkbox"
                checked={settings.homeShowSort !== false}
                onChange={(e) => updateSettings({ homeShowSort: e.target.checked })}
              />
              <span>榜单排序条</span>
            </label>
            <label className="look-check">
              <input
                type="checkbox"
                checked={settings.homeShowPicks !== false}
                onChange={(e) => updateSettings({ homeShowPicks: e.target.checked })}
              />
              <span>精选好片</span>
            </label>
          </div>
        </div>
      </div>
    </section>
  )
}

/* ------------------------------------------------------------------ 播放 */

function PlaySection({ sectionClass }: { sectionClass: SettingsSectionClass }): JSX.Element {
  const settings = useStore((s) => s.settings)
  const buf = settings.bufferSec ?? 30
  return (
    <section className={sectionClass('play-extra')}>
      <div className="section-head">
        <h3 className="section-title">播放预检与缓冲</h3>
        <span className="section-more muted">网络不稳时把缓冲调大一些</span>
      </div>
      <div className="panel">
        <div className="kv">
          <div className="kv-key">起播预检</div>
          <div className="kv-value">
            <button
              type="button"
              role="switch"
              aria-checked={settings.preflight !== false}
              className={`switch${settings.preflight !== false ? ' on' : ''}`}
              onClick={() => updateSettings({ preflight: !(settings.preflight !== false) })}
            >
              <span />
            </button>
            <span className="muted kv-inline-hint">播放前先探一下线路，被封/超时的线路自动换源</span>
          </div>
        </div>
        <div className="kv">
          <div className="kv-key">HLS 缓冲</div>
          <div className="kv-value">
            <div className="seg seg-inline">
              {[30, 60, 120, 240, 360].map((n) => (
                <button key={n} type="button" className={buf === n ? 'on' : ''} onClick={() => updateSettings({ bufferSec: n })}>
                  {n} 秒
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

/* ------------------------------------------------------------------ 弹幕多源 */

function DanmakuSourcesSection({ sectionClass }: { sectionClass: SettingsSectionClass }): JSX.Element {
  const settings = useStore((s) => s.settings)
  const bases = settings.danmakuBases ?? []
  const onlyDandan = settings.danmakuOnlyDandan === true
  const [draft, setDraft] = useState('')
  const [probe, setProbe] = useState<Record<string, string>>({})

  const save = (list: string[]): void => {
    updateSettings({ danmakuBases: list.slice(0, 8) })
    toast('弹幕源已保存')
  }

  const add = (): void => {
    const v = draft.trim().replace(/\/+$/, '')
    if (!/^https?:\/\//i.test(v)) {
      toast('地址需要以 http:// 或 https:// 开头')
      return
    }
    if (bases.includes(v)) {
      toast('这个地址已经在列表里了')
      return
    }
    if (bases.length >= 8) {
      toast('最多 8 个弹幕源')
      return
    }
    save([...bases, v])
    setDraft('')
  }

  const test = async (base: string): Promise<void> => {
    setProbe((p) => ({ ...p, [base]: '连接中…' }))
    const ctl = new AbortController()
    const timer = window.setTimeout(() => ctl.abort(), 8000)
    try {
      const res = await fetch(`${base}/api/v2/search/anime?keyword=test`, { signal: ctl.signal })
      setProbe((p) => ({ ...p, [base]: res.ok ? '连接正常' : `HTTP ${res.status}` }))
    } catch {
      setProbe((p) => ({ ...p, [base]: '连不上' }))
    } finally {
      window.clearTimeout(timer)
    }
  }

  return (
    <section className={sectionClass('danmaku-sources')}>
      <div className="section-head">
        <h3 className="section-title">弹幕多源</h3>
        <span className="section-more muted">按优先级从上到下尝试，留空使用内置服务</span>
      </div>
      <div className="panel">
        <div className="kv">
          <div className="kv-key">仅使用弹弹 play</div>
          <div className="kv-value">
            <button
              type="button"
              role="switch"
              aria-checked={onlyDandan}
              aria-label="仅使用弹弹 play"
              title={onlyDandan ? '仅使用弹弹 play：开' : '仅使用弹弹 play：关'}
              className={`switch${onlyDandan ? ' on' : ''}`}
              onClick={() => updateSettings({ danmakuOnlyDandan: !onlyDandan })}
            >
              <span />
            </button>
            <span className="muted kv-inline-hint">
              {onlyDandan
                ? '开启后只请求弹弹 play，不请求本地多平台聚合'
                : '关闭时默认并行融合本地聚合与弹弹 play'}
            </span>
          </div>
        </div>
        {bases.length === 0 ? (
          <div className="muted dm-multi-empty">当前使用内置弹幕服务。可以添加其他弹弹play 兼容地址做备用，最多 8 个。</div>
        ) : (
          <div className="dm-multi-list">
            {bases.map((b, i) => (
              <div key={b} className="dm-multi-row">
                <span className="dm-multi-idx">{i + 1}</span>
                <span className="dm-multi-url mono">{b}</span>
                {probe[b] ? <span className={`dm-multi-probe${probe[b] === '连接正常' ? ' ok' : ''}`}>{probe[b]}</span> : null}
                <button type="button" className="btn btn-sm" onClick={() => void test(b)}>
                  测试
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={i === 0}
                  title="上移"
                  onClick={() => {
                    const next = bases.slice()
                    ;[next[i - 1], next[i]] = [next[i]!, next[i - 1]!]
                    save(next)
                  }}
                >
                  <Icon name="arrow-up" size={14} />
                </button>
                <button type="button" className="btn btn-sm btn-ghost danger" onClick={() => save(bases.filter((x) => x !== b))}>
                  <Icon name="trash" size={14} />
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="dm-multi-add">
          <input
            className="input"
            value={draft}
            placeholder="https://example.com（弹弹play 兼容接口）"
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') add()
            }}
          />
          <button type="button" className="btn btn-primary btn-sm" onClick={add}>
            <Icon name="plus" size={14} /> 添加
          </button>
        </div>
      </div>
    </section>
  )
}

/* ------------------------------------------------------------------ TMDB */

function TmdbSection({ sectionClass }: { sectionClass: SettingsSectionClass }): JSX.Element {
  const settings = useStore((s) => s.settings)
  const [key, setKey] = useState(settings.tmdbKey ?? '')
  useEffect(() => setKey(settings.tmdbKey ?? ''), [settings.tmdbKey])
  return (
    <section className={sectionClass('tmdb')}>
      <div className="section-head">
        <h3 className="section-title">TMDB 横图与资料</h3>
        <span className="section-more muted">可选：填了之后详情页背景使用高清横图，演员头像多一个来源</span>
      </div>
      <div className="panel">
        <div className="dm-multi-add">
          <input
            className="input"
            type="password"
            value={key}
            autoComplete="off"
            placeholder="TMDB API Key（v3 auth）"
            onChange={(e) => setKey(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => {
              updateSettings({ tmdbKey: key.trim() })
              toast(key.trim() ? 'TMDB Key 已保存' : '已清空 TMDB Key')
            }}
          >
            保存
          </button>
        </div>
        <div className="muted dm-multi-empty">不填也不影响使用，只是没有 TMDB 横图和额外头像来源。</div>
      </div>
    </section>
  )
}

/* ------------------------------------------------------------------ 云同步 */

interface SyncCfg {
  folderUri: string
  folderName: string
  auto: boolean
  interval: number
  lastAt: number
  lastResult: string
}

export function ProgressSyncSection({ sectionClass }: { sectionClass: SettingsSectionClass }): JSX.Element {
  const settings = useStore((s) => s.settings)
  const [url, setUrl] = useState(settings.followSyncUrl ?? '')
  const [user, setUser] = useState(settings.followSyncUser ?? '')
  const [code, setCode] = useState(settings.followSyncCode ?? '')
  const [showUrl, setShowUrl] = useState(false)
  const [showCode, setShowCode] = useState(false)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [stat, setStat] = useState<FollowSyncStatus | null>(null)
  const enabled = settings.followSyncOn !== false

  useEffect(() => {
    setUrl(settings.followSyncUrl ?? '')
  }, [settings.followSyncUrl])
  useEffect(() => {
    setUser(settings.followSyncUser ?? '')
  }, [settings.followSyncUser])
  useEffect(() => {
    setCode(settings.followSyncCode ?? '')
  }, [settings.followSyncCode])

  const refresh = useCallback(async (): Promise<void> => {
    try {
      setStat(await window.api.progressSync.status())
    } catch {
      setStat(null)
    }
  }, [])

  useEffect(() => {
    void refresh()
    return window.api.progressSync.onEvent(() => void refresh())
  }, [refresh])

  useEffect(() => {
    void refresh()
  }, [refresh, settings.followSyncAt, settings.followSyncOn])

  const save = async (patch: { url?: string; user?: string; code?: string; on?: boolean }): Promise<void> => {
    const next = await window.api.progressSync.set(patch)
    const settingsPatch: Partial<AppSettings> = { followSyncError: '', followSyncAt: next.at, followSyncOn: next.enabled }
    if (patch.url !== undefined) settingsPatch.followSyncUrl = next.url
    if (patch.user !== undefined) settingsPatch.followSyncUser = patch.user.trim()
    if (patch.code !== undefined) settingsPatch.followSyncCode = patch.code.trim()
    await updateSettings(settingsPatch)
    await refresh()
  }

  const runSync = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setNote('')
    try {
      await save({ url: url.trim(), user: user.trim(), code: code.trim() })
      const r = await window.api.progressSync.now()
      if (!r.ok) {
        setNote(r.error ?? '同步失败')
      } else {
        await Promise.allSettled([
          loadLibrary(),
          refreshFollows({ reload: true, check: false, silent: true }),
          loadSubs()
        ])
        setNote(`同步完成 · 本机共 ${r.total ?? r.pushed ?? 0} 条追剧/进度/订阅记录`)
      }
      await refresh()
    } catch (e) {
      setNote(`同步失败：${(e as Error)?.message || '未知错误'}`)
    } finally {
      setBusy(false)
    }
  }

  const lastAt = stat?.at || settings.followSyncAt || 0
  const lastText = lastAt ? new Date(lastAt).toLocaleString('zh-CN', { hour12: false }) : '还没同步过'
  const statusText = stat?.error
    ? stat.error
    : stat?.configured
      ? `${stat.enabled ? '自动同步已开启' : '自动同步已关闭'} · 上次同步：${lastText}`
      : '未启用 · 联系作者付费开通后获取用户名和同步码'
  const errorText = stat?.error || (note && !note.startsWith('同步完成') ? note : '')

  return (
    <section className={sectionClass('progress-sync')}>
      <div className="section-head">
        <h3 className="section-title">MovieSMX 同步</h3>
        <span className="section-more muted">手机、平板、电脑填同一个用户名和同步码，两者配对才能同步播放历史、继续观看、追剧列表和视频源（订阅源）</span>
      </div>
      <div className="panel ps-panel">
        <div className="sync-intro">
          <div className="sync-intro-title">
            <Icon name="info" size={14} /> 什么是 MovieSMX 同步？
          </div>
          <p>
            开启后会把播放历史、继续观看、追剧列表和视频源（订阅源）同步到 MovieSMX 官方服务器，手机、平板、电脑需要填同一个用户名和同步码，两者配对才能同步并自动对齐进度和片源。
          </p>
          <p>
            这是可选的付费内测功能：如需启用，请联系作者付费开通（前 50 名 9.9 元/年，之后 12 元/年）并获取用户名和同步码，拿到后填入下方对应输入框即可。
          </p>
        </div>
        <div className="kv">
          <div className="kv-key">同步服务地址</div>
          <div className="kv-value">
            <div className="ps-input-row">
              <input
                className="input"
                type={showUrl ? 'text' : 'password'}
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="官方同步服务地址（联系作者获取）"
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                disabled={busy}
                aria-label="同步服务地址"
              />
              <button
                type="button"
                className="btn btn-sm ps-eye"
                disabled={busy}
                onClick={() => setShowUrl((v) => !v)}
                aria-label={showUrl ? '隐藏同步服务地址' : '显示同步服务地址'}
                title={showUrl ? '隐藏同步服务地址' : '显示同步服务地址'}
              >
                <Icon name={showUrl ? 'eye-off' : 'eye'} size={14} />
              </button>
            </div>
          </div>
        </div>
        <div className="kv">
          <div className="kv-key">用户名</div>
          <div className="kv-value">
            <div className="ps-input-row">
              <input
                className="input"
                type="text"
                value={user}
                onChange={(e) => setUser(e.target.value)}
                placeholder="开通时登记的用户名"
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                disabled={busy}
                aria-label="同步用户名"
              />
            </div>
            <span className="muted ps-hint ps-line">
              作者按用户名查询对应的同步码，用户名和同步码都匹配才能同步。
            </span>
          </div>
        </div>
        <div className="kv">
          <div className="kv-key">同步码</div>
          <div className="kv-value">
            <div className="ps-input-row">
              <input
                className="input"
                type={showCode ? 'text' : 'password'}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="付费开通后向作者获取同步码"
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                disabled={busy}
                aria-label="同步码"
              />
              <button
                type="button"
                className="btn btn-sm ps-eye"
                disabled={busy}
                onClick={() => setShowCode((v) => !v)}
                aria-label={showCode ? '隐藏同步码' : '显示同步码'}
                title={showCode ? '隐藏同步码' : '显示同步码'}
              >
                <Icon name={showCode ? 'eye-off' : 'eye'} size={14} />
              </button>
            </div>
          </div>
        </div>
        <div className="kv">
          <div className="kv-key">自动同步</div>
          <div className="kv-value sync-auto-row">
            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              aria-label="追剧、进度与视频源自动同步"
              className={`switch${enabled ? ' on' : ''}`}
              disabled={busy}
              onClick={() => void save({ url: url.trim(), user: user.trim(), code: code.trim(), on: !enabled })}
            >
              <span />
            </button>
            <span className="muted ps-hint">同步服务地址、用户名和同步码三项填完整后，开机、回到软件、播放进度、追剧列表或订阅源有改动时自动同步，平时每 5 分钟看一次；也可以随时点「立即同步」。</span>
          </div>
        </div>
        <div className="kv">
          <div className="kv-key">同步进度</div>
          <div className="kv-value">
            <div className="sync-manual-row">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busy}
                onClick={() => void runSync()}
              >
                {busy ? <span className="spin" /> : <Icon name="refresh" size={14} />} 立即同步
              </button>
            </div>
            <span className={`muted ps-status ps-line${errorText ? ' is-error' : ''}${stat?.error ? ' selectable' : ''}`}>
              {statusText}
            </span>
            <span className="muted ps-hint ps-line">
              同步播放历史（看到哪一集、播放到哪一秒，即「继续观看」）、追剧列表与已看集数、暂停状态、删除记录，以及新增或删除的订阅源（视频源）。内置源各端自带，隐私空间的隐藏订阅不上传；收藏、下载不受影响。
            </span>
          </div>
        </div>
        {note ? <div className={`ps-note${errorText ? ' is-error' : ''} selectable`}>{note}</div> : null}
      </div>
    </section>
  )
}

function SyncSection({ sectionClass }: { sectionClass: SettingsSectionClass }): JSX.Element {
  const [cfg, setCfg] = useState<SyncCfg | null>(null)
  const [busy, setBusy] = useState(false)

  const reload = useCallback(async () => {
    try {
      setCfg(await window.api.sync.config())
    } catch {
      /* ignore */
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const pick = async (): Promise<void> => {
    setBusy(true)
    try {
      const r = await window.api.sync.pickFolder()
      if (!r.ok) {
        if (r.error && r.error !== '已取消') toast(r.error)
        return
      }
      if (r.cfg) setCfg(r.cfg)
      toast('同步文件夹已设置')
    } catch (e) {
      toast((e as Error)?.message || '选择文件夹失败')
    } finally {
      setBusy(false)
    }
  }

  const syncNow = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const r = await window.api.sync.now()
      toast(r.message)
      await reload()
      if (r.ok) {
        await Promise.allSettled([loadSubs(), loadLibrary(), refreshFollows({ reload: true, check: false, silent: true })])
      }
    } catch (e) {
      toast((e as Error)?.message || '同步失败')
    } finally {
      setBusy(false)
    }
  }

  const patch = async (p: { auto?: boolean; interval?: number }): Promise<void> => {
    try {
      const next = await window.api.sync.set(p)
      setCfg(next)
      toast('同步设置已保存')
    } catch (e) {
      toast((e as Error)?.message || '保存失败')
    }
  }

  const lastText = cfg?.lastAt ? new Date(cfg.lastAt).toLocaleString('zh-CN', { hour12: false }) : ''

  return (
    <section className={sectionClass('sync')}>
      <div className="section-head">
        <h3 className="section-title">云同步（局域网 / 文件夹同步）</h3>
        <span className="section-more muted">两台设备选同一个文件夹（网盘同步目录 / 共享盘），合并收藏、历史和订阅</span>
      </div>
      <div className="panel">
        <div className="kv">
          <div className="kv-key">同步文件夹</div>
          <div className="kv-value sync-folder-row">
            <span className={`sync-folder${cfg?.folderUri ? '' : ' is-empty'}`}>
              {cfg?.folderUri ? cfg.folderName || '已选择文件夹' : '还没有选择文件夹'}
            </span>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void pick()}>
              <Icon name="folder" size={14} /> {cfg?.folderUri ? '重新选择' : '选择文件夹'}
            </button>
          </div>
        </div>
        <div className="kv">
          <div className="kv-key">自动同步</div>
          <div className="kv-value sync-auto-row">
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(cfg?.auto)}
              className={`switch${cfg?.auto ? ' on' : ''}`}
              disabled={!cfg?.folderUri}
              onClick={() => void patch({ auto: !cfg?.auto })}
            >
              <span />
            </button>
            <div className="seg seg-inline">
              {[1, 5, 15, 30].map((n) => (
                <button
                  key={n}
                  type="button"
                  className={(cfg?.interval ?? 5) === n ? 'on' : ''}
                  disabled={!cfg?.folderUri}
                  onClick={() => void patch({ interval: n })}
                >
                  {n} 分钟
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="kv">
          <div className="kv-key">手动同步</div>
          <div className="kv-value sync-manual-row">
            <button type="button" className="btn btn-primary btn-sm" disabled={!cfg?.folderUri || busy} onClick={() => void syncNow()}>
              {busy ? <span className="spin" /> : <Icon name="refresh" size={14} />} 立即同步
            </button>
            <span className="muted">
              {lastText ? `上次同步：${lastText}` : '本次安装还没同步过'}
              {cfg?.lastResult ? ` · ${cfg.lastResult}` : ''}
            </span>
          </div>
        </div>
        <div className="muted sync-tip">
          同步内容：收藏 / 历史（library.json）、订阅（subs.json）、弹幕匹配（danmaku-pick.json）。同一文件夹里两台的改动会按更新时间合并，不会互相覆盖。
        </div>
      </div>
    </section>
  )
}

/* ------------------------------------------------------------------ 备份恢复 */

function BackupSection({ sectionClass }: { sectionClass: SettingsSectionClass }): JSX.Element {
  const navigate = useNavigate()
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')

  const doExport = async (): Promise<void> => {
    setBusy('export')
    setMsg('')
    try {
      const r = await window.api.backup.export()
      setMsg(r.ok ? `已导出备份：${r.name || ''}` : r.error || '导出失败')
      if (r.ok) toast('备份已导出')
    } finally {
      setBusy('')
    }
  }

  const doImport = async (): Promise<void> => {
    if (!window.confirm('恢复备份会覆盖本机的设置、订阅、收藏和历史，确定继续？')) return
    setBusy('import')
    setMsg('')
    try {
      const r = await window.api.backup.import()
      setMsg(r.message)
      if (r.ok) {
        toast('恢复完成，正在刷新…')
        window.setTimeout(() => window.location.reload(), 900)
      }
    } finally {
      setBusy('')
    }
  }

  return (
    <section className={sectionClass('backup')}>
      <div className="section-head">
        <h3 className="section-title">备份与恢复</h3>
        <span className="section-more muted">换机迁移用：导出成一个 JSON 文件</span>
      </div>
      <div className="panel">
        <div className="backup-actions">
          <button type="button" className="btn" disabled={Boolean(busy)} onClick={() => void doExport()}>
            {busy === 'export' ? <span className="spin" /> : <Icon name="download" size={15} />} 导出备份
          </button>
          <button type="button" className="btn" disabled={Boolean(busy)} onClick={() => void doImport()}>
            {busy === 'import' ? <span className="spin" /> : <Icon name="undo" size={15} />} 从备份恢复
          </button>
          <button type="button" className="btn" onClick={() => navigate('/privacy')}>
            <Icon name="lock" size={15} /> 隐私空间
          </button>
        </div>
        <div className="muted sync-tip">
          备份包含：设置（外观/布局/播放偏好）、订阅、收藏、历史、追剧、本地视频列表、下载记录、隐私空间数据、弹幕匹配。离线视频文件本身不在备份里。
        </div>
        {msg ? <div className="backup-msg">{msg}</div> : null}
      </div>
    </section>
  )
}

/* ------------------------------------------------------------------ 诊断 */

function DiagnosticsSection({ sectionClass }: { sectionClass: SettingsSectionClass }): JSX.Element {
  const [health, setHealth] = useState<Awaited<ReturnType<typeof window.api.diagnostics.siteHealth>> | null>(null)
  const [healthBusy, setHealthBusy] = useState(false)
  const [cache, setCache] = useState<{ keys: number; bytes: number; images: number } | null>(null)
  const [crashes, setCrashes] = useState<{ at: number; msg: string; stack?: string }[]>([])
  const [releases, setReleases] = useState<Awaited<ReturnType<typeof window.api.diagnostics.releases>> | null>(null)
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')

  const reloadCache = useCallback(async () => {
    try {
      setCache(await window.api.diagnostics.cacheInfo())
    } catch {
      /* ignore */
    }
  }, [])

  const reloadCrash = useCallback(async () => {
    try {
      setCrashes(await window.api.diagnostics.crashList())
    } catch {
      /* ignore */
    }
  }, [])

  useEffect(() => {
    void reloadCache()
    void reloadCrash()
  }, [reloadCache, reloadCrash])

  const runHealth = async (): Promise<void> => {
    setHealthBusy(true)
    setMsg('')
    try {
      setHealth(await window.api.diagnostics.siteHealth())
    } catch (e) {
      setMsg((e as Error)?.message || '体检失败')
    } finally {
      setHealthBusy(false)
    }
  }

  const clearCaches = async (): Promise<void> => {
    if (!window.confirm('清理首页榜单、分类、换一批、封面图片和失效 CDN 缓存？不会删除订阅、收藏和历史。')) return
    setBusy('cache')
    try {
      const r = await window.api.diagnostics.clearCaches()
      setMsg(r.message)
      await reloadCache()
      toast(r.message)
    } catch (e) {
      setMsg((e as Error)?.message || '清理失败')
    } finally {
      setBusy('')
    }
  }

  const loadReleases = async (): Promise<void> => {
    setBusy('rel')
    try {
      setReleases(await window.api.diagnostics.releases())
    } catch (e) {
      setMsg((e as Error)?.message || '读取版本列表失败')
    } finally {
      setBusy('')
    }
  }

  const okCount = health ? health.filter((h) => h.ok).length : 0

  return (
    <section className={sectionClass('diagnostics')}>
      <div className="section-head">
        <h3 className="section-title">维护与诊断</h3>
        <span className="section-more muted">站点健康、缓存清理、崩溃日志、全部版本</span>
      </div>
      <div className="panel">
        <div className="diag-row">
          <div className="diag-row-head">
            <span>站点健康体检</span>
            <button type="button" className="btn btn-sm" disabled={healthBusy} onClick={() => void runHealth()}>
              {healthBusy ? <span className="spin" /> : <Icon name="toolbox" size={14} />} 开始体检
            </button>
          </div>
          {health ? (
            <>
              <div className="diag-summary">
                共 {health.length} 个站点，可用 {okCount} 个，不可用 {health.length - okCount} 个
              </div>
              <div className="diag-health-list">
                {health.map((h) => (
                  <div key={h.id} className={`diag-health${h.ok ? ' ok' : ' bad'}`}>
                    <span className="diag-dot" />
                    <span className="diag-h-name">{h.name}</span>
                    <span className="diag-h-site">{h.siteName}</span>
                    <span className="diag-h-ms">{h.ok ? `${h.ms} ms` : h.error || '不可用'}</span>
                    {typeof h.hitRate === 'number' ? (
                      <span className="muted diag-h-hit">播放命中 {Math.round(h.hitRate * 100)}%</span>
                    ) : null}
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="muted diag-tip">测一遍所有启用订阅站点的接口可用性、延迟和采样播放结果，结果会写入本机片源健康档案，用于排序和自动隐藏</div>
          )}
        </div>

        <div className="diag-row">
          <div className="diag-row-head">
            <span>缓存</span>
            <button type="button" className="btn btn-sm" disabled={busy === 'cache'} onClick={() => void clearCaches()}>
              {busy === 'cache' ? <span className="spin" /> : <Icon name="trash" size={14} />} 清理缓存
            </button>
          </div>
          <div className="muted diag-tip">
            {cache
              ? `本地缓存 ${cache.keys} 项 · 约 ${fmtBytes(cache.bytes)} · 封面图 ${cache.images} 张`
              : '正在统计缓存…'}
          </div>
        </div>

        <div className="diag-row">
          <div className="diag-row-head">
            <span>崩溃日志（{crashes.length}）</span>
            <div className="diag-actions">
              {crashes.length ? (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={async () => {
                    const r = await window.api.diagnostics.crashExport()
                    if (r.ok) toast(`日志已导出：${r.name || ''}`)
                    else toast(r.error || '导出失败')
                  }}
                >
                  导出
                </button>
              ) : null}
              <button
                type="button"
                className="btn btn-sm"
                disabled={!crashes.length}
                onClick={async () => {
                  if (!window.confirm('清空全部崩溃日志？')) return
                  await window.api.diagnostics.crashClear()
                  await reloadCrash()
                  toast('已清空崩溃日志')
                }}
              >
                清空
              </button>
            </div>
          </div>
          {crashes.length ? (
            <div className="diag-crash-list">
              {crashes
                .slice()
                .reverse()
                .slice(0, 5)
                .map((c, i) => (
                  <div key={`${c.at}-${i}`} className="diag-crash">
                    <div className="diag-crash-time">{new Date(c.at).toLocaleString('zh-CN', { hour12: false })}</div>
                    <div className="diag-crash-msg">{c.msg}</div>
                    {c.stack ? (
                      <details>
                        <summary>堆栈</summary>
                        <pre>{c.stack}</pre>
                      </details>
                    ) : null}
                  </div>
                ))}
            </div>
          ) : (
            <div className="muted diag-tip">最近没有记录到崩溃</div>
          )}
        </div>

        <div className="diag-row">
          <div className="diag-row-head">
            <span>全部版本</span>
            <button type="button" className="btn btn-sm" disabled={busy === 'rel'} onClick={() => void loadReleases()}>
              {busy === 'rel' ? <span className="spin" /> : <Icon name="list" size={14} />} {releases ? '刷新列表' : '查看历史版本'}
            </button>
          </div>
          {releases ? (
            releases.length === 0 ? (
              <div className="muted diag-tip">没有读到发布记录</div>
            ) : (
              <div className="diag-release-list">
                {releases.map((r) => (
                  <div key={r.tag} className="diag-release">
                    <div className="diag-rel-main">
                      <span className="diag-rel-tag">{r.tag}</span>
                      <span className="diag-rel-date">
                        {r.publishedAt ? new Date(r.publishedAt).toLocaleDateString('zh-CN') : ''}
                        {r.size ? ` · ${fmtBytes(r.size)}` : ''}
                        {typeof r.downloads === 'number' ? ` · 下载 ${r.downloads} 次` : ''}
                      </span>
                    </div>
                    {r.notes ? <div className="diag-rel-notes">{r.notes.slice(0, 240)}</div> : null}
                    <div className="diag-rel-actions">
                      {r.apkUrl ? (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            void window.api.openExternal(r.apkUrl!)
                          }}
                        >
                          <Icon name="download" size={13} /> 下载 {r.apkName || 'APK'}
                        </button>
                      ) : null}
                      {r.url ? (
                        <button type="button" className="btn btn-sm btn-ghost" onClick={() => void window.api.openExternal(r.url!)}>
                          发布页 <Icon name="external" size={13} />
                        </button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : (
            <div className="muted diag-tip">列出 GitHub Release 里所有版本，方便回退旧版</div>
          )}
        </div>
        {msg ? <div className="backup-msg">{msg}</div> : null}
      </div>
    </section>
  )
}

/* ------------------------------------------------------------------ 局域网互传 */

function LanSection({ sectionClass }: { sectionClass: SettingsSectionClass }): JSX.Element {
  const [st, setSt] = useState<{ ok: boolean; ip?: string; port?: number; code?: string; url?: string; count?: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [doneCount, setDoneCount] = useState<number | null>(null)
  const [msg, setMsg] = useState('')

  const reload = useCallback(async () => {
    try {
      const list = await window.api.downloads.list()
      setDoneCount(list.filter((t) => t.status === 'done' && t.fileUri).length)
    } catch {
      setDoneCount(null)
    }
    try {
      setSt(await window.api.lan.status())
    } catch {
      /* ignore */
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const start = async (): Promise<void> => {
    setBusy(true)
    setMsg('')
    try {
      const list = await window.api.downloads.list()
      const items = list
        .filter((t) => t.status === 'done' && t.fileUri)
        .map((t) => {
          let p = String(t.fileUri || '')
          if (p.startsWith('file://')) {
            try {
              p = decodeURIComponent(p.replace(/^file:\/\//, ''))
            } catch {
              p = p.replace(/^file:\/\//, '')
            }
          }
          return { name: `${t.name} ${t.epName}`, path: p }
        })
      if (!items.length) {
        setMsg('没有已完成的离线下载可以分享')
        return
      }
      const r = await window.api.lan.start(items)
      if (!r.ok) {
        setMsg(r.error || '启动失败')
        return
      }
      setSt(r)
      toast('局域网分享已开启')
    } finally {
      setBusy(false)
    }
  }

  const stop = async (): Promise<void> => {
    await window.api.lan.stop()
    setSt({ ok: false })
    toast('已停止分享')
  }

  const running = Boolean(st?.ok && st.url)

  return (
    <section className={sectionClass('lan')}>
      <div className="section-head">
        <h3 className="section-title">局域网互传</h3>
        <span className="section-more muted">把已下载好的影片分享给同一 Wi-Fi 下的电脑/平板，用浏览器就能下载</span>
      </div>
      <div className="panel">
        <div className="kv">
          <div className="kv-key">可分享的离线视频</div>
          <div className="kv-value">
            <span>{doneCount === null ? '读取中…' : `${doneCount} 个已下载视频`}</span>
            {running ? (
              <button type="button" className="btn btn-sm" onClick={() => void stop()}>
                停止分享
              </button>
            ) : (
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void start()}>
                {busy ? <span className="spin" /> : <Icon name="broadcast" size={14} />} 开启分享
              </button>
            )}
          </div>
        </div>
        {running && st ? (
          <div className="lan-info">
            <div className="lan-line">
              <span>访问地址</span>
              <code className="selectable">{st.url}</code>
              <button
                type="button"
                className="btn btn-sm"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(st.url || '')
                    toast('地址已复制')
                  } catch {
                    toast('复制失败，请手动记录地址')
                  }
                }}
              >
                复制
              </button>
            </div>
            <div className="lan-line">
              <span>接收码</span>
              <code className="lan-code selectable">{st.code}</code>
              <span className="muted">共 {st.count} 个文件；在电脑浏览器打开地址并输入接收码即可下载</span>
            </div>
          </div>
        ) : (
          <div className="muted sync-tip">开启后手机保持亮屏/应用在前台，电脑浏览器访问显示的地址即可；停止分享或退出应用后关闭。</div>
        )}
        {msg ? <div className="backup-msg">{msg}</div> : null}
      </div>
    </section>
  )
}

/* ------------------------------------------------------------------ 汇总 */

export function SettingsExtras({ sectionClass }: { sectionClass: SettingsSectionClass }): JSX.Element {
  return (
    <>
      <HomeSection sectionClass={sectionClass} />
      <PlaySection sectionClass={sectionClass} />
      <DanmakuSourcesSection sectionClass={sectionClass} />
      <TmdbSection sectionClass={sectionClass} />
      <SyncSection sectionClass={sectionClass} />
      <BackupSection sectionClass={sectionClass} />
      <DiagnosticsSection sectionClass={sectionClass} />
      <LanSection sectionClass={sectionClass} />
    </>
  )
}