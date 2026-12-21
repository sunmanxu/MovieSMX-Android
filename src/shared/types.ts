/** 全局类型：主进程、预加载、渲染层共用 */

/** 订阅里的一个采集站点（苹果CMS v10 的 provide/vod JSON 接口） */
export interface Site {
  /** 本地生成的稳定 id（订阅更新时按 api 保留） */
  id: string
  name: string
  /** 接口地址，例：https://xx.com/api.php/provide/vod/ */
  api: string
  enabled: boolean
  /** 上次同步时间 */
  syncedAt?: number
}

/** 一个订阅（可以是一个 URL，也可以是本地文件） */
export interface Subscription {
  id: string
  name: string
  /** 远程 URL 或本地绝对路径 */
  url: string
  enabled: boolean
  sites: Site[]
  live: { name: string; url: string }[]
  syncedAt?: number
  error?: string
}

/** 站点返回的一条影片 */
export interface Vod {
  siteId: string
  siteName: string
  vodId: string
  name: string
  /** 别名（采集站 vod_sub 里常有英文原名，烂番茄要靠它搜） */
  sub?: string
  /** 漫威/DC 归属（只有这两个分类里才有） */
  ip?: import('./ipdb').IpTag
  pic: string
  remarks: string
  year: string
  area: string
  lang: string
  actor: string
  director: string
  content: string
  score: string
  typeName: string
}

export interface Episode {
  name: string
  url: string
}

/** 一条播放线路（站点里叫「线路一」「线路二」） */
export interface PlayLine {
  name: string
  episodes: Episode[]
}

export interface VodDetail extends Vod {
  lines: PlayLine[]
}

/* ------------------------------------------------------- 豆瓣 / 烂番茄资料 */

export interface Credit {
  name: string
  avatar?: string
  role?: string
  /** 豆瓣影人 ID（点开看演员详情与作品） */
  id?: string
  latin?: string
}

export interface ActorWork {
  id: string
  title: string
  year: string
  rating: number
  count: number
  pic: string
  roles: string[]
  url: string
}

export interface ActorInfo {
  id: string
  name: string
  latin: string
  avatar: string
  info: [string, string][]
  works: ActorWork[]
}

export interface DoubanMeta {
  id: string
  title: string
  year: string
  rating: number
  ratingCount: number
  stars: number
  genres: string[]
  countries: string[]
  durations: string[]
  pubdate: string
  languages: string[]
  directors: Credit[]
  actors: Credit[]
  intro: string
  aka: string[]
  originalTitle: string
  isTv: boolean
  url: string
  pic: string
}

export interface TomatoMeta {
  title: string
  year: string
  critics: number
  url: string
}

export interface FilmMeta {
  key: string
  name: string
  year: string
  douban?: DoubanMeta
  tomato?: TomatoMeta
  /** 抓详情时顺手存下的热门短评 */
  comments?: DoubanComment[]
  at: number
}

/** 海报角标用的轻量评分 */
export interface RatingHint {
  key: string
  douban?: number
  doubanCount?: number
  tomato?: number
}

export interface DoubanComment {
  user: string
  avatar: string
  rating: number
  text: string
  votes: number
  at: string
  /** 来源平台：豆瓣 / 猫眼 */
  source?: string
}

/** 同名影片在各站点的分布，用于「换片源」 */
export interface VodBundle {
  name: string
  pic: string
  remarks: string
  year: string
  items: Vod[]
}

export interface HistoryItem {
  siteId: string
  siteName: string
  vodId: string
  name: string
  pic: string
  /** 采集站类型名，首页继续播放按电影 / 电视剧分栏用 */
  typeName?: string
  lineIndex: number
  epIndex: number
  epName: string
  /** 秒 */
  position: number
  /** 秒，0 表示未知 */
  duration: number
  updatedAt: number
}

export interface HistoryGroup {
  key: string
  name: string
  pic: string
  items: HistoryItem[]
}

export interface FavoriteItem {
  siteId: string
  siteName: string
  vodId: string
  name: string
  pic: string
  remarks: string
  score: string
  addedAt: number
}

/** 追剧条目：记录加入时的集数基线，之后只比较“变多了没有” */
export interface FollowItem {
  siteId: string
  siteName: string
  vodId: string
  name: string
  pic: string
  /** 加入追剧时站点的接口地址，原生后台检查直接用它，不依赖订阅解析 */
  api?: string
  remarks: string
  typeName: string
  addedAt: number
  /** 最近一次检查到的最新集数（加入时以当前集数为基线） */
  latestCount: number
  /** 已看到第几集（手动“标记已看”或播放历史推进） */
  seenCount: number
  /** 已确认看到/知道的最新集数；latestCount > readCount 即“有更新”红点 */
  readCount: number
  /** 已经发过系统通知的集数，用于避免同一集重复提醒 */
  notifiedCount: number
  lastRemarks: string
  lastCheckAt: number
  /** 最近一次发现新增的时间 */
  updatedAt?: number
  /** 最近一次检查失败原因（源站抽风时不清空已知集数，只标记） */
  error?: string
  /** 暂停该剧的更新提醒（仍保留在列表里） */
  muted?: boolean
}

export interface LiveChannel {
  name: string
  url: string
}

export interface LiveGroup {
  name: string
  channels: LiveChannel[]
}

/** 片源大类；marvel / dc 是本地规则表认出来的宇宙分类，不走站点分类接口 */
export type CatKey = 'movie' | 'tv' | 'show' | 'anime' | 'doc' | 'marvel' | 'dc'

/** 站点分类接口只认这几个 */
export type SiteCatKey = 'movie' | 'tv' | 'show' | 'anime' | 'doc'

export interface CatFeed {
  items: Vod[]
  hasMore: boolean
}

export interface HomeSection {
  key: string
  title: string
  /** 副标题，一般是来源站点名 */
  sub?: string
  items: Vod[]
  error?: string
}

/** 一条弹幕 */
export interface DanmakuItem {  /** 视频里的出现时间（秒） */
  time: number
  text: string
  /** #rrggbb，空串表示白色 */
  color: string
  /** 1 滚动 4 底部 5 顶部 */
  mode: number
  /** 这条弹幕的来源标识（bilibili / dandan / local…），融合时去重也保留来源 */
  src?: string
}

export interface DanmakuResult {
  ok: boolean
  count: number
  comments: DanmakuItem[]
  episodeTitle?: string
  animeTitle?: string
  /** 这条弹幕来自哪个站（bilibili / tencent / dandan…），给控制条那行小字用 */
  source?: string
  /** 合并了多个站时列出来（弹幕太少会跨站补），只显示一个站时跟 source 一致 */
  sources?: string[]
  /** 有值说明这条是用户自己手动指定的条目，可以在弹窗里撤销 */
  picked?: string
  error?: string
}

/** 手动搜弹幕时列出来的一个候选条目 */
export interface DanmakuHit {
  animeId: number
  animeTitle: string
  /** 电影 / 电视剧 / 动漫… */
  typeDescription?: string
  episodeCount?: number
  /** tencent / youku / bilibili / dandan… */
  source?: string
  /** 候选来自哪套接口：本地多平台聚合 or 弹弹 play（两者 ID 体系不同，不能混用） */
  provider?: 'local' | 'dandan'
}

/** 豆瓣观影状态：想看的原始值是 mark，在看是 doing，看过是 done */
export type DoubanStatus = 'doing' | 'mark' | 'done'

/** 豆瓣「看过 / 想看 / 在看」里的一条 */
export interface DoubanInterest {
  /** 豆瓣条目 id */
  id: string
  title: string
  year: string
  pic: string
  /** 豆瓣公共评分，0 表示还没出分 */
  rating: number
  /** 自己打的星，0 表示没打分 */
  myRating: number
  /** 豆瓣条目地址 */
  url: string
  /** 当前账号对这条的标记 */
  status?: DoubanStatus
  createTime?: string
}

export interface DoubanInterestPage {
  ok: boolean
  total: number
  items: DoubanInterest[]
  error?: string
  /** 豆瓣 Cookie 失效或没登录 */
  needLogin?: boolean
}

export interface DoubanStatusResult {
  ok: boolean
  status: DoubanStatus | 'none'
  error?: string
  needLogin?: boolean
}

/** 卡片长按豆瓣标记用：有豆瓣 id 就直接用，没有时按片名 + 年份匹配 */
export interface DoubanCardRef {
  name: string
  year?: string
  sub?: string
  doubanId?: string
}

export interface DoubanCardStatusResult extends DoubanStatusResult {
  /** 解析到的豆瓣条目 ID，找不到时为空 */
  id?: string
}

/* --------------------------------------------------- 新增：本地/下载/同步/隐私/NAS/AI */

export type DownloadStatus = 'queued' | 'running' | 'done' | 'error' | 'paused'

export interface DownloadTask {
  id: string
  siteId: string
  siteName: string
  vodId: string
  name: string
  pic: string
  lineIndex: number
  epIndex: number
  epName: string
  /** 解析后的直链（m3u8 或 mp4） */
  sourceUrl?: string
  referer?: string
  /** m3u8 离线缓存标记 */
  hls?: boolean
  status: DownloadStatus
  /** 0-1 */
  progress: number
  doneBytes: number
  totalBytes: number
  /** 字节/秒 */
  speed: number
  /** 离线文件绝对路径（file:// 或本地路径） */
  fileUri?: string
  error?: string
  createdAt: number
  updatedAt: number
  /** 队列排序位（越小越先下） */
  queuePos?: number
}

export interface LocalVideoItem {
  id: string
  uri: string
  name: string
  size: number
  mime: string
  addedAt: number
  /** 看到第几秒 */
  position: number
  duration: number
  /** 刮削信息（按文件名自动识别，可缺省） */
  scrapedTitle?: string
  year?: string
  poster?: string
  overview?: string
  rating?: string
  season?: number
  episode?: number
}

export interface BackupPayload {
  app: 'MovieSMX-Android-融合版'
  version: string
  at: number
  settings: AppSettings
  subs: Subscription[]
  library: { history: HistoryItem[]; favorites: FavoriteItem[] }
  follows: FollowItem[]
  localVideos?: LocalVideoItem[]
  downloads?: DownloadTask[]
  privacy?: unknown
  danmakuPicks?: Record<string, { animeId: number; animeTitle: string; at: number; provider?: 'local' | 'dandan' }>
}

export interface SiteHealth {
  id: string
  name: string
  siteName: string
  api: string
  ok: boolean
  ms: number
  error?: string
}

export interface ReleaseItem {
  tag: string
  name: string
  publishedAt: string
  notes: string
  url: string
  apkName?: string
  apkUrl?: string
  size?: number
}

export interface NasEntry {
  name: string
  path: string
  isDir: boolean
  size?: number
  /** 可直接喂给播放器的地址（Jellyfin/Plex/WebDAV） */
  playUrl?: string
  /** 剧集/子项 */
  children?: NasEntry[]
}

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
  /** 本地附加：推荐匹配到的片源 */
  picks?: ({ title: string; year?: string; reason?: string } & Partial<Vod>)[]
}

export interface PrivacyStatus {
  configured: boolean
  unlocked: boolean
  privateMode: boolean
  privateFavorites: number
  privateHistory: number
  hiddenSubs: number
}

export interface AppSettings {
  /** 播放器主色 */
  accent: string
  /* ---------------- 主题 / 背景（对齐 PC 版 LookPanel） ---------------- */
  /** 背景色预设 id：midnight / black / slate / navy / custom */
  bgPreset?: string
  /** 自定义背景色 #rrggbb（bgPreset=custom 时生效） */
  bgColor?: string
  /** 内置底图 id，空串表示不用底图 */
  bgImage?: string
  /** 自定义底图（压缩后的 data URL） */
  customBg?: string
  /** 是否启用自定义底图（可关闭而不清除） */
  customBgOn?: boolean
  /** 底图显示强度 0-100 */
  bgStrength?: number
  /** 底图模糊 0-30 */
  bgBlur?: number
  /** 全局亮度 0-100，默认 50 */
  brightness?: number
  /** 全局对比度 -100~100，默认 0 */
  contrast?: number
  /** 文字亮度 0-100，默认 50 */
  textBrightness?: number
  /** 纯黑模式 */
  pureBlack?: boolean
  /** 精简模式：关闭毛玻璃/渐变/阴影/动效并减少首页卡片，降低性能占用 */
  liteMode?: boolean
  /** 超级精简模式：首页只保留搜索栏和继续播放卡片，不显示任何推荐/片单卡片 */
  ultraLite?: boolean
  /* ---------------- 首页可配置 ---------------- */
  homeHero?: boolean
  homeCols?: number
  homeShowIp?: boolean
  homeShowSort?: boolean
  homeShowPicks?: boolean
  /* ---------------- 播放预检与缓冲 ---------------- */
  preflight?: boolean
  /** HLS 最大缓冲秒数 30/60/120 */
  bufferSec?: number
  /* ---------------- TMDB / AI / NAS ---------------- */
  tmdbKey?: string
  aiBase?: string
  aiKey?: string
  aiModel?: string
  /* ---------------- 弹幕多源（最多 8 个，按优先级） ---------------- */
  danmakuBases?: string[]
  /** 首页每个分区取多少条 */
  homeLimit: number
  /** 播放完自动下一集 */
  autoNext: boolean
  /** 仅使用弹弹 play：打开后不请求本地多平台聚合，只走弹弹 play；关闭时两者融合 */
  danmakuOnlyDandan?: boolean
  /** 显示弹幕 */
  danmaku: boolean
  /** 弹幕不透明度 0~1 */
  danmakuOpacity: number
  /** 弹幕占画面高度比例 0.1~1（老存档可能是 'full'|'half'|'quarter'，读取时归一） */
  danmakuArea: number
  /** 弹幕起始位置：弹幕层顶边距画面顶部的百分比（默认 8，横屏嫌靠下就调小） */
  danmakuTop: number
  /** 弹幕字号 px（默认 25） */
  danmakuFontSize: number
  /** 弹幕行间距倍数（默认 1.6） */
  danmakuLineGap: number
  /** 弹幕滚动速度 px/s（默认 150，越大越快） */
  danmakuSpeed: number
  /** 防止弹幕重叠：没空轨道就等一等，默认开 */
  danmakuNoOverlap: boolean
  /** 豆瓣登录 Cookie（可选）：豆瓣对未登录 IP 一律 403 error 004，填了才抓得到评分 */
  doubanCookie?: string
  /** 下载设置：仅 Wi-Fi 下载（默认关） */
  downloadWifiOnly?: boolean
  /** 下载设置：看完已下载剧集后自动清理缓存（默认关） */
  autoCleanWatched?: boolean
  /** 外挂字幕字号 px（默认 22） */
  subtitleFontSize?: number
  /** 外挂字幕时间偏移秒（正数表示字幕提前，默认 0） */
  subtitleOffsetSec?: number
  /** 解码模式：hw 硬解（默认）/ sw 兼容软解管线 */
  decodeMode?: 'hw' | 'sw'
  /** 弹幕关键词屏蔽（逗号或换行分隔） */
  danmakuBlockKeywords?: string
  /** 同屏弹幕最大条数（0 表示不限，默认 0） */
  danmakuMaxOnScreen?: number
  /** 屏蔽片头多少秒内的弹幕（0 表示不屏蔽，默认 0） */
  danmakuBlockIntroSec?: number
  /** 追剧更新后台提醒总开关（默认开） */
  followNotify: boolean
  /** 后台检查间隔（分钟），可选 15 / 30 / 60，默认 30 */
  followInterval: number
}

export interface AppInfo {
  version: string
  userData: string
  platform: string
}

/** 解析出来的可播地址 */
export interface ResolveResult {
  ok: boolean
  url?: string
  /** true 表示原地址本身就是直链 */
  direct?: boolean
  error?: string
}

/** 播放页需要的全部信息，一次 IPC 拿齐，少来回 */
export interface PlayPayload {
  detail: VodDetail | null
  /** 同名的其它站点版本，用于换片源 */
  others: Vod[]
  /** 这个站点的接口地址，播放页拿它拼 Referer */
  siteApi?: string
  error?: string
}

/** 更新检查结果 */
export interface UpdateInfo {
  ok: boolean
  current: string
  latest?: string
  hasUpdate?: boolean
  notes?: string
  publishedAt?: string
  size?: number
  assetName?: string
  assetUrl?: string
  /** 增量更新补丁（Release 里的 MovieSMX-Android-v旧-to-v新.patch） */
  patchName?: string
  patchUrl?: string
  patchSize?: number
  error?: string
}

/** 下载进度 */
export interface UpdateProgress {
  downloaded: number
  total: number
  percent: number
}

export const IPC = {
  info: 'app:info',
  metaTouch: 'meta:touch',
  metaHints: 'meta:hints',
  metaWarm: 'meta:warm',
  metaDetail: 'meta:detail',
  metaComments: 'meta:comments',
  metaRating: 'meta:rating',
  ipFeed: 'ip:feed',
  updateCheck: 'update:check',
  updateDownload: 'update:download',
  updateInstall: 'update:install',
  updateProgress: 'update:progress',
  settingsGet: 'settings:get',
  settingsSet: 'settings:set',
  subsList: 'subs:list',
  subsAdd: 'subs:add',
  subsRemove: 'subs:remove',
  subsToggle: 'subs:toggle',
  subsSync: 'subs:sync',
  subsSyncAll: 'subs:sync-all',
  home: 'home:load',
  homeCached: 'home:cached',
  categoryFeed: 'cat:feed',
  search: 'search:query',
  searchChunk: 'search:chunk',
  detail: 'detail:get',
  play: 'play:payload',
  others: 'play:others',
  danmaku: 'danmaku:get',
  danmakuSearch: 'danmaku:search',
  danmakuPick: 'danmaku:pick',
  danmakuForget: 'danmaku:forget',
  resolve: 'play:resolve',
  historyList: 'library:history',
  historyRecord: 'library:record',
  historyRemove: 'library:history-remove',
  historyClear: 'library:history-clear',
  favList: 'library:favs',
  favAdd: 'library:fav-add',
  favRemove: 'library:fav-remove',
  live: 'live:load',
  liveRefresh: 'live:refresh',
  winMin: 'win:min',
  winMax: 'win:max',
  winClose: 'win:close',
  winState: 'win:state',
  winStateChanged: 'win:state-changed',
  winCloseRequest: 'win:close-request',
  winCloseAnswer: 'win:close-answer',
  /** 鼠标侧键：上侧键=后退，下侧键=前进 */
  navMouse: 'nav:mouse',
  winMini: 'win:mini',
  winMiniChanged: 'win:mini-changed',
  winPin: 'win:pin',
  doubanLogin: 'douban:login',
  doubanInterests: 'douban:interests',
  openExternal: 'app:open-external'
} as const


