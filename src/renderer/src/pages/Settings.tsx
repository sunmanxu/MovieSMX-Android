import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Icon, type IconName } from '@/components/Icon'
import { VersionBrowser } from '@/components/VersionBrowser'
import { ProgressSyncSection, SettingsExtras, type SettingsExtraSectionId } from '@/components/SettingsExtras'
import { SourceHealthPanel } from '@/components/SourceHealthPanel'
import { LibraryModePanel } from '@/components/LibraryModePanel'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import type { ReleaseItem, ReleaseList, ReleaseRepo } from '@shared/types'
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

type SettingsGroupId = 'source' | 'play' | 'sync' | 'data' | 'versions'
type SettingsSectionId =
  | 'library-mode'
  | 'layout'
  | 'lite'
  | 'add-sub'
  | 'subs'
  | 'play'
  | 'follow'
  | 'danmaku-service'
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
  { id: 'source', label: '片源与数据', sub: '订阅 · 弹幕 · 横图', icon: 'layers' },
  { id: 'play', label: '播放与界面', sub: '播放 · 空壳 · 首页 · 布局', icon: 'play' },
  { id: 'sync', label: '同步与追剧', sub: 'MovieSMX 同步 · 追剧提醒 · 云同步', icon: 'repeat' },
  { id: 'data', label: '数据与关于', sub: '关于 · 备份 · 诊断 · 互传', icon: 'settings' },
  { id: 'versions', label: '全部版本', sub: '下载 · 更新内容 · 历史版本', icon: 'download' }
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
    keywords: ['订阅', '同步', '列表', '站点', '直播', '启用', '停用', '删除', '刷新', '健康', '测源', '测速', '测活', '命中率', '接口', '隐藏', '降权']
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
    id: 'about',
    group: 'data',
    title: '关于',
    desc: '版本、项目主页、数据目录与说明',
    keywords: ['关于', '版本', '项目', '主页', 'github', '数据目录', '说明']
  },
  {
    id: 'library-mode',
    group: 'play',
    title: '空壳模式',
    desc: '隐藏在线找片与推荐入口，首页只显示本地视频和 NAS 片库',
    keywords: ['空壳', '空壳模式', '模式', '空白', '纯片库', '片库', '本地视频', 'nas', 'webdav', 'emby', 'jellyfin', 'plex', '在线找片', '退出']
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
    id: 'progress-sync',
    group: 'sync',
    title: 'MovieSMX 同步',
    desc: '手机、平板、PC 填同一个用户名和同步码，两者配对后播放历史、继续观看、追剧列表和视频源（订阅源）自动对齐',
    keywords: ['moviesmx', 'moviesmx 同步', '同步', '进度', '同步进度', '播放历史', '继续观看', '追剧', '设备', '用户名', '同步码', '服务地址', '云同步', '跨设备', '视频源', '订阅源', '订阅', '片源', '付费', '内测', '开通']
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
    group: 'data',
    title: '局域网互传',
    desc: '同一 Wi-Fi 下与电脑互传文件，接收码访问',
    keywords: ['局域网', '互传', 'wifi', '传文件', '接收码', '浏览器', '分享', '电脑', 'p2p']
  }
]

/* ------------------------------------------------------------- 其他端 */

function fmtMb(n?: number): string {
  if (!n) return ''
  const mb = n / 1048576
  return `${mb >= 100 ? mb.toFixed(0) : mb.toFixed(1)} MB`
}

/** 手机直连 GitHub 的 release 域名常常打不开，镜像线路国内能直接下 */
function mirrorOf(url: string): string {
  return `https://gh-proxy.com/${url}`
}

/** 「v1.0.9」→「2026-12-13」 */
function fmtDay(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** 更新简介太长，收起时只留第一句摘要（「本版改动」这类小标题不掺进摘要里） */
function briefOf(notes: string): string {
  const lines = notes.split('\n').map((l) => l.trim()).filter(Boolean)
  const heading = (s: string): boolean => s.replace(/^·\s*/, '').length <= 14 && !/[。，：]/.test(s)
  const pick = lines.find((l) => !heading(l)) ?? lines[0] ?? ''
  const one = pick.replace(/^·\s*/, '')
  return one.length > 88 ? `${one.slice(0, 88).trimEnd()}…` : one
}

/** 扫码弹层：链接直接生成二维码，可切换镜像 / 直连，另一台设备扫屏幕就能下 */
function QrSheet({
  label,
  tag,
  assetUrl,
  onClose
}: {
  label: string
  tag: string
  assetUrl: string
  onClose: () => void
}): JSX.Element {
  const [via, setVia] = useState<'mirror' | 'direct'>('mirror')
  const [img, setImg] = useState('')
  const [copied, setCopied] = useState('')
  const timer = useRef(0)
  const url = via === 'mirror' ? mirrorOf(assetUrl) : assetUrl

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

  useEffect(() => {
    return () => window.clearTimeout(timer.current)
  }, [])

  useEffect(() => {
    const onBack = (e: Event): void => {
      e.preventDefault()
      onClose()
    }
    window.addEventListener('mx:back', onBack)
    return () => window.removeEventListener('mx:back', onBack)
  }, [onClose])

  async function copy(): Promise<void> {
    const ok = await copyToClipboard(url)
    setCopied(ok ? '已复制' : '复制失败')
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setCopied(''), 1600)
  }

  return (
    <div className="qr-mask" onClick={onClose}>
      <div className="qr-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="qr-title">
          {label} · 扫码下载 <span className="muted">{tag}</span>
        </div>
        <div className="seg seg-sm qr-seg" role="group" aria-label="扫码线路">
          <button
            type="button"
            className={via === 'mirror' ? 'on' : ''}
            onClick={() => setVia('mirror')}
          >
            镜像（推荐）
          </button>
          <button
            type="button"
            className={via === 'direct' ? 'on' : ''}
            onClick={() => setVia('direct')}
          >
            GitHub 直连
          </button>
        </div>
        {img ? (
          <img className="qr-img" src={img} alt="下载二维码" />
        ) : (
          <div className="qr-fail muted">二维码生成失败，用「复制这个地址」吧</div>
        )}
        <div className="qr-hint">
          手机相机或微信扫这个码，浏览器下完直接安装。镜像线路国内手机不用翻墙，直连常打不开。
        </div>
        <div className="qr-url mono selectable">
          <span className="qr-url-tag">{via === 'mirror' ? '镜像' : '直连'}</span>
          {url}
        </div>
        <div className="qr-actions">
          <button type="button" className="btn btn-sm" onClick={() => void copy()}>
            {copied || '复制这个地址'}
          </button>
          <button type="button" className="btn btn-sm btn-primary" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * 一个平台的全部版本：一行一版，下载 / 复制链接 / 扫码。
 *
 * 默认只展示最新版，其余收进「展开其余 N 个版本」；跟 PC 端同一套交互。
 */
function ReleaseGroup({
  label,
  data,
  withQr
}: {
  label: string
  data: ReleaseList | null
  withQr: boolean
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const [qrAt, setQrAt] = useState<string | null>(null)
  const [copiedAt, setCopiedAt] = useState('')
  const [notesAt, setNotesAt] = useState('')
  const timer = useRef(0)

  useEffect(() => {
    return () => window.clearTimeout(timer.current)
  }, [])

  const items = data?.items ?? []
  const head = items.slice(0, 1)
  const rest = items.slice(1)

  async function copy(tag: string, url: string): Promise<void> {
    const ok = await copyToClipboard(mirrorOf(url))
    if (!ok) return
    setCopiedAt(tag)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setCopiedAt(''), 1600)
  }

  function rows(list: ReleaseItem[], markFirst: boolean): JSX.Element[] {
    return list.map((it, i) => {
      const assetUrl = it.assetUrl || it.apkUrl || ''
      return (
        <div className="rel-item" key={it.tag}>
          <div className="kv rel-row">
            <div className="kv-key">
              <span className="mono rel-tag">{it.tag}</span>
              {markFirst && i === 0 ? <span className="rel-new">最新</span> : null}
            </div>
            <div className="kv-value">
              {typeof it.downloads === 'number' ? (
                <span
                  className="muted rel-dl"
                  title="GitHub Release 附件的累计下载次数，只能看版本分布，不等于独立用户数"
                >
                  下载 {it.downloads} 次
                </span>
              ) : null}
              <span className="muted rel-size">{fmtMb(it.size)}</span>
              <span className="muted rel-date">{fmtDay(it.publishedAt)}</span>
              {assetUrl ? (
                <>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => void window.api.openExternal(mirrorOf(assetUrl))}
                  >
                    <Icon name="download" size={13} /> 下载
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm rel-copy"
                    title={mirrorOf(assetUrl)}
                    onClick={() => void copy(it.tag, assetUrl)}
                  >
                    {copiedAt === it.tag ? '已复制' : '复制链接'}
                  </button>
                  {withQr ? (
                    <button
                      type="button"
                      className="btn btn-sm rel-qr"
                      title="手机扫码直接下载"
                      onClick={() => setQrAt(it.tag)}
                    >
                      <Icon name="qr" size={13} /> 扫码
                    </button>
                  ) : null}
                </>
              ) : null}
            </div>
          </div>
          {it.notes ? (
            <p
              className={'rel-notes' + (notesAt === it.tag ? ' is-open' : '')}
              title={notesAt === it.tag ? '点一下收起' : '点一下看完整更新说明'}
              onClick={() => setNotesAt(notesAt === it.tag ? '' : it.tag)}
            >
              {notesAt === it.tag ? it.notes : briefOf(it.notes)}
            </p>
          ) : null}
        </div>
      )
    })
  }

  const qrItem = items.find((it) => it.tag === qrAt)

  return (
    <div className="rel-group">
      <div className="rel-head">
        <span className="rel-name">{label}</span>
        {items.length ? <span className="muted">{items.length} 个版本</span> : null}
        {items.length && rest.length ? (
          <button
            type="button"
            className="rel-more rel-more-inline"
            onClick={() => setOpen((v) => !v)}
          >
            {open ? '收起' : `展开其余 ${rest.length} 个版本`}
          </button>
        ) : null}
      </div>
      {items.length ? (
        <>
          {rows(head, true)}
          {open ? rows(rest, false) : null}
        </>
      ) : (
        <div className="kv rel-row">
          <div className="kv-key muted">{data ? '查询失败' : '查询中…'}</div>
          <div className="kv-value muted">
            {data ? data.error || '没有可下载的版本' : '正在向 GitHub 要版本列表'}
            {data?.pageUrl ? (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void window.api.openExternal(data.pageUrl)}
              >
                去仓库
              </button>
            ) : null}
          </div>
        </div>
      )}
      {qrItem && withQr && (qrItem.assetUrl || qrItem.apkUrl) ? (
        <QrSheet
          label={label}
          tag={qrItem.tag}
          assetUrl={qrItem.assetUrl || qrItem.apkUrl || ''}
          onClose={() => setQrAt(null)}
        />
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
  const [skipOpen, setSkipOpen] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState('')
  /* 全部版本：电脑端 + 安卓融合端 + TV 端，进页面就查，不写死版本号 */
  const [rel, setRel] = useState<Record<ReleaseRepo, ReleaseList | null>>({
    pc: null,
    phone: null,
    tv: null
  })
  const [relBusy, setRelBusy] = useState(false)
  /** 长说明折叠进开关弹窗：点开关先弹说明 + 确认，再真正切换 */
  const [modeDialog, setModeDialog] = useState<'lite-on' | 'lite-off' | 'ultra-on' | 'ultra-off' | null>(null)
  const [followDialog, setFollowDialog] = useState<'on' | 'off' | null>(null)

  const loadReleases = useCallback(async (force = false): Promise<void> => {
    setRelBusy(true)
    await Promise.all(
      (['pc', 'phone', 'tv'] as ReleaseRepo[]).map(async (k) => {
        try {
          const list = await window.api.update.releases(k, force)
          setRel((prev) => ({ ...prev, [k]: list }))
        } catch (err) {
          // 出错也要落个结果，别一直显示「查询中」
          setRel((prev) => ({
            ...prev,
            [k]: {
              ok: false,
              repo: '',
              pageUrl: '',
              items: [],
              error: (err as Error).message || '查询失败'
            }
          }))
        }
      })
    )
    setRelBusy(false)
  }, [])

  useEffect(() => {
    void loadReleases(false)
  }, [loadReleases])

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
      if (saved === 'mode') return 'play'
      if (saved === 'versions') return 'source'
      if (SETTINGS_GROUPS.some((g) => g.id === saved)) return saved as SettingsGroupId
    } catch {
      /* ignore */
    }
    return 'source'
  })
  const [settingsQuery, setSettingsQuery] = useState('')
  /** 手机端（≤560px）安卓设置式二级页：false = 分组列表页，true = 分组详情页 */
  const [phoneGroupOpen, setPhoneGroupOpen] = useState(false)
  /** 全部版本独立子页：进入后不再显示设置分类导航，只留返回 + 平台/版本浏览 */
  const [versionsOpen, setVersionsOpen] = useState(false)
  const prevGroupRef = useRef<SettingsGroupId>('source')
  const normalizedQuery = settingsQuery.trim().toLowerCase()
  const matchedSections = useMemo(() => {
    if (!normalizedQuery) return SETTINGS_SECTIONS
    return SETTINGS_SECTIONS.filter((s) =>
      [s.title, s.desc, ...s.keywords].join(' ').toLowerCase().includes(normalizedQuery)
    )
  }, [normalizedQuery])
  const matchedIds = useMemo(() => new Set(matchedSections.map((s) => s.id)), [matchedSections])
  const scrollSettingsTop = (): void => {
    window.requestAnimationFrame(() => {
      document.querySelector('.app-content')?.scrollTo({ top: 0, behavior: 'smooth' })
    })
  }
  const openVersions = (): void => {
    if (settingsGroup !== 'versions') prevGroupRef.current = settingsGroup
    setSettingsQuery('')
    setSettingsGroup('versions')
    setPhoneGroupOpen(true)
    setVersionsOpen(true)
    try {
      localStorage.setItem(SETTINGS_GROUP_KEY, 'versions')
    } catch {
      /* ignore */
    }
    scrollSettingsTop()
  }
  const closeVersions = (): void => {
    const back: SettingsGroupId = prevGroupRef.current === 'versions' ? 'source' : prevGroupRef.current
    setVersionsOpen(false)
    setSettingsGroup(back)
    setPhoneGroupOpen(false)
    try {
      localStorage.setItem(SETTINGS_GROUP_KEY, back)
    } catch {
      /* ignore */
    }
    scrollSettingsTop()
  }
  const chooseGroup = (id: SettingsGroupId): void => {
    if (id === 'versions') {
      openVersions()
      return
    }
    setSettingsGroup(id)
    setPhoneGroupOpen(true)
    try {
      localStorage.setItem(SETTINGS_GROUP_KEY, id)
    } catch {
      /* ignore */
    }
    scrollSettingsTop()
  }
  const leavePhoneGroup = (): void => {
    setPhoneGroupOpen(false)
    scrollSettingsTop()
  }
  /** 安卓返回键：全部版本子页 → 清空搜索 → 退出手机分组详情，而不是直接离开设置页 */
  useEffect(() => {
    const onBack = (e: Event): void => {
      if (versionsOpen) {
        e.preventDefault()
        closeVersions()
        return
      }
      // 手机横屏 CSS 宽度会超过 560px，但仍属于手机布局；用 data-layout 一起判断，避免清搜索时直接退出设置页。
      const phoneLayout = document.documentElement.getAttribute('data-layout') === 'phone' || window.matchMedia('(max-width: 560px)').matches
      if (!phoneLayout) return
      if (normalizedQuery) {
        e.preventDefault()
        setSettingsQuery('')
        return
      }
      if (phoneGroupOpen) {
        e.preventDefault()
        setPhoneGroupOpen(false)
        scrollSettingsTop()
      }
    }
    window.addEventListener('mx:back', onBack)
    return () => window.removeEventListener('mx:back', onBack)
  }, [versionsOpen, phoneGroupOpen, normalizedQuery])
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

  if (versionsOpen) {
    return (
      <VersionBrowser
        rel={rel}
        relBusy={relBusy}
        currentVersion={info?.version}
        onBack={closeVersions}
        onRefresh={() => void loadReleases(true)}
      />
    )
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

      <div className={`settings-layout${normalizedQuery ? ' has-query' : ''}${phoneGroupOpen ? ' is-detail' : ''}`}>
        {/* 手机端专用：分组列表页（平板/PC 隐藏） */}
        <div className="settings-phone-list" role="navigation" aria-label="设置分类">
          {SETTINGS_GROUPS.map((g) => {
            const count = groupCount(g.id)
            return (
              <button
                key={g.id}
                type="button"
                className="settings-phone-option"
                onClick={() => {
                  setSettingsQuery('')
                  chooseGroup(g.id)
                }}
              >
                <span className="settings-phone-option-icon">
                  <Icon name={g.icon} size={16} />
                </span>
                <span className="settings-phone-option-text">
                  <span className="settings-phone-option-label">{g.label}</span>
                  <span className="settings-phone-option-sub">{g.sub}</span>
                </span>
                {g.id === 'versions' ? null : <span className="settings-phone-option-count">{count}</span>}
                <span className="settings-phone-option-arrow" aria-hidden="true">
                  <Icon name="chevron-right" size={15} />
                </span>
              </button>
            )
          })}
        </div>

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
                    {count && g.id !== 'versions' ? <span className="settings-nav-count">{count}</span> : null}
                  </span>
                  <span className="settings-nav-sub">{g.sub}</span>
                </span>
              </button>
            )
          })}
        </nav>

        <div className="settings-main">
          {!normalizedQuery ? (
            <button
              type="button"
              className="settings-phone-back"
              aria-label={`返回设置分类，当前：${activeGroup.label}`}
              onClick={leavePhoneGroup}
            >
              <span className="settings-phone-back-icon" aria-hidden="true">
                <Icon name="chevron-left" size={17} />
              </span>
              <span className="settings-phone-back-label">{activeGroup.label}</span>
              <span className="settings-phone-back-count">{activeGroup.id === 'versions' ? '各端安装包与更新记录' : `${groupCount(activeGroup.id)} 项设置`}</span>
            </button>
          ) : null}
          {!normalizedQuery ? (
            <div className="settings-group-summary">
              <span className="settings-group-name">{activeGroup.label}</span>
              <span className="settings-group-count">{activeGroup.id === 'versions' ? '各端安装包与更新记录' : `${groupCount(activeGroup.id)} 项设置`}</span>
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
                  if (settings.ultraLite) setModeDialog('lite-off')
                  else if (settings.liteMode) setModeDialog('lite-off')
                  else setModeDialog('lite-on')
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
                onClick={() => setModeDialog(settings.ultraLite ? 'ultra-off' : 'ultra-on')}
              >
                <span />
              </button>
            </div>
          </div>
        </div>
      </section>

      {modeDialog === 'lite-on' ? (
        <ConfirmDialog
          icon="play"
          title="开启精简模式？"
          confirmLabel="开启"
          onCancel={() => setModeDialog(null)}
          onConfirm={() => {
            updateSettings({ liteMode: true })
            setModeDialog(null)
          }}
        >
          <p>
            精简模式关闭背景底图、毛玻璃、渐变、阴影和动效，首页只留 Hero 和 2 张近期卡片（近期新片 / 近期新剧），继续播放只展示 1 部并可点「全部」。
          </p>
          <p>适合设备偏卡或想让界面更干净时使用，随时可以在这里关闭。</p>
        </ConfirmDialog>
      ) : null}
      {modeDialog === 'lite-off' ? (
        <ConfirmDialog
          icon="play"
          title="关闭精简模式？"
          confirmLabel="关闭"
          onCancel={() => setModeDialog(null)}
          onConfirm={() => {
            updateSettings({ ultraLite: false, liteMode: false })
            setModeDialog(null)
          }}
        >
          {settings.ultraLite ? (
            <p>当前开着超级精简模式，关闭精简模式会同时关闭超级精简模式，恢复背景底图、毛玻璃、渐变、阴影和动效，以及完整的首页卡片。</p>
          ) : (
            <p>关闭后恢复背景底图、毛玻璃、渐变、阴影和动效，首页恢复完整的榜单和卡片。</p>
          )}
        </ConfirmDialog>
      ) : null}
      {modeDialog === 'ultra-on' ? (
        <ConfirmDialog
          icon="play"
          title="开启超级精简模式？"
          confirmLabel="开启"
          onCancel={() => setModeDialog(null)}
          onConfirm={() => {
            updateSettings({ ultraLite: true, liteMode: true })
            setModeDialog(null)
          }}
        >
          <p>
            超级精简模式只保留顶栏搜索、两行继续播放和 6 个随机推荐，不显示 Hero、分类栏和榜单卡片，适合只想接着看剧时使用。
          </p>
          <p>开启时会同时开启精简模式，关闭背景底图、毛玻璃、渐变、阴影和动效。</p>
        </ConfirmDialog>
      ) : null}
      {modeDialog === 'ultra-off' ? (
        <ConfirmDialog
          icon="play"
          title="关闭超级精简模式？"
          confirmLabel="关闭"
          onCancel={() => setModeDialog(null)}
          onConfirm={() => {
            updateSettings({ ultraLite: false })
            setModeDialog(null)
          }}
        >
          <p>关闭后回到精简模式：恢复 Hero 和 2 张近期卡片，背景底图、毛玻璃、渐变、阴影和动效仍然保持关闭。</p>
        </ConfirmDialog>
      ) : null}

      
      <section className={secClass('add-sub')}>
        <div className="section-head">
          <h3 className="section-title">添加订阅</h3>
          <span className="section-more muted">TVBox / 苹果 CMS / M3U / 猫源 / JS / Python .py / 本地文件</span>
        </div>
        <div className="panel">
          <div className="form-row add-sub-form">
            <label className="field">
              <span className="field-label">名称（可选）</span>
              <input
                value={name}
                placeholder="留空用域名或文件名"
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="field grow">
              <span className="field-label">订阅地址 / 苹果 CMS 单接口 / M3U / 猫源 / JS / Python .py</span>
              <input
                value={url}
                placeholder="TVBox 整包 JSON、CMS 单接口、M3U、猫源 .js.md5、JS 或 Python .py 脚本地址"
                onChange={(e) => setUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void submit()
                }}
              />
            </label>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy === 'add' || !url.trim()}
              onClick={() => void submit()}
            >
              {busy === 'add' ? <span className="spin" /> : <Icon name="plus" size={14} />} 添加
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy === 'pick'}
              title="从手机本地选择订阅文件（TVBox JSON / M3U / 猫源 / JS）"
              onClick={() => {
                setBusy('pick')
                void window.api.subs
                  .pickFile()
                  .then(() => loadSubs())
                  .catch((err) => {
                    const msg = (err as Error).message || ''
                    if (msg === '已取消' || msg === '没有选择文件') return
                    window.alert(`添加失败：${msg}`)
                  })
                  .finally(() => setBusy(''))
              }}
            >
              {busy === 'pick' ? <span className="spin" /> : <Icon name="folder" size={14} />} 本地文件
            </button>
            <p className="add-sub-hint" role="note">
              支持 TVBox Python .py 片源（需远程脚本地址）。暂不支持：需要解析接口的源、Wex/Guard 等专用 csp_* 爬虫。导入后会自动跳过不支持的站点并显示“跳过 N”。
            </p>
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

        <SourceHealthPanel subs={subs} />

        {subs.length ? (
          <div className="sub-list">
            {subs.map((sub) => {
              const usable = sub.sites.filter((s) => s.enabled && !s.disabledReason).length
              const skipped = sub.sites.filter((s) => s.disabledReason)
              const skippedTitle = skipped
                .slice(0, 12)
                .map((s) => `${s.name}：${s.disabledReason}`)
                .join('\n')
              return (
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
                    {(() => {
                      const kinds = new Set(sub.sites.map((x) => x.kind ?? 'cms'))
                      const isCat = sub.sourceType === 'catpaw' || kinds.has('catpaw')
                      const isM3u = sub.sourceType === 'm3u' || kinds.has('m3u')
                      const isJs =
                        sub.sourceType === 'js' ||
                        /\.js(?:\.md5)?(?:[?#]|$)/i.test(sub.url) ||
                        ['js', 'drpy', 'catvod', 'xbpq'].some((k) => kinds.has(k as never))
                      const isJar = kinds.has('jar')
                      const isPy = sub.sourceType === 'python' || kinds.has('python') || /\.py(?:[?#]|$)/i.test(sub.url)
                      const isHtml = kinds.has('html')
                      return (
                        <>
                          {isCat ? <span className="tag tag-kind">猫源</span> : null}
                          {isM3u ? <span className="tag tag-kind">M3U</span> : null}
                          {isJs ? <span className="tag tag-kind">JS</span> : null}
                          {isPy ? <span className="tag tag-kind">Python</span> : null}
                          {isJar ? <span className="tag tag-kind">Java</span> : null}
                          {isHtml ? <span className="tag tag-kind">网页规则</span> : null}
                        </>
                      )
                    })()}
                    <span
                      className="tag"
                      title={`可在搜索/播放中使用的站点 ${usable} 个，已跳过 ${skipped.length} 个`}
                    >
                      {usable === sub.sites.length ? `${sub.sites.length} 站点` : `可用 ${usable} / 共 ${sub.sites.length} 站点`}
                    </span>
                    {skipped.length ? (
                      <button
                        type="button"
                        className="tag tag-skip"
                        title={`${skippedTitle}\n（点开查看跳过原因）`}
                        onClick={() => setSkipOpen((cur) => ({ ...cur, [sub.id]: !cur[sub.id] }))}
                      >
                        跳过 {skipped.length} {skipOpen[sub.id] ? '▴' : '▾'}
                      </button>
                    ) : null}
                    {sub.live.length ? <span className="tag">{sub.live.length} 直播</span> : null}
                    {sub.error ? <span className="tag tag-error">有错误</span> : null}
                  </div>
                  <div className="sub-url" title={sub.url || '（从旧版导入）'}>
                    {sub.url || '从旧版数据导入'}
                  </div>
                  {skipOpen[sub.id] && skipped.length ? (
                    <div className="sub-skip-list">
                      {skipped.map((s) => (
                        <div className="sub-skip-row" key={s.id}>
                          <b>{s.name}</b>
                          <span>{s.disabledReason}</span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
                <div className="sub-actions">
                  {sub.sourceType === 'catpaw' ? (
                    <button
                      type="button"
                      className="btn btn-sm"
                      title="在浏览器打开猫源配置页"
                      onClick={() => {
                        void window.api.subs
                          .configUrl(sub.id)
                          .then((u) => window.api.openExternal(u))
                          .catch((err) => window.alert(`打开配置失败：${(err as Error).message}`))
                      }}
                    >
                      <Icon name="settings" size={13} /> 配置
                    </button>
                  ) : null}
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
              )
            })}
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

      <ProgressSyncSection sectionClass={secClass} />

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
                onClick={() => setFollowDialog(settings.followNotify === false ? 'on' : 'off')}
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
            <div className="kv-key">后台检查</div>
            <div className="kv-value muted">回前台立即检查一次，锁屏/后台按上面的间隔检查。</div>
          </div>
        </div>
      </section>

      {followDialog === 'on' ? (
        <ConfirmDialog
          icon="repeat"
          title="开启新剧集通知？"
          confirmLabel="开启"
          busy={permBusy}
          onCancel={() => setFollowDialog(null)}
          onConfirm={() => {
            setFollowDialog(null)
            void toggleFollowNotify(true)
          }}
        >
          <p>打开 App 或从后台回到 App 时会立即检查一次；锁屏/后台时按上面的间隔检查（系统最快约 15 分钟一次）。</p>
          <p>首次开启会请求系统通知权限；小米省电策略可能让检查推迟，想更稳可在系统应用设置里允许自启动、电池设为无限制。</p>
        </ConfirmDialog>
      ) : null}
      {followDialog === 'off' ? (
        <ConfirmDialog
          icon="repeat"
          title="关闭新剧集通知？"
          confirmLabel="关闭"
          onCancel={() => setFollowDialog(null)}
          onConfirm={() => {
            setFollowDialog(null)
            void toggleFollowNotify(false)
          }}
        >
          <p>关闭后不再在后台检查新剧集，也不会发通知；之后可以随时重新开启。</p>
        </ConfirmDialog>
      ) : null}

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

      <section className={secClass('library-mode')}>
        <div className="section-head">
          <h3 className="section-title">空壳模式</h3>
          <span className="section-more muted">隐藏在线找片与推荐入口，首页只显示本地视频和 NAS 片库</span>
        </div>
        <LibraryModePanel />
      </section>

      <SettingsExtras sectionClass={secClass} />

      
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
