import { useEffect, useMemo, useState } from 'react'
import { Icon, type IconName } from '@/components/Icon'
import { LookPanel } from '@/components/LookPanel'
import { SettingsExtras, type SettingsExtraSectionId } from '@/components/SettingsExtras'
import {
  addSub,
  loadSubs,
  removeSub,
  syncAll,
  syncSub,
  toggleSub,
  updateSettings,
  useStore
} from '@/store'
import { copyToClipboard } from '@native/shell'
import { setLayoutPreference, useLayout, type LayoutPreference } from '@/lib/layout'
import qrcode from 'qrcode-generator'

/* ------------------------------------------------------------- 设置分类与搜索 */

type SettingsGroupId = 'source' | 'play' | 'sync' | 'extend' | 'data'
type SettingsSectionId =
  | 'layout'
  | 'look'
  | 'lite'
  | 'add-sub'
  | 'subs'
  | 'play'
  | 'follow'
  | 'rating'
  | 'danmaku-service'
  | 'others'
  | 'about'
  | SettingsExtraSectionId

interface SettingsGroup {
  id: SettingsGroupId
  label: string
  sub: string
  icon: IconName
}

interface SettingsSectionMeta {
  id: SettingsSectionId
  group: SettingsGroupId
  title: string
  desc: string
  keywords: string[]
}

const SETTINGS_GROUP_KEY = 'moviesmx.unified.settingsGroup'

const SETTINGS_GROUPS: SettingsGroup[] = [
  { id: 'play', label: '播放与界面', sub: '布局 · 首页 · 播放', icon: 'play' },
  { id: 'source', label: '片源与数据', sub: '订阅 · 弹幕 · 评分 · 横图', icon: 'layers' },
  { id: 'sync', label: '同步与追剧', sub: '追剧提醒 · 云同步', icon: 'repeat' },
  { id: 'extend', label: '扩展功能', sub: '局域网互传', icon: 'sparkle' },
  { id: 'data', label: '数据与关于', sub: '备份 · 诊断 · 版本', icon: 'settings' }
]

const SETTINGS_SECTIONS: SettingsSectionMeta[] = [
  {
    id: 'layout',
    group: 'play',
    title: '界面布局',
    desc: '自动按屏幕短边判断，切换后立即生效',
    keywords: ['界面', '布局', '手机', '平板', '模式', '自动', '视口', '短边', '屏幕', '精简', '超级精简', '性能', '省电', '特效', '卡片', 'lite', '极简']
  },
  {
    id: 'look',
    group: 'play',
    title: '个性化',
    desc: '背景色、主题色、底图、亮度与对比度',
    keywords: ['个性化', '外观', '主题', '背景', '底图', '亮度', '对比度', '文字', '壁纸', '纯黑']
  },
  {
    id: 'add-sub',
    group: 'source',
    title: '添加订阅',
    desc: '支持 TVBox 整包 JSON、苹果 CMS 单接口地址或本地 .json 文件。',
    keywords: ['tvbox', '订阅', '片源', '添加', '地址', '本地', '路径', 'json', '接口', '苹果cms', 'cms']
  },
  {
    id: 'subs',
    group: 'source',
    title: '我的订阅',
    desc: '管理已添加的订阅源，可同步、启用停用或删除',
    keywords: ['订阅', '同步', '列表', '站点', '直播', '启用', '停用', '删除', '刷新']
  },
  {
    id: 'play',
    group: 'play',
    title: '播放',
    desc: '自动下一集与快捷键',
    keywords: ['播放', '自动下一集', '快捷键', '音量', '全屏', '快进', '快退']
  },
  {
    id: 'follow',
    group: 'sync',
    title: '追剧提醒',
    desc: '后台定时检查正在追的剧，集数变多时发通知',
    keywords: ['追剧', '提醒', '新剧集', '通知', '权限', '后台', '检查', '间隔', '省电']
  },
  {
    id: 'rating',
    group: 'source',
    title: '评分',
    desc: '豆瓣登录抓评分，可扫码或手动粘贴 Cookie',
    keywords: ['评分', '豆瓣', '登录', 'cookie', '扫码', '手动', '403']
  },
  {
    id: 'danmaku-service',
    group: 'source',
    title: '弹幕服务',
    desc: '默认融合内置弹幕聚合与弹弹 play，可切换仅使用弹弹 play',
    keywords: [
      '弹幕',
      '服务',
      '地址',
      '内置',
      'pc',
      '局域网',
      '测试',
      '弹弹play',
      'dandanplay',
      '仅使用',
      '融合',
      'danmaku'
    ]
  },
  {
    id: 'others',
    group: 'data',
    title: '其他端',
    desc: 'PC 电脑端、安卓融合端下载与扫码',
    keywords: ['版本', '下载', '更新', '其他端', 'pc', '平板', '融合', 'github', '二维码', '扫码', '安装包']
  },
  {
    id: 'about',
    group: 'data',
    title: '关于',
    desc: '版本、项目主页、数据目录与说明',
    keywords: ['关于', '版本', '项目', '主页', 'github', '数据目录', '说明']
  },
  {
    id: 'home',
    group: 'play',
    title: '首页布局',
    desc: '今日精选、每行卡片数与模块开关',
    keywords: ['首页', '布局', '今日精选', 'hero', '每行', '卡片', '列数', '模块', '开关', '漫威', 'dc', '精选', '换一批']
  },
  {
    id: 'play-extra',
    group: 'play',
    title: '播放预检与缓冲',
    desc: '起播预检、HLS 缓冲时长',
    keywords: ['播放', '预检', '缓冲', '换源', '线路', 'hls', '加载', '卡顿']
  },
  {
    id: 'danmaku-sources',
    group: 'source',
    title: '弹幕多源',
    desc: '配置多个弹幕源地址，按顺序自动切换',
    keywords: ['弹幕', '多源', '地址', '弹幕源', '切换', '备用']
  },
  {
    id: 'tmdb',
    group: 'source',
    title: 'TMDB 横图与资料',
    desc: 'TMDB Key 可选，用来补全横版剧照与资料',
    keywords: ['tmdb', '横图', '剧照', '资料', 'key', 'api', '海报', '豆瓣', '背景图']
  },
  {
    id: 'sync',
    group: 'sync',
    title: '云同步',
    desc: '局域网或文件夹同步，多台设备共用数据',
    keywords: ['云同步', '局域网', '文件夹', '同步', '数据', '备份', '便携', '设备']
  },
  {
    id: 'backup',
    group: 'data',
    title: '备份与恢复',
    desc: '导出或导入备份文件',
    keywords: ['备份', '恢复', '导出', '导入', '还原', '迁移', '文件']
  },
  {
    id: 'diagnostics',
    group: 'data',
    title: '维护与诊断',
    desc: '缓存占用与清理、崩溃日志与诊断',
    keywords: ['维护', '诊断', '缓存', '清理', '清空', '空间', '崩溃', '日志', '上报']
  },
  {
    id: 'lan',
    group: 'extend',
    title: '局域网互传',
    desc: '同一 Wi-Fi 下与电脑互传文件，接收码访问',
    keywords: ['局域网', '互传', 'wifi', '传文件', '接收码', '浏览器', '分享', '电脑', 'p2p']
  }
]

/* ------------------------------------------------------------- 其他端 */

interface OtherInfo {
  tag?: string
  size?: number
  url?: string
  page?: string
  error?: string
}

/** 国内直连 api.github.com 经常超时，跟更新下载用同一套镜像，前一条不通换下一条 */
const API_MIRRORS: ((u: string) => string)[] = [
  (u) => u,
  (u) => `https://gh-proxy.com/${u}`,
  (u) => `https://ghfast.top/${u}`,
  (u) => `https://ghproxy.net/${u}`,
  (u) => `https://github.moeyy.xyz/${u}`
]

function fmtMb(n?: number): string {
  if (!n) return ''
  const mb = n / 1048576
  return `${mb >= 100 ? mb.toFixed(0) : mb.toFixed(1)} MB`
}

/** 查某个仓库最新 Release 里指定后缀的安装包，版本号和大小都不写死在界面上 */
async function fetchLatestClient(repo: string, ext: string): Promise<OtherInfo> {
  const api = `https://api.github.com/repos/${repo}/releases/latest`
  let last = '查询失败'
  for (const wrap of API_MIRRORS) {
    const ctl = new AbortController()
    const timer = window.setTimeout(() => ctl.abort(), 12000)
    try {
      const res = await fetch(wrap(api), {
        signal: ctl.signal,
        headers: { Accept: 'application/vnd.github+json' }
      })
      if (res.status === 404) return { page: `https://github.com/${repo}/releases`, error: '还没发版' }
      if (!res.ok) {
        last = res.status === 403 || res.status === 429 ? 'GitHub 限流了' : `GitHub 返回 ${res.status}`
        continue
      }
      const rel = (await res.json()) as {
        tag_name?: string
        assets?: { name: string; size: number; browser_download_url: string }[]
      }
      const assets = rel.assets ?? []
      const pick = assets.find((a) => a.name.toLowerCase().endsWith(`.${ext}`)) ?? assets[0]
      if (!pick) return { page: `https://github.com/${repo}/releases`, error: '这个版本没挂安装包' }
      return {
        tag: rel.tag_name,
        size: pick.size,
        url: pick.browser_download_url,
        page: `https://github.com/${repo}/releases/tag/${rel.tag_name ?? ''}`
      }
    } catch {
      last = '连不上 GitHub'
    } finally {
      window.clearTimeout(timer)
    }
  }
  return { page: `https://github.com/${repo}/releases`, error: last }
}

/** 扫码弹层：链接直接生成二维码，另一台设备对着屏幕扫就能下 */
function QrSheet({
  url,
  label,
  onClose
}: {
  url: string
  label: string
  onClose: () => void
}): JSX.Element {
  const [img, setImg] = useState('')
  const [copied, setCopied] = useState('')

  useEffect(() => {
    try {
      const q = qrcode(0, 'M')
      q.addData(url)
      q.make()
      setImg(q.createDataURL(7, 4))
    } catch {
      setImg('')
    }
  }, [url])

  async function copy(): Promise<void> {
    const ok = await copyToClipboard(url)
    setCopied(ok ? '已复制' : '复制失败')
    window.setTimeout(() => setCopied(''), 1600)
  }

  return (
    <div className="qr-mask" onClick={onClose}>
      <div className="qr-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="qr-title">{label} · 扫码下载</div>
        {img ? (
          <img className="qr-img" src={img} alt="下载二维码" />
        ) : (
          <div className="qr-fail muted">二维码生成失败，用「复制直链」吧</div>
        )}
        <div className="qr-hint">用手机相机或浏览器扫这个码，直接打开下载地址</div>
        <div className="qr-url mono selectable">{url}</div>
        <div className="qr-actions">
          <button type="button" className="btn btn-sm" onClick={() => void copy()}>
            {copied || '复制链接'}
          </button>
          <button type="button" className="btn btn-sm btn-primary" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  )
}

/** 一行客户端安装包：查到了给「下载 + 复制直链」，查不到就说明为什么并给发布页 */
function OtherRow({
  label,
  note,
  repo,
  ext
}: {
  label: string
  note: string
  repo: string
  ext: string
}): JSX.Element {
  const [info, setInfo] = useState<OtherInfo | null>(null)
  const [copied, setCopied] = useState('')
  const [qrOpen, setQrOpen] = useState(false)

  useEffect(() => {
    let alive = true
    void fetchLatestClient(repo, ext).then((r) => {
      if (alive) setInfo(r)
    })
    return () => {
      alive = false
    }
  }, [repo, ext])

  async function copy(): Promise<void> {
    if (!info?.url) return
    const ok = await copyToClipboard(info.url)
    setCopied(ok ? '已复制' : '复制失败')
    window.setTimeout(() => setCopied(''), 1600)
  }

  return (
    <div className="kv dl-row">
      <div className="kv-key dl-key">
        <span className="dl-name">{label}</span>
        <span className="dl-note">{note}</span>
      </div>
      <div className="kv-value dl-value">
        <div className="dl-meta">
          {info == null ? (
            <span className="muted">查询中…</span>
          ) : info.tag ? (
            <>
              <span className="mono">{info.tag}</span>
              <span className="muted">{fmtMb(info.size)}</span>
            </>
          ) : (
            <span className="muted">{info.error ?? '没有可下载的包'}</span>
          )}
        </div>
        <div className="dl-actions">
          {info?.url ? (
            <>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => void window.api.openExternal(info.url as string)}
              >
                <Icon name="download" size={13} /> 下载
              </button>
              <button type="button" className="btn btn-sm" title={info.url} onClick={() => void copy()}>
                {copied || '复制直链'}
              </button>
              <button type="button" className="btn btn-sm dl-qr-btn" onClick={() => setQrOpen(true)}>
                扫码下载
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                void window.api.openExternal(info?.page ?? `https://github.com/${repo}/releases`)
              }
            >
              打开发布页
            </button>
          )}
        </div>
      </div>
      {qrOpen && info?.url ? (
        <QrSheet url={info.url} label={label} onClose={() => setQrOpen(false)} />
      ) : null}
    </div>
  )
}

export function Settings(): JSX.Element {
  const subs = useStore((s) => s.subs)
  const info = useStore((s) => s.info)
  const settings = useStore((s) => s.settings)
  const syncing = useStore((s) => s.syncing)
  const [url, setUrl] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState('')
  const [cookieDraft, setCookieDraft] = useState(settings.doubanCookie ?? '')
  const [loginBusy, setLoginBusy] = useState(false)
  const [loginNote, setLoginNote] = useState('')
  const hasCookie = Boolean((settings.doubanCookie ?? '').trim())
  /** 弹幕服务地址（平板连 PC 的 9322），改完点保存才生效 */
  const [dmBase, setDmBase] = useState(() => window.api.danmakuBase())
  const [dmProbe, setDmProbe] = useState('')
  const [notifyPerm, setNotifyPerm] = useState(true)
  const [followJob, setFollowJob] = useState(false)
  const [permBusy, setPermBusy] = useState(false)
  const layout = useLayout()
  const [settingsGroup, setSettingsGroup] = useState<SettingsGroupId>(() => {
    try {
      const saved = localStorage.getItem(SETTINGS_GROUP_KEY)
      if (SETTINGS_GROUPS.some((g) => g.id === saved)) return saved as SettingsGroupId
    } catch {
      /* ignore */
    }
    return 'play'
  })
  const [settingsQuery, setSettingsQuery] = useState('')
  const normalizedQuery = settingsQuery.trim().toLowerCase()
  const matchedSections = useMemo(() => {
    if (!normalizedQuery) return SETTINGS_SECTIONS
    return SETTINGS_SECTIONS.filter((s) =>
      [s.title, s.desc, ...s.keywords].join(' ').toLowerCase().includes(normalizedQuery)
    )
  }, [normalizedQuery])
  const matchedIds = useMemo(() => new Set(matchedSections.map((s) => s.id)), [matchedSections])
  const chooseGroup = (id: SettingsGroupId): void => {
    setSettingsGroup(id)
    try {
      localStorage.setItem(SETTINGS_GROUP_KEY, id)
    } catch {
      /* ignore */
    }
    window.requestAnimationFrame(() => {
      document.querySelector('.app-content')?.scrollTo({ top: 0, behavior: 'smooth' })
    })
  }
  const secClass = (id: SettingsSectionId): string => {
    const visible = normalizedQuery
      ? matchedIds.has(id)
      : matchedSections.some((s) => s.id === id && s.group === settingsGroup)
    return `section settings-section${visible ? ' is-visible' : ''}`
  }
  const groupCount = (id: SettingsGroupId): number =>
    normalizedQuery
      ? matchedSections.filter((s) => s.group === id).length
      : SETTINGS_SECTIONS.filter((s) => s.group === id).length
  const activeGroup = SETTINGS_GROUPS.find((g) => g.id === settingsGroup) ?? SETTINGS_GROUPS[0]

  useEffect(() => {
    let alive = true
    const refresh = (): void => {
      void window.api.follow
        .status()
        .then((s) => {
          if (!alive) return
          setNotifyPerm(s.permitted)
          setFollowJob(s.scheduled)
        })
        .catch(() => {})
    }
    refresh()
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      alive = false
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [settings.followNotify, settings.followInterval])

  async function toggleFollowNotify(on: boolean): Promise<void> {
    if (on) {
      setPermBusy(true)
      try {
        const r = await window.api.follow.requestPermission()
        setNotifyPerm(r.permitted)
      } catch {
        /* ignore */
      } finally {
        setPermBusy(false)
      }
    }
    updateSettings({ followNotify: on })
  }

  const siteCount = subs.reduce((n, s) => n + s.sites.length, 0)
  const liveCount = subs.reduce((n, s) => n + s.live.length, 0)

  function saveDmBase(): void {
    window.api.danmakuSetBase(dmBase)
    setDmBase(window.api.danmakuBase())
    setDmProbe('已保存')
    window.setTimeout(() => setDmProbe(''), 2500)
  }

  async function probeDmBase(): Promise<void> {
    // 留空表示自动：测的就是当前实际在用的那个地址
    const base = dmBase.trim().replace(/\/+$/, '') || window.api.danmakuBase()
    if (!base) {
      setDmProbe('先填地址')
      return
    }
    setDmProbe('连接中…')
    const ctl = new AbortController()
    const timer = window.setTimeout(() => ctl.abort(), 8000)
    try {
      const res = await fetch(`${base}/api/v2/search/anime?keyword=test`, { signal: ctl.signal })
      setDmProbe(res.ok ? '连接正常' : `有响应但报错：HTTP ${res.status}`)
    } catch {
      setDmProbe('连不上：内置服务可能还在启动，稍等再试；填了 PC 地址的话检查是否同 Wi-Fi')
    } finally {
      window.clearTimeout(timer)
    }
  }

  /** 一键登录：弹豆瓣登录窗口，登录成功后主进程会把 Cookie 存好 */
  async function loginDouban(): Promise<void> {
    setLoginBusy(true)
    setLoginNote('')
    try {
      const r = await window.api.doubanLogin()
      if (r.ok) {
        setLoginNote('登录成功，Cookie 已保存。评分会在后台慢慢补上，回首页等一会儿就能看到豆瓣分。')
        // 让设置里的 cookie 显示跟上，同时清掉冷却
        await updateSettings({ doubanCookie: r.cookie ?? '' })
        setCookieDraft(r.cookie ?? '')
      } else {
        setLoginNote(r.error || '没有登录成功，可以再试一次')
      }
    } catch (err) {
      setLoginNote(`出错了：${(err as Error).message}`)
    } finally {
      setLoginBusy(false)
    }
  }

  async function saveCookie(): Promise<void> {
    setBusy('cookie')
    try {
      await updateSettings({ doubanCookie: cookieDraft.trim() })
    } finally {
      setBusy('')
    }
  }

  async function submit(): Promise<void> {
    const value = url.trim()
    if (!value) return
    setBusy('add')
    try {
      await addSub(value, name.trim() || undefined)
      setUrl('')
      setName('')
    } catch (err) {
      window.alert(`添加失败：${(err as Error).message}`)
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="page settings-page">
      <div className="page-head settings-head">
        <div>
          <h1 className="page-title">设置</h1>
          <p className="page-sub">
            {siteCount} 个站点 · {liveCount} 个直播源 · {SETTINGS_SECTIONS.length} 项设置
          </p>
        </div>
        <div className="settings-search-wrap">
          <div className="settings-search-box">
            <span className="settings-search-icon">
              <Icon name="search" size={15} />
            </span>
            <input
              type="text"
              inputMode="search"
              value={settingsQuery}
              placeholder="搜索设置项，如：缓存 / 弹幕 / TMDB / 同步"
              aria-label="搜索设置项"
              onChange={(e) => setSettingsQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setSettingsQuery('')
              }}
            />
            {settingsQuery ? (
              <button
                type="button"
                className="settings-search-clear"
                aria-label="清空设置搜索"
                title="清空"
                onClick={() => setSettingsQuery('')}
              >
                <Icon name="close" size={14} />
              </button>
            ) : null}
          </div>
        </div>
      </div>

      <div className="settings-layout">
        <nav className="settings-nav" aria-label="设置分类">
          {SETTINGS_GROUPS.map((g) => {
            const active = !normalizedQuery && settingsGroup === g.id
            const count = groupCount(g.id)
            return (
              <button
                key={g.id}
                type="button"
                className={`settings-nav-item${active ? ' on' : ''}${normalizedQuery && count === 0 ? ' is-empty' : ''}`}
                aria-current={active ? 'page' : undefined}
                onClick={() => {
                  setSettingsQuery('')
                  chooseGroup(g.id)
                }}
              >
                <span className="settings-nav-icon">
                  <Icon name={g.icon} size={16} />
                </span>
                <span className="settings-nav-text">
                  <span className="settings-nav-label">
                    {g.label}
                    {count ? <span className="settings-nav-count">{count}</span> : null}
                  </span>
                  <span className="settings-nav-sub">{g.sub}</span>
                </span>
              </button>
            )
          })}
        </nav>

        <div className="settings-main">
          {!normalizedQuery ? (
            <div className="settings-group-summary">
              <span className="settings-group-name">{activeGroup.label}</span>
              <span className="settings-group-count">{groupCount(activeGroup.id)} 项设置</span>
            </div>
          ) : null}

          {normalizedQuery ? (
            <div className="settings-result-head">
              {matchedSections.length
                ? `找到 ${matchedSections.length} 项与「${settingsQuery.trim()}」相关的设置`
                : `没有找到与「${settingsQuery.trim()}」相关的设置`}
            </div>
          ) : null}

          {normalizedQuery && !matchedSections.length ? (
            <div className="settings-empty">
              <Icon name="search" size={24} />
              <p>没有找到相关设置，换个关键词试试；也可以点左侧分类逐项查看。</p>
            </div>
          ) : null}

          <section className={secClass('layout')}>
        <div className="section-head">
          <h3 className="section-title">界面布局</h3>
          <span className="section-more muted">自动判断屏幕，切换即时生效</span>
        </div>
        <div className="panel">
          <div className="kv kv-layout-row">
            <div className="kv-key">布局模式</div>
            <div className="kv-value layout-choice">
              <div className="seg seg-sm" role="radiogroup" aria-label="界面布局模式">
                {(
                  [
                    { value: 'auto', label: '自动' },
                    { value: 'phone', label: '手机模式' },
                    { value: 'tablet', label: '平板模式' }
                  ] as { value: LayoutPreference; label: string }[]
                ).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={layout.preference === opt.value}
                    className={layout.preference === opt.value ? 'on' : ''}
                    onClick={() => setLayoutPreference(opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="kv kv-layout-row">
            <div className="kv-key">当前判断</div>
            <div className="kv-value muted layout-hint">
              {layout.preference === 'auto'
                ? `视口 ${layout.width}×${layout.height}，自动进入${layout.detected === 'tablet' ? '平板布局' : '手机布局'}`
                : `已手动指定为${layout.effective === 'tablet' ? '平板布局' : '手机布局'}（当前视口 ${layout.width}×${layout.height}）`}
            </div>
          </div>
          <div className="kv">
            <div className="kv-key">精简模式</div>
            <div className="kv-value">
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(settings.liteMode)}
                aria-label="精简模式"
                title={settings.liteMode ? '精简模式：开' : '精简模式：关'}
                className={`switch${settings.liteMode || settings.ultraLite ? ' on' : ''}`}
                onClick={() => {
                  if (settings.ultraLite) updateSettings({ ultraLite: false, liteMode: false })
                  else updateSettings({ liteMode: !settings.liteMode })
                }}
              >
                <span />
              </button>
            </div>
          </div>
          <div className="kv">
            <div className="kv-key">超级精简模式</div>
            <div className="kv-value">
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(settings.ultraLite)}
                aria-label="超级精简模式"
                title={settings.ultraLite ? '超级精简模式：开' : '超级精简模式：关'}
                className={`switch${settings.ultraLite ? ' on' : ''}`}
                onClick={() => {
                  if (settings.ultraLite) updateSettings({ ultraLite: false })
                  else updateSettings({ ultraLite: true, liteMode: true })
                }}
              >
                <span />
              </button>
            </div>
          </div>
          <div className="kv">
            <div className="kv-key">说明</div>
            <div className="kv-value muted">
              精简模式关闭背景底图、毛玻璃、渐变、阴影和动效，首页只留 Hero 和 2 张近期卡片（近期新片 / 近期新剧），继续播放只展示 1 部并可点「全部」；超级精简模式只保留顶栏搜索、两行继续播放和 6 个随机推荐，不显示 Hero、分类栏和榜单卡片，适合只想接着看剧时使用。
            </div>
          </div>
        </div>
      </section>

      <section className={secClass('look')}>
        <div className="section-head">
          <h3 className="section-title">个性化</h3>
          <span className="section-more muted">背景色、主题色、底图、亮度与对比度</span>
        </div>
        <div className="panel">
          <LookPanel />
        </div>
      </section>

      <section className={secClass('add-sub')}>
        <div className="section-head">
          <h3 className="section-title">添加订阅</h3>
          <span className="section-more muted">TVBox / 苹果 CMS / 本地 JSON</span>
        </div>
        <div className="panel">
          <div className="form-row">
            <label className="field">
              <span className="field-label">名称（可选）</span>
              <input
                value={name}
                placeholder="留空用域名或文件名"
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="field grow">
              <span className="field-label">订阅地址 / 苹果 CMS 单接口 / 本地路径</span>
              <input
                value={url}
                placeholder="TVBox 整包 JSON、苹果 CMS 单接口地址或本地 .json 文件"
                onChange={(e) => setUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void submit()
                }}
              />
            </label>
            <button type="button" className="btn btn-primary" disabled={busy === 'add'} onClick={() => void submit()}>
              {busy === 'add' ? <span className="spin" /> : <Icon name="plus" size={14} />} 添加
            </button>
          </div>
        </div>
      </section>

      <section className={secClass('subs')}>
        <div className="section-head">
          <h3 className="section-title">我的订阅</h3>
          <div className="head-actions">
            <button
              type="button"
              className="btn btn-sm"
              disabled={syncing || !subs.length}
              title="把所有启用的订阅重新拉一遍"
              onClick={() => void syncAll()}
            >
              {syncing ? <span className="spin" /> : <Icon name="refresh" size={13} />} 全部同步
            </button>
            <button type="button" className="btn btn-sm" onClick={() => void loadSubs()}>
              <Icon name="layers" size={13} /> 刷新列表
            </button>
          </div>
        </div>

        {subs.length ? (
          <div className="sub-list">
            {subs.map((sub) => (
              <div className={`sub-item${sub.enabled ? '' : ' off'}`} key={sub.id}>
                <button
                  type="button"
                  role="switch"
                  aria-checked={sub.enabled}
                  aria-label={`${sub.name} 订阅开关`}
                  className={`switch${sub.enabled ? ' on' : ''}`}
                  title={sub.enabled ? '停用这个订阅' : '启用这个订阅'}
                  onClick={() => void toggleSub(sub.id, !sub.enabled)}
                >
                  <span />
                </button>
                <div className="sub-main">
                  <div className="sub-name">
                    {sub.name}
                    <span className="tag">{sub.sites.length} 站点</span>
                    {sub.live.length ? <span className="tag">{sub.live.length} 直播</span> : null}
                    {sub.error ? <span className="tag tag-error">有错误</span> : null}
                  </div>
                  <div className="sub-url" title={sub.url || '（从旧版导入）'}>
                    {sub.url || '从旧版数据导入'}
                  </div>
                </div>
                <div className="sub-actions">
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!sub.url || syncing || busy === sub.id}
                    onClick={() => {
                      setBusy(sub.id)
                      void syncSub(sub.id).finally(() => setBusy(''))
                    }}
                  >
                    <Icon name="refresh" size={13} /> 同步
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    onClick={() => {
                      if (window.confirm(`删除订阅「${sub.name}」？站点会一起移除。`)) {
                        void removeSub(sub.id)
                      }
                    }}
                  >
                    <Icon name="trash" size={13} /> 删除
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="empty">
            <Icon name="folder" size={24} />
            <p>还没有订阅。粘贴 TVBox 整包 JSON、苹果 CMS 单接口地址就能开始。</p>
          </div>
        )}
      </section>

      <section className={secClass('play')}>
        <div className="section-head">
          <h3 className="section-title">播放</h3>
        </div>
        <div className="panel">
          <div className="kv">
            <div className="kv-key">自动下一集</div>
            <div className="kv-value">
              <button
                type="button"
                role="switch"
                aria-checked={settings.autoNext}
                aria-label="自动下一集"
                title={settings.autoNext ? '自动下一集：开' : '自动下一集：关'}
                className={`switch${settings.autoNext ? ' on' : ''}`}
                onClick={() => updateSettings({ autoNext: !settings.autoNext })}
              >
                <span />
              </button>
            </div>
          </div>
          <div className="kv kv-keys">
            <div className="kv-key">快捷键</div>
            <div className="kv-value muted">
              空格 播放/暂停 · ← → 快退/快进 · ↑ ↓ 音量 · F 全屏 · Esc 返回 · / 搜索
            </div>
          </div>
        </div>
      </section>

      <section className={secClass('follow')}>
        <div className="section-head">
          <h3 className="section-title">追剧提醒</h3>
          <span className="section-more muted">后台定时检查，集数变多时通知</span>
        </div>
        <div className="panel">
          <div className="kv">
            <div className="kv-key">新剧集通知</div>
            <div className="kv-value">
              {!settings.followNotify ? <span className="muted" style={{ marginRight: 8 }}>已关闭</span> : null}
              <button
                type="button"
                role="switch"
                aria-checked={settings.followNotify !== false}
                aria-label="追剧更新通知"
                title={settings.followNotify !== false ? '追剧通知：开' : '追剧通知：关'}
                className={`switch${settings.followNotify !== false ? ' on' : ''}`}
                disabled={permBusy}
                onClick={() => void toggleFollowNotify(settings.followNotify === false)}
              >
                <span />
              </button>
            </div>
          </div>
          <div className="kv">
            <div className="kv-key">后台检查间隔</div>
            <div className="kv-value">
              <div className="seg seg-sm" role="group" aria-label="后台检查间隔">
                {[15, 30, 60].map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={Number(settings.followInterval) === m ? 'on' : ''}
                    onClick={() => updateSettings({ followInterval: m })}
                  >
                    {m} 分钟
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="kv kv-follow-row">
            <div className="kv-key">通知权限</div>
            <div className="kv-value follow-perm-row">
              {notifyPerm ? (
                <span className="muted">已允许通知{followJob ? ' · 后台任务已挂上' : ''}</span>
              ) : (
                <>
                  <span className="follow-perm-warn">未允许通知，后台发现更新也弹不出来</span>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() =>
                      void window.api.follow.requestPermission().then((r) => setNotifyPerm(r.permitted))
                    }
                  >
                    开启通知
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => void window.api.follow.openSettings()}>
                    系统设置
                  </button>
                </>
              )}
            </div>
          </div>
          <div className="kv kv-follow-row">
            <div className="kv-key">后台检查说明</div>
            <div className="kv-value muted">
              打开 App 或从后台回到 App 时会立即检查一次；锁屏/后台时按上面的间隔检查（系统最快约 15 分钟一次）。小米省电策略可能让检查推迟，想更稳可在系统应用设置里允许自启动、电池设为无限制。
            </div>
          </div>
        </div>
      </section>

      <section className={secClass('rating')}>
        <div className="section-head">
          <h3 className="section-title">评分</h3>
          <span className="section-more muted">豆瓣登录一次，自动抓评分</span>
        </div>

        <div className="panel">
          {/* 一键登录：最省事的路径，点一下在里面登，登完自动关 */}
          <div className="db-login">
            <div className="db-login-text">
              <div className="db-login-title">
                {hasCookie ? '已登录豆瓣' : '一键登录豆瓣'}
                {hasCookie ? (
                  <span className="db-dot" title="Cookie 已保存" />
                ) : null}
              </div>
              <div className="db-login-sub">
                {hasCookie
                  ? '评分会自动补上；登录态过期了就再点一次右边的按钮'
                  : '点下面的按钮会弹出豆瓣登录页，扫码或输账号密码都行，登录成功窗口自动关掉，Cookie 自动存好 —— 不用你复制任何东西'}
              </div>
            </div>
            <button
              type="button"
              className="btn btn-primary"
              disabled={loginBusy}
              onClick={() => void loginDouban()}
            >
              {loginBusy ? (
                <>
                  <span className="spin" /> 等待登录…
                </>
              ) : hasCookie ? (
                '重新登录'
              ) : (
                '登录豆瓣'
              )}
            </button>
          </div>
          {loginNote ? <div className="db-login-note">{loginNote}</div> : null}

          <details className="db-manual">
            <summary>不想登录？也可以手动粘贴 Cookie</summary>
            <div className="kv kv-col">
              <div className="kv-value">
                <div className="cookie-row">
                  <input
                    className="input"
                    type="password"
                    placeholder="浏览器登录豆瓣后复制整条 Cookie 粘贴进来"
                    value={cookieDraft}
                    onChange={(e) => setCookieDraft(e.target.value)}
                  />
                  <button type="button" className="btn btn-sm" onClick={() => void saveCookie()}>
                    保存
                  </button>
                </div>
                <div className="muted cookie-note">
                  留空即为不登录。带 Cookie 的请求只发往 douban.com，只存本地，不落日志、不上传。
                </div>
              </div>
            </div>
          </details>
        </div>
      </section>

      <section className={secClass('danmaku-service')}>
        <div className="section-head">
          <h3 className="section-title">弹幕服务</h3>
          <span className="section-more muted">内置聚合 + 弹弹 play，无需开电脑</span>
        </div>
        <div className="panel">
          <div className="kv">
            <div className="kv-key">仅使用弹弹 play</div>
            <div className="kv-value">
              <button
                type="button"
                role="switch"
                aria-checked={settings.danmakuOnlyDandan === true}
                aria-label="仅使用弹弹 play"
                title={settings.danmakuOnlyDandan === true ? '仅使用弹弹 play：开' : '仅使用弹弹 play：关'}
                className={`switch${settings.danmakuOnlyDandan === true ? ' on' : ''}`}
                onClick={() => updateSettings({ danmakuOnlyDandan: settings.danmakuOnlyDandan !== true })}
              >
                <span />
              </button>
              <span className="muted kv-inline-hint">
                {settings.danmakuOnlyDandan === true
                  ? '当前只请求弹弹 play，不请求本地多平台聚合'
                  : '当前同时使用本地多平台聚合与弹弹 play（本地 ≥1500 条直接用本地，否则合并）'}
              </span>
            </div>
          </div>
          <div className="form-row">
            <label className="field grow">
              <span className="field-label">服务地址（留空＝自动）</span>
              <input
                value={dmBase}
                placeholder="自动：先试内置，再试 PC 局域网"
                onChange={(e) => setDmBase(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') saveDmBase()
                }}
              />
            </label>
            <button type="button" className="btn btn-sm" disabled={dmProbe === '连接中…'} onClick={() => void probeDmBase()}>
              测试
            </button>
            <button type="button" className="btn btn-sm btn-primary" onClick={saveDmBase}>
              保存
            </button>
          </div>
          <div className="muted" style={{ marginTop: 8 }}>
            {dmProbe || '留空就走内置服务：出门、离开家里 Wi-Fi 也能有弹幕。想强制用 PC 就在这儿填 PC 地址。'}
          </div>
        </div>
      </section>

      <SettingsExtras sectionClass={secClass} />

      <section className={secClass('others')}>
        <div className="section-head">
          <h3 className="section-title">其他端</h3>
          <span className="section-more muted">PC 版与安卓融合版下载</span>
        </div>
        <div className="panel">
          <OtherRow label="PC 电脑端" note="Windows 安装包" repo="sunmanxu/MovieSMX" ext="exe" />
          <OtherRow
            label="安卓融合端"
            note="手机 / 平板融合版 APK"
            repo="sunmanxu/MovieSMX-Android"
            ext="apk"
          />
          <div className="kv dl-row">
            <div className="kv-key dl-key">
              <span className="dl-name">怎么用</span>
            </div>
            <div className="kv-value muted dl-tip">
              点「下载」用浏览器打开直链；给另一台设备装就点「扫码下载」扫那个码；发给别人点「复制直链」把链接粘过去。
            </div>
          </div>
        </div>
      </section>

      <section className={secClass('about')}>
        <div className="section-head">
          <h3 className="section-title">关于</h3>
        </div>
        <div className="panel">
          <div className="kv">
            <div className="kv-key">版本</div>
            <div className="kv-value mono">v{info?.version ?? '0.1.0'}</div>
          </div>
          <div className="kv">
            <div className="kv-key">项目主页</div>
            <div className="kv-value">
              <button
                type="button"
                className="link-btn"
                title="在浏览器里打开手机版 GitHub 仓库"
                onClick={() =>
                  void window.api.openExternal('https://github.com/sunmanxu/MovieSMX-Android')
                }
              >
                github.com/sunmanxu/MovieSMX-Android
              </button>
            </div>
          </div>
          <div className="kv">
            <div className="kv-key">数据目录</div>
            <div className="kv-value mono selectable">{info?.userData ?? ''}</div>
          </div>
          <div className="kv">
            <div className="kv-key">说明</div>
            <div className="kv-value muted">
              自研播放器，只做搜片、播片、续播、直播、收藏与历史。片源由你自己的订阅提供，程序本身不内置任何影视内容。
            </div>
          </div>
        </div>
      </section>
        </div>
      </div>
    </div>
  )
}
