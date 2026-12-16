import type { AppSettings, CatKey, FavoriteItem, HistoryItem, Vod, VodBundle } from '@shared/types'
import * as svc from './service'
import { appInfo, getSettings, setSettings, settingsStore } from './stores'
import {
  addFollow,
  checkFollows,
  followStatus,
  listFollows,
  markFollowRead,
  muteFollow,
  openNotificationSettings,
  reloadFollows,
  removeFollow,
  requestFollowPermission,
  syncFollowScheduler,
  type FollowInput
} from './follows'
import { resolvePlayUrl } from './resolve'
import { checkMedia } from './mediaCheck'
import { pickPlayable } from './pickSource'
import { checkUpdate } from './update'
import { openInBrowser } from './appUpdate'
import { doubanWebLogin } from './shell'
import { doubanInterests } from './douban'
import { metaActor, metaComments, metaCredits, metaDetail } from './meta'
import { ipFeed } from './ipfeed'
import { danmakuBase, fetchDanmaku, fetchDanmakuFrom, forgetPick, searchDanmaku, setDanmakuBase } from './danmaku'
import { APP_VERSION } from './version'

/** 搜索分片：桌面版靠主进程 send，这里用本地订阅表分发 */
const searchListeners = new Set<(streamId: string, bundles: VodBundle[]) => void>()

const noop = (): void => {}
const unsub = (): void => noop()

function buildApi(): Window['api'] {
  return {
    info: appInfo,
    openExternal: async (url: string) => {
      await openInBrowser(url)
    },

    settings: {
      get: async () => getSettings(),
      set: async (patch: Partial<AppSettings>) => {
        const next = setSettings(patch)
        await settingsStore.flush()
        return next
      }
    },

    // 豆瓣登录：App 内 WebView 登录窗口，登录成功后同进程直接读出 Cookie
    doubanLogin: async () => doubanWebLogin(),
    // 豆瓣片单（看过 / 想看）：rexxar 接口拉全量后按 status 分栏，走本地缓存
    doubanInterests: async (status: 'done' | 'wish', force?: boolean) => doubanInterests(status, force),

    subs: {
      list: async () => svc.listSubs(),
      add: async (url: string, name?: string) => svc.addSub(url, name),
      remove: async (id: string) => svc.removeSub(id),
      toggle: async (id: string, enabled: boolean) => svc.toggleSub(id, enabled),
      sync: async (id: string) => svc.syncSub(id),
      syncAll: async () => svc.syncAll()
    },

    home: async () => svc.home(),
    homeCached: async () => svc.homeCached(),
    // 漫威 / DC 片池：按关键词扫各站 + 内置封面池，和桌面版同一套规则
    ip: { feed: async (owner: 'marvel' | 'dc', force?: boolean) => ipFeed(owner, force) },
    categoryFeed: async (
      bucket: CatKey,
      page: number,
      onPartial?: (feed: { items: Vod[]; hasMore: boolean }) => void
    ) => svc.categoryFeed(bucket, page, onPartial),
    curatedMix: async (n: number, salt: number, onPartial?: (list: Vod[]) => void) =>
      svc.curatedMixPicks(n, salt, onPartial),

    search: async (wd: string, streamId?: string) =>
      svc.search(wd, (bundles) => {
        for (const fn of searchListeners) fn(streamId ?? '', bundles)
      }),
    onSearchChunk: (fn: (streamId: string, bundles: VodBundle[]) => void) => {
      searchListeners.add(fn)
      return () => searchListeners.delete(fn)
    },

    detail: async (siteId: string, vodId: string) => svc.detail(siteId, vodId),
    play: async (siteId: string, vodId: string, name?: string) => svc.playPayload(siteId, vodId, name ?? ''),
    others: async (siteId: string, vodId: string, name: string) =>
      svc.otherSources(siteId, vodId, name),

    danmaku: async (name: string, epLabel: string, epIndex: number) =>
      fetchDanmaku(name, epLabel, epIndex),
    danmakuSearch: async (keyword: string) => searchDanmaku(keyword),
    danmakuPick: async (
      animeId: number,
      name: string,
      animeTitle: string,
      epLabel: string,
      epIndex: number
    ) => fetchDanmakuFrom(animeId, epLabel, epIndex, { name, animeTitle }),
    danmakuForget: async (name: string) => forgetPick(name),
    danmakuBase: () => danmakuBase(),
    danmakuSetBase: (v: string) => setDanmakuBase(v),
    resolve: async (url: string, referer?: string) => {
      const r = await resolvePlayUrl(url, referer)
      return { ok: r.ok, url: r.url, direct: r.direct, error: r.error }
    },

    /* 安卓端新增（桌面版没有）：播放前实测线路是否真的能播 */
    check: async (url: string, referer?: string) => checkMedia(url, referer),
    pick: async (cands: Vod[], lineIndex: number, epIndex: number) =>
      pickPlayable(cands, lineIndex, epIndex),

    meta: {
      detail: async (name: string, year: string) => metaDetail(name, year),
      comments: async (name: string, year: string) => metaComments(name, year),
      touch: async () => null,
      hints: async () => [],
      warm: async () => 0,
      onRating: unsub,
      credits: async (subjectId: string, name: string, year: string) =>
        metaCredits(subjectId, name, year),
      actor: async (actorId: string) => metaActor(actorId)
    },

    library: {
      history: async () => svc.historyGroups(),
      record: async (item: HistoryItem) => svc.recordHistory(item),
      removeHistory: async (siteId: string, vodId: string) => svc.removeHistory(siteId, vodId),
      clearHistory: async () => svc.clearHistory(),
      favorites: async () => svc.favorites(),
      addFavorite: async (item: FavoriteItem) => svc.addFavorite(item),
      removeFavorite: async (siteId: string, vodId: string) => svc.removeFavorite(siteId, vodId)
    },

    // 追剧：本地条目 + 前台检查 + 原生后台定时检查/通知
    follow: {
      list: async () => listFollows(),
      reload: async () => reloadFollows(),
      add: async (input: FollowInput) => addFollow(input),
      remove: async (siteId: string, vodId: string) => removeFollow(siteId, vodId),
      mute: async (siteId: string, vodId: string, muted: boolean) =>
        muteFollow(siteId, vodId, muted),
      markRead: async (siteId: string, vodId: string) => markFollowRead(siteId, vodId),
      check: async () => checkFollows(),
      sync: async () => syncFollowScheduler(),
      status: async () => followStatus(),
      requestPermission: async () => requestFollowPermission(),
      openSettings: async () => openNotificationSettings()
    },

    live: async (refresh?: boolean) => svc.live(Boolean(refresh)),

    update: {
      // 查 GitHub 最新 Release / tag，跟本地版本比（应用内不下载安装，平板装 APK 交给系统）
      check: async () => checkUpdate(APP_VERSION),
      download: async () => ({ ok: false, error: '平板端请到 GitHub Release 下载 APK' }),
      install: async () => ({ ok: false, error: '平板端请到 GitHub Release 下载 APK' }),
      onProgress: unsub
    },

    win: {
      min: noop,
      max: noop,
      close: noop,
      state: async () => ({ maximized: false, fullScreen: true, pinned: false }),
      mini: async () => false,
      pin: async () => false,
      onMini: unsub,
      answerClose: noop,
      onCloseRequest: unsub,
      onState: unsub,
      onMouseNav: unsub
    }
  } as unknown as Window['api']
}

export { buildApi }
