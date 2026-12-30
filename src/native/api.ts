import type { CatFilter } from '@shared/catfilter'
import type { AppSettings, CatKey, DanmakuFetchOptions, DoubanCardRef, DoubanStatus, FavoriteItem, HistoryItem, Vod, VodBundle } from '@shared/types'
import * as svc from './service'
import { saf } from './saf'
import { appInfo, getSettings, setSettings, settingsStore, subsStore } from './stores'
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
import { javaSpiderStatus } from './runtime'
import { checkMedia } from './mediaCheck'
import { pickPlayable, probeSource } from './pickSource'
import { probeLine } from './lineProbe'
import { checkUpdate, listClientReleases } from './update'
import { openInBrowser } from './appUpdate'
import { doubanWebLogin } from './shell'
import { consumeLaunchIntent, networkStatus, setWidgetData } from './shell'
import { doubanCardMark, doubanCardStatus, doubanInterests } from './douban'
import {
  bangumiCardMark,
  bangumiCardStatus,
  bangumiList,
  bangumiState,
  bangumiSyncNow,
  logoutBangumi,
  onBangumiEvent,
  saveBangumiToken,
  setBangumiEnabled,
  setBangumiPriority
} from './bangumi'
import { metaActor, metaComments, metaCredits, metaDetail } from './meta'
import { ipFeed } from './ipfeed'
import { getRanking } from './ranking'
import { danmakuBase, danmakuBases, fetchDanmaku, fetchDanmakuFrom, forgetPick, probeDanmakuBase, searchDanmaku, setDanmakuBase, setDanmakuBases, setDanmakuOnlyDandan } from './danmaku'
import { APP_VERSION } from './version'
import * as cloud from './cloudSync'
import {
  notifyLocalProgressChange,
  onProgressSyncEvent,
  progressSyncNow,
  progressSyncStatus,
  setProgressSyncConfig,
  startProgressSync,
  triggerProgressSync
} from './progressSync'
import * as backup from './backup'
import * as privacy from './privacy'
import * as localMedia from './localMedia'
import * as downloads from './downloads'
import * as ai from './ai'
import * as nas from './nas'
import * as diag from './diagnostics'
import * as sourceHealth from './sourceHealth'
import * as lan from './lan'
import * as media from './media'
import { listReleases } from './update'
import { metaBackdrop, metaBackdropRefresh, enrichActorAvatar } from './meta'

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
        if (patch.danmakuBases !== undefined) setDanmakuBases(next.danmakuBases || [])
        if (patch.danmakuOnlyDandan !== undefined) setDanmakuOnlyDandan(next.danmakuOnlyDandan === true)
        await settingsStore.flush()
        return next
      }
    },

    // 豆瓣登录：App 内 WebView 登录窗口，登录成功后同进程直接读出 Cookie
    doubanLogin: async () => doubanWebLogin(),
    // 豆瓣片单（看过 / 想看 / 在看）：rexxar 接口拉全量后按 status 分栏，走本地缓存
    doubanInterests: async (status: DoubanStatus | 'wish', force?: boolean) => doubanInterests(status, force),
    // 卡片长按豆瓣标记：读取当前标记 / 单向写回豆瓣（支持取消标记）
    doubanCardStatus: async (ref: DoubanCardRef) => doubanCardStatus(ref),
    doubanCardMark: async (ref: DoubanCardRef, status: DoubanStatus | 'none') => doubanCardMark(ref, status),

    // Bangumi 追番：账号 / 同步偏好 / 本地列表 / 双向同步 / 卡片长按标记
    bangumi: {
      status: async () => bangumiState(),
      saveToken: async (token: string) => saveBangumiToken(token),
      setEnabled: async (enabled: boolean) => setBangumiEnabled(enabled),
      setPriority: async (priority: unknown) => setBangumiPriority(priority),
      logout: async () => logoutBangumi(),
      list: async () => bangumiList(),
      syncNow: async () => bangumiSyncNow(),
      cardStatus: async (ref: Parameters<typeof bangumiCardStatus>[0]) => bangumiCardStatus(ref),
      cardMark: async (
        ref: Parameters<typeof bangumiCardMark>[0],
        status: Parameters<typeof bangumiCardMark>[1]
      ) => bangumiCardMark(ref, status),
      onEvent: (fn: Parameters<typeof onBangumiEvent>[0]) => onBangumiEvent(fn)
    },

    subs: {
      list: async () => svc.listSubs(),
      all: async () => subsStore.get(),
      add: async (url: string, name?: string) => svc.addSub(url, name),
      remove: async (id: string) => svc.removeSub(id),
      toggle: async (id: string, enabled: boolean) => svc.toggleSub(id, enabled),
      sync: async (id: string) => svc.syncSub(id),
      syncAll: async () => svc.syncAll(),
      configUrl: async (id: string) => svc.subConfigUrl(id),
      health: async () => sourceHealth.listSourceHealth(),
      runtime: async () => {
        const java = await javaSpiderStatus()
        return {
          java,
          node: { ok: true, version: 'Node 内置运行时（JS/猫源）' },
          html: { ok: true, version: '内置 HTML 规则解析器' }
        }
      },
      checkHealth: async (
        onProgress?: (done: number, total: number, current: import('@shared/types').SiteHealth) => void
      ) => diag.siteHealth(onProgress),
      resetHealth: async (id: string) => sourceHealth.clearAutoHidden(id),
      reportPlay: async (siteId: string, ok: boolean, error?: string, ms?: number) =>
        sourceHealth.recordPlayResult(siteId, ok, error, ms),
      pickFile: async () => {
        const r = await saf.pickFile({ mime: '*/*' })
        if (!r.ok || !r.uri) throw new Error(r.error || '没有选择文件')
        return svc.addSubFromUri(r.uri, r.name || '本地订阅.json')
      }
    },

    home: async () => svc.home(),
    homeCached: async () => svc.homeCached(),
    // 漫威 / DC 片池：按关键词扫各站 + 内置封面池，和桌面版同一套规则
    ip: { feed: async (owner: 'marvel' | 'dc', force?: boolean) => ipFeed(owner, force) },
    categoryFeed: async (
      bucket: CatKey,
      page: number,
      onPartial?: (feed: { items: Vod[]; hasMore: boolean }) => void,
      filter?: Partial<CatFilter>
    ) => svc.categoryFeed(bucket, page, onPartial, filter),
    curatedMix: async (
      n: number,
      salt: number,
      onPartial?: (list: Vod[]) => void,
      only4k?: boolean
    ) => svc.curatedMixPicks(n, salt, onPartial, Boolean(only4k)),
    /** 分类页外部榜单（豆瓣 / Bangumi / AniList），失败回退旧缓存 */
    ranking: async (id: string, force?: boolean) => getRanking(id, Boolean(force)),
    /** 外部榜单前几条片名快速匹配本地可播片源 */
    rankingResolve: async (queries: { names: string[]; year?: string; translate?: boolean }[]) =>
      svc.resolveRankingTitles(queries),

    search: async (wd: string, streamId?: string) =>
      svc.search(wd, (bundles) => {
        for (const fn of searchListeners) fn(streamId ?? '', bundles)
      }),
    suggest: async (wd: string) => svc.suggest(wd),
    onSearchChunk: (fn: (streamId: string, bundles: VodBundle[]) => void) => {
      searchListeners.add(fn)
      return () => searchListeners.delete(fn)
    },

    detail: async (siteId: string, vodId: string) => svc.detail(siteId, vodId),
    play: async (siteId: string, vodId: string, name?: string) => svc.playPayload(siteId, vodId, name ?? ''),
    others: async (
      siteId: string,
      vodId: string,
      name: string,
      onPartial?: (list: Vod[]) => void
    ) => svc.otherSources(siteId, vodId, name, onPartial),

    danmaku: async (
      name: string,
      epLabel: string,
      epIndex: number,
      options?: DanmakuFetchOptions
    ) => fetchDanmaku(name, epLabel, epIndex, options),
    danmakuSearch: async (keyword: string) => searchDanmaku(keyword),
    danmakuPick: async (
      animeId: number,
      name: string,
      animeTitle: string,
      epLabel: string,
      epIndex: number,
      provider?: 'local' | 'dandan'
    ) => fetchDanmakuFrom(animeId, epLabel, epIndex, { name, animeTitle }, provider),
    danmakuForget: async (name: string) => forgetPick(name),
    danmakuBase: () => danmakuBase(),
    danmakuSetBase: (v: string) => setDanmakuBase(v),
    danmakuBases: () => danmakuBases(),
    danmakuSetBases: (list: string[]) => setDanmakuBases(list),
    danmakuProbe: (v: string) => probeDanmakuBase(v),
    resolve: async (url: string, referer?: string) => {
      const r = await resolvePlayUrl(url, referer)
      return { ok: r.ok, url: r.url, direct: r.direct, headers: r.headers, error: r.error }
    },

    /* 安卓端新增（桌面版没有）：播放前实测线路是否真的能播 */
    check: async (url: string, referer?: string, headers?: Record<string, string>) => checkMedia(url, referer, headers),
    pick: async (cands: Vod[], lineIndex: number, epIndex: number) =>
      pickPlayable(cands, lineIndex, epIndex),
    probeSource: async (vod: Vod, lineIndex: number, epIndex: number) =>
      probeSource(vod, lineIndex, epIndex),
    // 单条线路实时可播性探测：详情页「其它片源」与起播浮层排序用
    probeLine: async (siteId: string, vodId: string, lineIndex = 0) =>
      probeLine(siteId, vodId, lineIndex),

    meta: {
      detail: async (name: string, year: string) => metaDetail(name, year),
      comments: async (name: string, year: string) => metaComments(name, year),
      touch: async () => null,
      hints: async () => [],
      warm: async () => 0,
      onRating: unsub,
      credits: async (subjectId: string, name: string, year: string) =>
        metaCredits(subjectId, name, year),
      actor: async (actorId: string) => metaActor(actorId),
      backdrop: async (name: string, year: string) => metaBackdrop(name, year),
      backdropRefresh: async (name: string, year: string) => metaBackdropRefresh(name, year),
      enrichAvatar: async (name: string, current?: string) => enrichActorAvatar(name, current)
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

    // 跨设备进度同步（播放历史 / 继续观看 / 追剧），与 PC 端共用同步服务
    progressSync: {
      status: async () => progressSyncStatus(),
      set: async (patch: { url?: string; user?: string; code?: string; on?: boolean }) =>
        setProgressSyncConfig(patch),
      now: async () => progressSyncNow(true),
      notify: async () => {
        notifyLocalProgressChange()
      },
      start: async () => {
        startProgressSync()
      },
      trigger: async () => triggerProgressSync(),
      onEvent: (fn: Parameters<typeof onProgressSyncEvent>[0]) => onProgressSyncEvent(fn)
    },

    live: async (refresh?: boolean) => svc.live(Boolean(refresh)),

    update: {
      // 查 GitHub 最新 Release / tag，跟本地版本比（应用内不下载安装，平板装 APK 交给系统）
      check: async () => checkUpdate(APP_VERSION),
      releases: async (which: 'pc' | 'phone', force?: boolean) => listClientReleases(which, force),
      download: async () => ({ ok: false, error: '平板端请到 GitHub Release 下载 APK' }),
      install: async () => ({ ok: false, error: '平板端请到 GitHub Release 下载 APK' }),
      onProgress: unsub
    },

    /* ---------------- 新增：本地视频 / 离线下载 / 云同步 / 备份 / 隐私 / AI / NAS / 维护 ---------------- */
    downloads: {
      list: async () => downloads.listDownloads(),
      enqueue: async (input: Parameters<typeof downloads.enqueueDownloads>[0]) =>
        downloads.enqueueDownloads(input),
      retry: async (id: string) => {
        await downloads.retryDownload(id)
      },
      pause: async (id: string) => {
        await downloads.pauseDownload(id)
      },
      remove: async (id: string) => downloads.removeDownload(id),
      clearDone: async () => downloads.clearDoneDownloads(),
      move: async (id: string, dir: number) => downloads.moveDownload(id, dir),
      kick: async () => downloads.kickDownloads(),
      cleanupWatched: async (id: string) => downloads.cleanupWatched(id),
      playableUrl: (task: Parameters<typeof downloads.downloadPlayableUrl>[0]) =>
        downloads.downloadPlayableUrl(task)
    },

    launch: {
      consume: async () => consumeLaunchIntent()
    },

    network: {
      status: async () => networkStatus()
    },

    widget: {
      setContinue: async (o: { has: boolean; title: string; sub: string; progress: number }) =>
        setWidgetData(o)
    },

    localVideos: {
      list: async () => localMedia.listLocalVideos(),
      pick: async () => localMedia.pickLocalVideos(),
      remove: async (id: string) => localMedia.removeLocalVideo(id),
      rename: async (id: string, name: string) => localMedia.renameLocalVideo(id, name),
      saveMeta: async (
        id: string,
        patch: Parameters<typeof localMedia.updateLocalMeta>[1]
      ) => localMedia.updateLocalMeta(id, patch),
      saveProgress: (id: string, position: number, duration: number) =>
        localMedia.saveLocalProgress(id, position, duration),
      playableUrl: (uri: string) => localMedia.localPlayableUrl(uri)
    },

    sync: {
      config: async () => cloud.syncConfig(),
      pickFolder: async () => cloud.pickSyncFolder(),
      set: async (patch: Parameters<typeof cloud.setSyncConfig>[0]) => cloud.setSyncConfig(patch),
      now: async () => cloud.syncNow()
    },

    backup: {
      export: async () => backup.exportBackup(),
      import: async () => backup.importBackup()
    },

    privacy: {
      status: async () => privacy.privacyStatus(),
      setup: async (pin: string) => privacy.setupPrivacy(pin),
      unlock: async (pin: string) => privacy.unlockPrivacy(pin),
      lock: async () => {
        privacy.lockPrivacy()
      },
      changePin: async (oldPin: string, newPin: string) => privacy.changePrivacyPin(oldPin, newPin),
      reset: async (pin: string) => privacy.resetPrivacyData(pin),
      setPrivateMode: async (on: boolean) => privacy.setPrivateMode(on),
      favorites: async () => privacy.privacyFavorites(),
      addFavorite: async (item: FavoriteItem) => privacy.addPrivateFavorite(item),
      removeFavorite: async (siteId: string, vodId: string) =>
        privacy.removePrivateFavorite(siteId, vodId),
      history: async () => privacy.privacyHistory(),
      removeHistory: async (siteId: string, vodId: string) =>
        privacy.removePrivateHistory(siteId, vodId),
      clearHistory: async () => {
        privacy.clearPrivateHistory()
      },
      hiddenSubs: async () => privacy.hiddenSubIds(),
      setSubHidden: async (id: string, hidden: boolean) => privacy.setSubHidden(id, hidden)
    },

    ai: {
      chat: async (messages: { role: 'system' | 'user' | 'assistant'; content: string }[]) =>
        ai.aiChat(messages),
      resolvePicks: async (content: string) => ai.aiResolvePicks(content),
      systemPrompt: () => ai.AI_SYSTEM_PROMPT
    },

    nas: {
      config: async () => nas.getNasConfig(),
      setConfig: async (patch: Parameters<typeof nas.setNasConfig>[0]) => nas.setNasConfig(patch),
      test: async (cfg?: Parameters<typeof nas.testNas>[0]) => nas.testNas(cfg || nas.getNasConfig()),
      list: async (path: string, cfg?: Parameters<typeof nas.nasList>[0]) =>
        nas.nasList(cfg || nas.getNasConfig(), path)
    },

    diagnostics: {
      siteHealth: async (
        onProgress?: (done: number, total: number, current: import('@shared/types').SiteHealth) => void
      ) => diag.siteHealth(onProgress),
      cacheInfo: async () => diag.cacheInfo(),
      clearCaches: async () => diag.clearAppCaches(),
      crashList: async () => diag.listCrashLog(),
      crashClear: async () => {
        await diag.clearCrashLog()
      },
      crashExport: async () => diag.exportCrashLog(),
      releases: async () => listReleases()
    },

    lan: {
      start: async (items: { name: string; path: string }[]) => lan.lanStart(items),
      stop: async () => {
        await lan.lanStop()
      },
      status: async () => lan.lanStatus()
    },

    media: {
      set: async (o: {
        title: string
        subtitle: string
        playing: boolean
        hasNext: boolean
        hasPrev: boolean
        autoPip?: boolean
      }) => media.setMediaState(o),
      clear: async () => {
        await media.clearMediaState()
      },
      pip: async (width?: number, height?: number) => media.enterPip(width ?? 16, height ?? 9),
      setBackgroundPlay: async (enabled: boolean) => media.setBackgroundPlay(enabled),
      background: async () => media.background(),
      getScreenBrightness: async () => media.getScreenBrightness(),
      setScreenBrightness: async (value: number) => media.setScreenBrightness(value),
      openWriteSettings: async () => media.openWriteSettings(),
      resetScreenBrightness: async () => media.resetScreenBrightness()
    },

    win: {
      min: noop,
      max: noop,
      close: noop,
      state: async () => ({ maximized: false, fullScreen: true, pinned: false }),
      mini: async () => {
        const ok = await media.enterPip(16, 9)
        return ok ? false : false
      },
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

