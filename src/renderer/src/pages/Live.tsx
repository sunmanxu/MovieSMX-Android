import { useEffect, useMemo, useRef, useState } from 'react'
import Artplayer from 'artplayer'
import Hls from 'hls.js'
import type { LiveChannel, LiveGroup } from '@shared/types'
import { Icon } from '@/components/Icon'
import { makeNativeLoader } from '@/lib/hlsLoader'

/** 「公开直播源·IPv4（txt）·央视频道」→「央视频道」，分组名前那串源名对本机没意义 */
function groupLabel(name: string): string {
  const parts = name.split('·').filter(Boolean)
  return parts.length ? (parts[parts.length - 1] as string) : name
}

/* ------------------------------------------------------------------ 分区 / 分类 */

type RegionKey = 'domestic' | 'foreign'

const REGION_LABEL: Record<RegionKey, string> = {
  domestic: '国内',
  foreign: '国外'
}

/** 直播源里常见的元信息分组（更新时间、公告等），不是频道 */
const META_GROUP = /^(更新时间|更新|公告|通知|声明|广告|赞助|支持作者|版权声明|version|update)$/i

const DOMESTIC_GROUP =
  /(央视|卫视|电影|影视|数字|儿童|少儿|地方|纪录|解说|音乐|戏曲|春晚|新闻|综合|体育|财经|法治|动画|科教|剧场)/

const FOREIGN_GROUP =
  /(港澳|香港|台湾|台灣|澳门|澳門|海外|国外|国外频道|國際|国际频道|美国|日本|韩国|韓國|英国|法国|德国|俄罗斯|新加坡|马来西亚|泰国|印度|加拿大|澳大利亚|新西兰|欧洲|美洲|中东|非洲|country|overseas|usa|uk|japan|korea|news|sports|movies|kids|documentary)/i

/** 判断单条频道名是否偏海外台（只在分组名无法判断时辅助用） */
const FOREIGN_CHANNEL =
  /(\bCNN\b|\bBBC\b|\bNHK\b|\bKBS\b|\bMBC\b|\bSBS\b|TVB|ViuTV|\bHBO\b|\bFOX\b|\bCNBC\b|Bloomberg|Discovery|National Geographic|Nat\s?Geo|Al Jazeera|France\s?24|\bDW\b|\bRT\b|TVBS|中天|民视|三立|东森|翡翠台|明珠台|凤凰卫视|凤凰中文|凤凰资讯|RTHK|Now\s?TV)/i

/** 分类展示顺序（越靠前越常用）；未列出的分组按源里的顺序排在后面 */
const DOMESTIC_ORDER = [
  '央视',
  '卫视',
  '地方',
  '电影',
  '少儿',
  '纪录',
  '体育',
  '新闻',
  '财经',
  '法治',
  '音乐',
  '戏曲',
  '春晚',
  '数字',
  '解说'
]

/** 分组名统一成短标签：央视频道→央视、儿童频道→少儿、电影频道→电影 */
function categoryLabel(raw: string): string {
  const s = groupLabel(raw).trim()
  if (/^央视频道$/.test(s)) return '央视'
  if (/^卫视频道$/.test(s)) return '卫视'
  if (/^(儿童|少儿)频道$/.test(s)) return '少儿'
  if (/^(电影|影视)频道$/.test(s)) return '电影'
  if (/^(纪录|记录)频道$/.test(s)) return '纪录'
  if (/^音乐频道$/.test(s)) return '音乐'
  if (/^春晚频道$/.test(s)) return '春晚'
  if (/^解说频道$/.test(s)) return '解说'
  if (/^数字频道$/.test(s)) return '数字'
  if (/^地方频道$/.test(s)) return '地方'
  return s.replace(/频道$/, '') || '其他'
}

/** 剔除明显的广告 / 元信息频道 */
function isRealChannel(c: LiveChannel): boolean {
  const n = c.name.trim()
  if (!n) return false
  if (/^(支持作者|更新时间|版权声明|免责声明)$/.test(n)) return false
  if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(n)) return false
  if (/^www\./i.test(n)) return false
  return true
}

/** 频道排序：CCTV-1、2、3、4…按编号从小到大，5+ 紧跟 5，4K/8K 放最后；其它频道按中文名稳定排 */
function channelRank(name: string): [number, string] {
  const n = String(name || '').trim()
  let m = /^CCTV-?(\d+)\+/i.exec(n)
  if (m) return [10 + Number(m[1]) * 10 + 1, n]
  m = /^CCTV-?(\d+)\s*K/i.exec(n)
  if (m) return [180 + Number(m[1]), n]
  m = /^CCTV-?(\d+)(\D|$)/i.exec(n)
  if (m) return [10 + Number(m[1]) * 10, n]
  if (/^(CGTN|央视|第一剧场|怀旧剧场|风云|兵器|CCTV)/i.test(n)) return [260, n]
  return [300, n]
}

function cmpChannel(a: { name: string }, b: { name: string }): number {
  const ka = channelRank(a.name)
  const kb = channelRank(b.name)
  if (ka[0] !== kb[0]) return ka[0] - kb[0]
  return ka[1].localeCompare(kb[1], 'zh-CN', { numeric: true })
}

interface RegionCategory {
  name: string
  channels: LiveChannel[]
}
interface RegionData {
  categories: RegionCategory[]
  total: number
}

function isForeignGroup(label: string, channels: LiveChannel[]): boolean {
  if (DOMESTIC_GROUP.test(label)) return false
  if (FOREIGN_GROUP.test(label)) return true
  if (!channels.length) return false
  let foreign = 0
  for (const c of channels) if (FOREIGN_CHANNEL.test(c.name)) foreign += 1
  return foreign > 0 && foreign * 2 >= channels.length
}

/** 把所有直播源的分组归到 国内 / 国外 两个大区，再按分类合并、去重、排序 */
function buildRegions(groups: LiveGroup[]): Record<RegionKey, RegionData> {
  const buckets: Record<RegionKey, Map<string, LiveChannel[]>> = {
    domestic: new Map(),
    foreign: new Map()
  }

  for (const g of groups) {
    const label = groupLabel(g.name)
    if (META_GROUP.test(label)) continue
    const list = g.channels.filter(isRealChannel)
    if (!list.length) continue
    const region: RegionKey = isForeignGroup(label, list) ? 'foreign' : 'domestic'
    const cat = categoryLabel(g.name)
    const bucket = buckets[region]
    const target = bucket.get(cat) ?? []
    const names = new Set(target.map((c) => c.name))
    for (const c of list) {
      if (names.has(c.name)) continue // 同一个频道多条线路只留第一条
      names.add(c.name)
      target.push(c)
    }
    bucket.set(cat, target)
  }

  const make = (map: Map<string, LiveChannel[]>): RegionData => {
    const names = [...map.keys()]
    names.sort((a, b) => {
      const ia = DOMESTIC_ORDER.indexOf(a)
      const ib = DOMESTIC_ORDER.indexOf(b)
      if (ia >= 0 && ib >= 0) return ia - ib
      if (ia >= 0) return -1
      if (ib >= 0) return 1
      return a.localeCompare(b, 'zh-CN')
    })
    const categories = names.map((name) => ({
      name,
      channels: (map.get(name) ?? []).slice().sort(cmpChannel)
    }))
    return { categories, total: categories.reduce((n, c) => n + c.channels.length, 0) }
  }

  return { domestic: make(buckets.domestic), foreign: make(buckets.foreign) }
}

/* ------------------------------------------------------------------ 频道台标徽章 */

const PALETTES = [
  'linear-gradient(135deg,#3b82f6,#1d4ed8)',
  'linear-gradient(135deg,#06b6d4,#0e7490)',
  'linear-gradient(135deg,#10b981,#047857)',
  'linear-gradient(135deg,#f59e0b,#b45309)',
  'linear-gradient(135deg,#8b5cf6,#6d28d9)',
  'linear-gradient(135deg,#ec4899,#be185d)',
  'linear-gradient(135deg,#14b8a6,#0f766e)',
  'linear-gradient(135deg,#f97316,#c2410c)',
  'linear-gradient(135deg,#6366f1,#3730a3)',
  'linear-gradient(135deg,#84cc16,#4d7c0f)'
]

function hashStr(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return h
}

/** 没有台标图片的纯文本源：用频道名前几个字做彩色「台标」 */
function badgeOf(name: string): { bg: string; top?: string; main: string } {
  const n = name.trim()
  const cctv = /^CCTV[-\s]?(\d+\+?)/i.exec(n)
  if (cctv) return { bg: 'linear-gradient(135deg,#ef4444,#991b1b)', top: 'CCTV', main: cctv[1] }
  if (/^CCTV/i.test(n)) {
    const tail = n.replace(/^CCTV[-\s]?/i, '').slice(0, 2) || '央'
    return { bg: 'linear-gradient(135deg,#ef4444,#991b1b)', top: 'CCTV', main: tail }
  }
  if (/^CGTN/i.test(n)) {
    const tail = n.replace(/^CGTN[-\s]?/i, '').slice(0, 2)
    return { bg: 'linear-gradient(135deg,#1e88e5,#0d47a1)', top: 'CGTN', main: tail || '国际' }
  }
  const short =
    n
      .replace(/^(中国|中央)/, '')
      .replace(/(广播电视台|电视台|卫视|频道|4K|8K|综合|公共|经济|都市|生活|文旅|影视|新闻|资讯|科教|体育)$/i, '')
      .trim() || n
  return { bg: PALETTES[hashStr(n) % PALETTES.length] as string, main: short.slice(0, 2) }
}

interface PlayingState {
  ch: LiveChannel
  cat: string
  region: RegionKey
}

export function Live(): JSX.Element {
  const [groups, setGroups] = useState<LiveGroup[]>([])
  const [region, setRegion] = useState<RegionKey>('domestic')
  const [activeCat, setActiveCat] = useState('')
  const [query, setQuery] = useState('')
  const [playing, setPlaying] = useState<PlayingState | null>(null)
  const [liveStatus, setLiveStatus] = useState<'loading' | 'ok' | 'error'>('loading')
  const [liveErr, setLiveErr] = useState('')
  const [retrySeq, setRetrySeq] = useState(0)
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

  const regions = useMemo(() => buildRegions(groups), [groups])
  const data = regions[region]
  const categories = data.categories
  // 当前分类在数据刷新后可能不存在了，回落到该大区第一个分类
  const cat = categories.find((c) => c.name === activeCat) ?? categories[0]
  const catName = cat?.name ?? ''

  const q = query.trim().toLowerCase()

  /** 搜索时跨当前大区的所有分类找，没搜索时只看当前分类 */
  const channels = useMemo(() => {
    if (q) {
      const map = new Map<string, LiveChannel>()
      for (const c of categories) {
        for (const ch of c.channels) {
          if (!ch.name.toLowerCase().includes(q)) continue
          if (!map.has(ch.name)) map.set(ch.name, ch)
        }
      }
      return [...map.values()].sort(cmpChannel)
    }
    return cat?.channels ?? []
  }, [q, categories, cat])

  function switchRegion(next: RegionKey): void {
    if (next === region) return
    setRegion(next)
    setActiveCat(regions[next].categories[0]?.name ?? '')
    setQuery('')
  }

  function switchCat(name: string): void {
    setActiveCat(name)
    setQuery('')
  }

  // 起直播播放器
  useEffect(() => {
    if (!playing || !stageRef.current) return
    const stage = stageRef.current
    let art: Artplayer | null = null
    let dead = false
    let playTimer = 0
    // 不少直播源是 /cctv1 这种无扩展名 HLS 地址，只有显式视频文件才走直链，其余都按 HLS 处理
    const isHls = !/\.(mp4|flv|mkv|webm|mov)(\?|$)/i.test(playing.ch.url)

    setLiveErr('')
    setLiveStatus('loading')

    const markOk = (): void => {
      if (dead) return
      window.clearTimeout(playTimer)
      setLiveStatus('ok')
      setLiveErr('')
    }
    const fail = (msg: string): void => {
      if (dead) return
      window.clearTimeout(playTimer)
      setLiveErr(msg)
      setLiveStatus('error')
    }

    playTimer = window.setTimeout(() => {
      fail('直播源响应超时，可能已失效')
    }, 20000)

    art = new Artplayer({
      container: stage,
      url: playing.ch.url,
      ...(isHls
        ? {
            type: 'm3u8' as const,
            customType: {
              m3u8: (video: HTMLVideoElement, url: string, instance: Artplayer): void => {
                if (!Hls.isSupported()) {
                  video.src = url
                  return
                }
                try {
                  const loader = makeNativeLoader()
                  const hls = new Hls({
                    // 平板端必须走原生 OkHttp 加载器绕过 CORS，否则一直黑屏 00:00
                    loader,
                    maxBufferLength: 20,
                    manifestLoadingTimeOut: 10000,
                    manifestLoadingMaxRetry: 2,
                    fragLoadingTimeOut: 15000,
                    fragLoadingMaxRetry: 3
                  })
                  hls.on(Hls.Events.MANIFEST_PARSED, () => {
                    void video.play().catch(() => {
                      /* 用户点台标已触发手势，失败时用户再点播放键即可 */
                    })
                  })
                  hls.on(Hls.Events.ERROR, (_e, data) => {
                    if (!data.fatal) return
                    if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
                      hls.recoverMediaError()
                      return
                    }
                    fail(
                      data.type === Hls.ErrorTypes.NETWORK_ERROR
                        ? '直播源连接失败，可能已失效或当前网络无法访问'
                        : '播放器初始化失败'
                    )
                    try {
                      hls.destroy()
                    } catch {
                      /* ignore */
                    }
                  })
                  hls.loadSource(url)
                  hls.attachMedia(video)
                  instance.on('destroy', () => hls.destroy())
                } catch (err) {
                  fail('播放器初始化失败：' + String((err as Error)?.message ?? err))
                }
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

    try {
      const video = (art as unknown as { video?: HTMLVideoElement }).video
      video?.addEventListener('playing', markOk)
      video?.addEventListener('error', () => fail('直播源播放失败，可能已失效'))
    } catch {
      /* ignore */
    }

    return () => {
      dead = true
      window.clearTimeout(playTimer)
      try {
        art?.destroy()
      } catch {
        /* ignore */
      }
    }
  }, [playing, retrySeq])

  const total = regions.domestic.total + regions.foreign.total

  return (
    <div className="page live-page">
      <div className="page-head">
        <div>
          <h1 className="page-title">电视直播</h1>
          <p className="page-sub">
            {loading
              ? '正在拉取直播源…'
              : `共 ${total} 个频道 · 点台标开播`}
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
          <div className="live-stage-wrap">
            <div className="live-stage" ref={stageRef} />
            {liveStatus !== 'ok' ? (
              <div
                className={`live-overlay${liveStatus === 'error' ? ' is-error' : ''}`}
                aria-live="polite"
              >
                {liveStatus === 'error' ? (
                  <>
                    <strong>这个频道暂时播不了</strong>
                    <span>{liveErr || '直播源可能已失效'}</span>
                    <div className="live-overlay-actions">
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setRetrySeq((n) => n + 1)}
                      >
                        重试
                      </button>
                      <button type="button" className="btn btn-sm" onClick={() => setPlaying(null)}>
                        关闭播放器
                      </button>
                    </div>
                  </>
                ) : (
                  <span className="live-overlay-loading">
                    <span className="spin" /> 正在连接直播源…
                  </span>
                )}
              </div>
            ) : null}
          </div>
          <div className="live-bar">
            <span className="live-dot" />
            <strong>{playing.ch.name}</strong>
            <span className="muted fs-12">
              {REGION_LABEL[playing.region]} · {playing.cat}
            </span>
            <button type="button" className="btn btn-sm" onClick={() => setPlaying(null)}>
              关闭
            </button>
          </div>
        </div>
      ) : null}

      <div className="live-region-tabs" role="tablist" aria-label="直播大区">
        {(['domestic', 'foreign'] as RegionKey[]).map((r) => (
          <button
            key={r}
            type="button"
            role="tab"
            aria-selected={region === r}
            className={`live-region-tab${region === r ? ' active' : ''}`}
            onClick={() => switchRegion(r)}
          >
            {REGION_LABEL[r]}
            <span className="n">{regions[r].total}</span>
          </button>
        ))}
      </div>

      <div className="live-filter">
        <div className="live-searchbox">
          <Icon name="search" size={14} />
          <input
            value={query}
            placeholder={region === 'domestic' ? '搜国内频道，如 CCTV / 湖南' : '搜国外频道'}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query ? (
            <button type="button" className="live-search-clear" aria-label="清空搜索" onClick={() => setQuery('')}>
              <Icon name="close" size={12} />
            </button>
          ) : null}
        </div>
      </div>

      {categories.length > 0 ? (
        <div className="live-cat-scroll" role="tablist" aria-label="直播分类">
          {categories.map((c) => (
            <button
              key={c.name}
              type="button"
              role="tab"
              aria-selected={!q && catName === c.name}
              className={`live-cat${!q && catName === c.name ? ' active' : ''}`}
              onClick={() => switchCat(c.name)}
            >
              {c.name}
              <span className="n">{c.channels.length}</span>
            </button>
          ))}
        </div>
      ) : null}

      {!loading && categories.length > 0 ? (
        <div className="live-meta">
          {q ? (
            <>
              <strong>搜索结果</strong>
              <span>“{query.trim()}” · {channels.length} 个频道</span>
            </>
          ) : (
            <>
              <strong>{catName}</strong>
              <span>{channels.length} 个频道 · 点台标开播</span>
            </>
          )}
        </div>
      ) : null}

      {loading ? (
        <div className="live-grid" aria-busy="true">
          {Array.from({ length: 12 }).map((_, i) => (
            <div key={i} className="live-card live-card-skel">
              <span className="live-badge-skel" />
              <span className="live-line-skel" />
            </div>
          ))}
        </div>
      ) : data.total === 0 ? (
        <div className="live-empty">
          <span className="live-empty-ico">
            <Icon name="live" size={22} />
          </span>
          <b>{region === 'foreign' ? '还没有国外频道' : '还没有国内频道'}</b>
          <span>
            {region === 'foreign'
              ? '当前订阅的直播源里没有海外频道。到「设置 → 直播源」添加带国外频道的订阅后，会自动归到这里。'
              : '当前订阅的直播源里没有可用的国内频道，可以点右上角「重新拉取」或在设置里换一个源。'}
          </span>
        </div>
      ) : channels.length === 0 ? (
        <div className="live-empty">
          <span className="live-empty-ico">
            <Icon name="search" size={20} />
          </span>
          <b>没有找到相关频道</b>
          <span>换个关键词试试，或点分类标签看看其他频道。</span>
        </div>
      ) : (
        <div className="live-grid">
          {channels.map((c) => {
            const badge = badgeOf(c.name)
            const isActive = Boolean(playing && playing.ch.name === c.name)
            return (
              <button
                type="button"
                key={`${c.name}-${c.url}`}
                className={`live-card${isActive ? ' active' : ''}`}
                title={c.url}
                onClick={() => setPlaying({ ch: c, cat: q ? categoryLabelOf(c, categories) : catName, region })}
              >
                <span className="live-badge-wrap">
                  <span
                    className={`live-badge${badge.top ? '' : ' only'}`}
                    style={{ background: badge.bg }}
                  >
                    {badge.top ? <span className="t">{badge.top}</span> : null}
                    <span className="m">{badge.main}</span>
                  </span>
                  {isActive ? <span className="live-badge-live" /> : null}
                </span>
                <span className="live-card-name">{c.name}</span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** 搜索状态下点播时，找一下这个频道原本属于哪个分类（只用于播放条上显示） */
function categoryLabelOf(target: LiveChannel, categories: RegionCategory[]): string {
  for (const c of categories) {
    if (c.channels.some((ch) => ch.name === target.name && ch.url === target.url)) return c.name
  }
  return '频道'
}