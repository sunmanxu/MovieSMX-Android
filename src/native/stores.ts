import type { AppSettings, FavoriteItem, FollowItem, HistoryItem, Subscription } from '@shared/types'
import { JsonFile, dataDirPath } from './store'
import { APP_VERSION } from './version'

/** 片库结构，与桌面版 library.json 完全一致，方便以后互通 */
export interface Library {
  history: HistoryItem[]
  favorites: FavoriteItem[]
  /** 播放历史删除墓碑：key = h|siteId|vodId|lineIndex|epIndex，value = 删除时间（毫秒） */
  tombstones?: Record<string, number>
  migratedAt?: number
}

export const DEFAULT_SETTINGS: AppSettings = {
  accent: '#3b82f6',
  bgPreset: 'black',
  bgColor: '#0b0d10',
  bgImage: '',
  customBg: '',
  customBgOn: true,
  bgStrength: 35,
  bgBlur: 10,
  brightness: 50,
  contrast: 0,
  textBrightness: 50,
  pureBlack: false,
  liteMode: false,
  ultraLite: false,
  libraryMode: false,
  sourceHealthAutoHide: true,
  homeHero: true,
  homeCols: 0,
  homeShowIp: true,
  homeShowSort: true,
  homeShowPicks: true,
  preflight: true,
  bufferSec: 30,
  tmdbKey: '',
  aiBase: 'https://api.deepseek.com/v1',
  aiKey: '',
  aiModel: 'deepseek-chat',
  danmakuBases: [],
  danmakuOnlyDandan: false,
  homeLimit: 18,
  autoNext: true,
  danmaku: true,
  /* 弹幕默认值按实际看起来舒服的一套来：大字不满屏、压到上半场、半透 */
  danmakuOpacity: 0.5,
  danmakuArea: 0.25,
  danmakuTop: 8,
  danmakuFontSize: 20,
  danmakuLineGap: 2,
  danmakuSpeed: 100,
  danmakuSpeedDefault100: true,
  danmakuNoOverlap: true,
  followNotify: true,
  followInterval: 30,
  bangumiAccessToken: '',
  bangumiUsername: '',
  bangumiSyncEnable: false,
  bangumiSyncPriority: 0,
  bangumiSyncAt: 0,
  followSyncUrl: '',
  followSyncUser: '',
  followSyncCode: '',
  followSyncOn: true,
  followSyncAt: 0,
  followSyncError: ''
}

export const settingsStore = new JsonFile<AppSettings>('settings.json', DEFAULT_SETTINGS)
export const subsStore = new JsonFile<Subscription[]>('subs.json', [])
export const libStore = new JsonFile<Library>('library.json', { history: [], favorites: [] })
export const followsStore = new JsonFile<FollowItem[]>('follows.json', [])
/** 追剧删除墓碑：key = siteId|vodId，value = 删除时间（毫秒），与 PC 端 follow-tombs.json 口径一致 */
export const followTombStore = new JsonFile<Record<string, number>>('follow-tombs.json', {})
/** 订阅源删除墓碑：key = s|<小写url>，value = 删除时间（毫秒），与 PC 端 sub-tombs.json 口径一致 */
export const subTombStore = new JsonFile<Record<string, number>>('sub-tombs.json', {})
/** 进度同步的设备 ID（随机 UUID，持久化在本机） */
export const progressDeviceStore = new JsonFile<{ id: string }>('progress-device.json', { id: '' })
export interface BangumiStore {
  items: import('@shared/types').BangumiItem[]
}
export const bgmStore = new JsonFile<BangumiStore>('bangumi.json', { items: [] })

/** 动漫片名/年份 → Bangumi ID → 弹弹play animeId 的映射缓存 */
export interface BangumiMapEntry {
  key: string
  name: string
  year?: string
  bangumiId: number
  bangumiTitle?: string
  dandanAnimeId?: number
  dandanAnimeTitle?: string
  dandanType?: string
  dandanEpisodeCount?: number
  /** 映射规则版本：规则修正后旧缓存自动作废，避免继续命中串季映射 */
  v?: number
  at: number
}
export interface BangumiMapStore {
  items: BangumiMapEntry[]
}
export const bangumiMapStore = new JsonFile<BangumiMapStore>('bangumi-map.json', { items: [] })

export async function bootStores(): Promise<void> {
  await Promise.all([
    settingsStore.load(DEFAULT_SETTINGS),
    subsStore.load([]),
    libStore.load({ history: [], favorites: [] }),
    followsStore.load([]),
    followTombStore.load({}),
    subTombStore.load({}),
    progressDeviceStore.load({ id: '' }),
    bgmStore.load({ items: [] }),
    bangumiMapStore.load({ items: [] })
  ])
  // 老存档没有后来新增的字段：补上默认值，避免 undefined 把开关/间隔带歪
  const loaded = settingsStore.get() as AppSettings & { blankShell?: boolean }
  const legacyLibrary = loaded.blankShell === true
  const legacySpeed = loaded.danmakuSpeedDefault100 !== true && loaded.danmakuSpeed === 150
  const merged: AppSettings = {
    ...DEFAULT_SETTINGS,
    ...loaded,
    // 亮度/对比度/文字亮度已取消，旧存档里被调过的值统一归位，避免继续泛白
    brightness: DEFAULT_SETTINGS.brightness,
    contrast: DEFAULT_SETTINGS.contrast,
    textBrightness: DEFAULT_SETTINGS.textBrightness,
    ...(legacySpeed ? { danmakuSpeed: 100, danmakuSpeedDefault100: true } : {}),
    ...(loaded.libraryMode === undefined && legacyLibrary ? { libraryMode: true } : {})
  }
  delete merged.blankShell
  if (JSON.stringify(merged) !== JSON.stringify(loaded)) {
    settingsStore.set(merged)
    void settingsStore.flush()
  }
}

export function getSettings(): AppSettings {
  return settingsStore.get()
}

export function setSettings(patch: Partial<AppSettings>): AppSettings {
  const next = { ...settingsStore.get(), ...patch }
  settingsStore.set(next)
  return next
}

export async function appInfo(): Promise<{ version: string; userData: string; platform: string }> {
  return { version: APP_VERSION, userData: await dataDirPath(), platform: 'android' }
}

export function newId(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

