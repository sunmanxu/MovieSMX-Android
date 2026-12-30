import { useSyncExternalStore } from 'react'
import type {
  AppInfo,
  AppSettings,
  FavoriteItem,
  FollowItem,
  HistoryGroup,
  HistoryItem,
  RatingHint,
  Subscription
} from '@shared/types'

interface State {
  ready: boolean
  info: AppInfo | null
  settings: AppSettings
  subs: Subscription[]
  history: HistoryGroup[]
  favorites: FavoriteItem[]
  follows: FollowItem[]
  syncing: boolean
  toast: string
  ratings: Record<string, RatingHint>
}

const initial: State = {
  ready: false,
  info: null,
  settings: {
    accent: '#3b82f6',
    homeLimit: 18,
    autoNext: true,
    danmaku: true,
    danmakuOpacity: 0.5,
    danmakuArea: 0.25,
    danmakuTop: 8,
    danmakuFontSize: 20,
    danmakuLineGap: 2,
    danmakuSpeed: 100,
    danmakuNoOverlap: true,
    followNotify: true,
    followInterval: 30
  },
  subs: [],
  history: [],
  favorites: [],
  follows: [],
  syncing: false,
  toast: '',
  ratings: {}
}

let state: State = initial
const listeners = new Set<() => void>()

function set(patch: Partial<State>): void {
  state = { ...state, ...patch }
  for (const fn of listeners) fn()
}

export function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function useStore<T>(selector: (s: State) => T): T {
  return useSyncExternalStore(
    subscribe,
    () => selector(state),
    () => selector(initial)
  )
}

/* ------------------------------------------------------------------ 动作 */

let toastTimer: number | undefined

export function toast(text: string): void {
  set({ toast: text })
  window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => set({ toast: '' }), 2600)
}

export async function init(): Promise<void> {
  const [info, settings, subs] = await Promise.all([
    window.api.info(),
    window.api.settings.get(),
    window.api.subs.list()
  ])
  set({ info, settings, subs, ready: true })
  // 海报角标：后台查到的评分随时补进来
  window.api.meta.onRating((hint) => {
    set({ ratings: { ...state.ratings, [hint.key]: hint } })
  })
  void loadLibrary()
  void loadFollows()
  // 把追剧提醒设置同步给原生日程任务（首次启动/升级后都要挂上）
  void window.api.follow.sync()
}

/** 卡片露头时喊一声：有缓存立刻回来，没有就在后台慢慢查 */
export async function touchRating(name: string, year: string, sub = ''): Promise<void> {
  try {
    const hint = await window.api.meta.touch(name, year, sub)
    if (hint && !state.ratings[hint.key]) {
      set({ ratings: { ...state.ratings, [hint.key]: hint } })
    }
  } catch {
    /* 查不到就算了，角标不显示 */
  }
}

/** 列表页拿到片单后先来一发：缓存里有的角标一次全亮，没缓存的整页丢给主进程预热 */
export async function primeRatings(list: { name: string; year: string; sub?: string }[]): Promise<void> {
  if (!list.length) return
  let hints: RatingHint[] = []
  try {
    hints = await window.api.meta.hints(list)
  } catch {
    /* 读缓存失败不影响后面的预热 */
  }
  if (hints.length) {
    const next = { ...state.ratings }
    let added = false
    for (const h of hints) {
      if (!next[h.key]) {
        next[h.key] = h
        added = true
      }
    }
    if (added) set({ ratings: next })
  }
  // 剩下没缓存的，一次全交给主进程排队查，滚下来就有角标（缓存命中率是 0 时这条最关键）
  try {
    void window.api.meta.warm(list)
  } catch {
    /* ignore */
  }
}

export async function loadSubs(): Promise<void> {
  set({ subs: await window.api.subs.list() })
}

export async function addSub(url: string, name?: string): Promise<void> {
  const clean = url.trim()
  if (state.subs.some((s) => s.url === clean)) {
    toast('这个订阅已经添加过了')
    return
  }
  await window.api.subs.add(url, name)
  await loadSubs()
  toast('订阅已添加，正在同步…')
  await syncAll()
}

export async function removeSub(id: string): Promise<void> {
  set({ subs: await window.api.subs.remove(id) })
}

export async function toggleSub(id: string, enabled: boolean): Promise<void> {
  set({ subs: await window.api.subs.toggle(id, enabled) })
}

export async function syncSub(id: string): Promise<void> {
  set({ syncing: true })
  try {
    await window.api.subs.sync(id)
    await loadSubs()
    toast('同步完成')
  } catch (err) {
    toast(`同步失败：${(err as Error).message}`)
  } finally {
    set({ syncing: false })
  }
}

export async function syncAll(): Promise<void> {
  set({ syncing: true })
  try {
    await window.api.subs.syncAll()
    await loadSubs()
    toast('全部订阅已刷新')
  } finally {
    set({ syncing: false })
  }
}

export async function loadLibrary(): Promise<void> {
  const [history, favorites] = await Promise.all([
    window.api.library.history(),
    window.api.library.favorites()
  ])
  set({ history, favorites })
}

export async function recordHistory(item: HistoryItem): Promise<void> {
  await window.api.library.record(item)
  const [history, follows] = await Promise.all([
    window.api.library.history(),
    window.api.follow.list()
  ])
  set({ history, follows })
}

export async function toggleFavorite(item: Omit<FavoriteItem, 'addedAt'>): Promise<void> {
  const exists = state.favorites.some((f) => f.siteId === item.siteId && f.vodId === item.vodId)
  const favorites = exists
    ? await window.api.library.removeFavorite(item.siteId, item.vodId)
    : await window.api.library.addFavorite({ ...item, addedAt: Date.now() })
  set({ favorites })
  toast(exists ? '已取消收藏' : '已收藏')
}

export function updateSettings(patch: Partial<AppSettings>): Promise<void> {
  return window.api.settings.set(patch).then((settings) => {
    set({ settings })
    if ('followNotify' in patch || 'followInterval' in patch) void window.api.follow.sync()
  })
}

/* ------------------------------------------------------------------ 追剧 */

export async function loadFollows(): Promise<void> {
  try {
    set({ follows: await window.api.follow.list() })
  } catch {
    /* ignore */
  }
}

let followRefreshing = false

/** 打开/回前台时检查一遍追剧更新；reload 先读磁盘（原生后台任务可能已写入新集数） */
export async function refreshFollows(opts: { reload?: boolean; check?: boolean; silent?: boolean } = {}): Promise<FollowItem[]> {
  if (followRefreshing) return state.follows
  followRefreshing = true
  try {
    if (opts.reload) set({ follows: await window.api.follow.reload() })
    if (opts.check !== false) {
      const list = await window.api.follow.check()
      set({ follows: list })
    }
    return state.follows
  } catch (err) {
    if (!opts.silent) console.warn('[follow] refresh failed', err)
    return state.follows
  } finally {
    followRefreshing = false
  }
}

function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase().replace(/\s+/g, '') === b.trim().toLowerCase().replace(/\s+/g, '')
}

export function findFollow(siteId: string, vodId: string, name = ''): FollowItem | undefined {
  return state.follows.find(
    (f) => (f.siteId === siteId && f.vodId === vodId) || (!!name && sameName(f.name, name))
  )
}

export async function toggleFollow(input: {
  siteId: string
  siteName: string
  vodId: string
  name: string
  pic: string
  remarks: string
  typeName: string
  api?: string
  latestCount: number
}): Promise<void> {
  const existing = findFollow(input.siteId, input.vodId, input.name)
  if (existing) {
    const follows = await window.api.follow.remove(existing.siteId, existing.vodId)
    set({ follows })
    await window.api.follow.sync()
    toast('已取消追剧')
    return
  }
  const r = await window.api.follow.add(input)
  if (!r.ok) {
    toast(r.error || '暂时加不了追剧')
    return
  }
  set({ follows: r.follows ?? (await window.api.follow.list()) })
  await window.api.follow.sync()
  toast(r.existed ? '已经在追这部剧了' : '已加入追剧，有更新会在通知栏提醒')
}

export async function markFollowRead(siteId: string, vodId: string): Promise<void> {
  const follows = await window.api.follow.markRead(siteId, vodId)
  set({ follows })
  await window.api.follow.sync()
  toast('已标记为看完最新集')
}

export async function muteFollow(siteId: string, vodId: string, muted: boolean): Promise<void> {
  const follows = await window.api.follow.mute(siteId, vodId, muted)
  set({ follows })
  await window.api.follow.sync()
  toast(muted ? '已暂停该剧的更新提醒' : '已恢复该剧的更新提醒')
}

export async function removeFollow(siteId: string, vodId: string): Promise<void> {
  const follows = await window.api.follow.remove(siteId, vodId)
  set({ follows })
  await window.api.follow.sync()
  toast('已移出追剧')
}

export async function checkFollowsNow(): Promise<void> {
  toast('正在检查追剧更新…')
  const list = await refreshFollows({ reload: true, check: true, silent: false })
  set({ follows: list })
  const unread = list.filter((f) => f.latestCount > (f.readCount ?? 0) && !f.muted).length
  toast(unread ? `检查完成：${unread} 部有更新` : '检查完成：都已追平')
}
