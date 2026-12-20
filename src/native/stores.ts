import type { AppSettings, FavoriteItem, FollowItem, HistoryItem, Subscription } from '@shared/types'
import { JsonFile, dataDirPath } from './store'
import { APP_VERSION } from './version'

/** 片库结构，与桌面版 library.json 完全一致，方便以后互通 */
export interface Library {
  history: HistoryItem[]
  favorites: FavoriteItem[]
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
  danmakuSpeed: 150,
  danmakuNoOverlap: true,
  followNotify: true,
  followInterval: 30
}

export const settingsStore = new JsonFile<AppSettings>('settings.json', DEFAULT_SETTINGS)
export const subsStore = new JsonFile<Subscription[]>('subs.json', [])
export const libStore = new JsonFile<Library>('library.json', { history: [], favorites: [] })
export const followsStore = new JsonFile<FollowItem[]>('follows.json', [])

export async function bootStores(): Promise<void> {
  await Promise.all([
    settingsStore.load(DEFAULT_SETTINGS),
    subsStore.load([]),
    libStore.load({ history: [], favorites: [] }),
    followsStore.load([])
  ])
  // 老存档没有后来新增的字段：补上默认值，避免 undefined 把开关/间隔带歪
  const loaded = settingsStore.get()
  const merged: AppSettings = { ...DEFAULT_SETTINGS, ...loaded }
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

