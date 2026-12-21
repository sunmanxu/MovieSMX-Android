import type {
  ActorInfo,
  AiChatMessage,
  AppInfo,
  AppSettings,
  BackupPayload,
  Credit,
  DanmakuHit,
  DownloadTask,
  LocalVideoItem,
  NasEntry,
  PrivacyStatus,
  ReleaseItem,
  SiteHealth,
  DanmakuHit,
  DanmakuResult,
  DoubanComment,
  DoubanCardRef,
  DoubanCardStatusResult,
  DoubanInterestPage,
  DoubanStatus,
  FavoriteItem,
  FilmMeta,
  FollowItem,
  HistoryGroup,
  HistoryItem,
  CatFeed,
  CatKey,
  HomeSection,
  LiveGroup,
  PlayPayload,
  RatingHint,
  Subscription,
  UpdateInfo,
  UpdateProgress,
  Vod,
  VodBundle,
  VodDetail
} from '@shared/types'

declare global {
  interface Window {
    api: {
      info: () => Promise<AppInfo>
      openExternal: (url: string) => Promise<void>
      settings: {
        get: () => Promise<AppSettings>
        set: (patch: Partial<AppSettings>) => Promise<AppSettings>
      }
      /** 开豆瓣登录窗口，登录完自动保存 cookie */
      doubanLogin: () => Promise<{ ok: boolean; cookie?: string; error?: string }>
      /** 豆瓣「看过 / 想看 / 在看」：status=done 看过，wish/mark 想看，doing 在看；force 跳过缓存 */
      doubanInterests: (status: DoubanStatus | 'wish', force?: boolean) => Promise<DoubanInterestPage>
      /** 卡片长按菜单：读取当前豆瓣标记状态 */
      doubanCardStatus: (ref: DoubanCardRef) => Promise<DoubanCardStatusResult>
      /** 卡片长按菜单：写回豆瓣标记（none 为取消标记） */
      doubanCardMark: (ref: DoubanCardRef, status: DoubanStatus | 'none') => Promise<DoubanCardStatusResult>
      subs: {
        list: () => Promise<Subscription[]>
        all: () => Promise<Subscription[]>
        add: (url: string, name?: string) => Promise<Subscription>
        remove: (id: string) => Promise<Subscription[]>
        toggle: (id: string, enabled: boolean) => Promise<Subscription[]>
        sync: (id: string) => Promise<Subscription>
        syncAll: () => Promise<Subscription[]>
      }
      home: () => Promise<HomeSection[]>
      homeCached: () => Promise<HomeSection[]>
      ip: {
        feed: (
          owner: 'marvel' | 'dc',
          force?: boolean
        ) => Promise<{
          items: Vod[]
          running: boolean
          done: number
          total: number
          at: number
          /** true = 这批是包里的内置片单（联网没搜到 / 断网兜底） */
          offline?: boolean
        }>
      }
      categoryFeed: (
        bucket: CatKey,
        page: number,
        onPartial?: (feed: CatFeed) => void
      ) => Promise<CatFeed>
      /** 精选好片：跨榜单抽一屏名作；每搜完一批回调一次，先出的先铺 */
      curatedMix: (n: number, salt: number, onPartial?: (list: Vod[]) => void) => Promise<Vod[]>
      search: (wd: string, streamId?: string) => Promise<VodBundle[]>
      onSearchChunk: (fn: (streamId: string, bundles: VodBundle[]) => void) => () => void
      detail: (siteId: string, vodId: string) => Promise<VodDetail | null>
      play: (siteId: string, vodId: string, name?: string) => Promise<PlayPayload>
      others: (siteId: string, vodId: string, name: string) => Promise<Vod[]>
      danmaku: (name: string, epLabel: string, epIndex: number) => Promise<DanmakuResult>
      danmakuSearch: (keyword: string) => Promise<DanmakuHit[]>
      danmakuPick: (
        animeId: number,
        name: string,
        animeTitle: string,
        epLabel: string,
        epIndex: number,
        provider?: 'local' | 'dandan'
      ) => Promise<DanmakuResult>
      danmakuForget: (name: string) => Promise<boolean>
      /** 平板端：弹幕服务地址（PC 的局域网 9322） */
      danmakuBase: () => string
      danmakuSetBase: (v: string) => void
      danmakuBases: () => string[]
      danmakuSetBases: (list: string[]) => void
      danmakuProbe: (v: string) => Promise<{ ok: boolean; ms: number; error?: string }>
      resolve: (
        url: string,
        referer?: string
      ) => Promise<{ ok: boolean; url?: string; direct?: boolean; error?: string; parseName?: string }>
      meta: {
        detail: (name: string, year: string) => Promise<FilmMeta | null>
        comments: (name: string, year: string) => Promise<DoubanComment[]>
        touch: (name: string, year: string, sub?: string) => Promise<RatingHint | null>
        hints: (list: { name: string; year: string }[]) => Promise<RatingHint[]>
        warm: (list: { name: string; year: string; sub?: string }[]) => Promise<number>
        onRating: (fn: (hint: RatingHint) => void) => () => void
        credits: (subjectId: string, name: string, year: string) => Promise<{ directors: Credit[]; actors: Credit[] }>
        actor: (actorId: string) => Promise<ActorInfo | null>
        backdrop: (name: string, year: string) => Promise<{ url: string; overview?: string } | null>
        backdropRefresh: (name: string, year: string) => Promise<{ url: string; overview?: string } | null>
        enrichAvatar: (name: string, current?: string) => Promise<string>
      }
      library: {
        history: () => Promise<HistoryGroup[]>
        record: (item: HistoryItem) => Promise<HistoryItem[]>
        removeHistory: (siteId: string, vodId: string) => Promise<HistoryItem[]>
        clearHistory: () => Promise<void>
        favorites: () => Promise<FavoriteItem[]>
        addFavorite: (item: FavoriteItem) => Promise<FavoriteItem[]>
        removeFavorite: (siteId: string, vodId: string) => Promise<FavoriteItem[]>
      }
      follow: {
        list: () => Promise<FollowItem[]>
        reload: () => Promise<FollowItem[]>
        add: (input: {
          siteId: string
          siteName: string
          vodId: string
          name: string
          pic: string
          remarks: string
          typeName: string
          api?: string
          latestCount: number
        }) => Promise<{ ok: boolean; error?: string; existed?: boolean; follows?: FollowItem[] }>
        remove: (siteId: string, vodId: string) => Promise<FollowItem[]>
        mute: (siteId: string, vodId: string, muted: boolean) => Promise<FollowItem[]>
        markRead: (siteId: string, vodId: string) => Promise<FollowItem[]>
        check: () => Promise<FollowItem[]>
        sync: () => Promise<void>
        status: () => Promise<{ permitted: boolean; scheduled: boolean }>
        requestPermission: () => Promise<{ permitted: boolean }>
        openSettings: () => Promise<void>
      }
      live: (refresh?: boolean) => Promise<LiveGroup[]>
      update: {
        check: () => Promise<UpdateInfo>
        download: (info: UpdateInfo) => Promise<{ ok: boolean; path?: string; error?: string }>
        install: (file: string) => Promise<{ ok: boolean; error?: string }>
        onProgress: (fn: (p: UpdateProgress) => void) => () => void
      }
      downloads: {
        list: () => Promise<DownloadTask[]>
        enqueue: (input: {
          siteId: string
          siteName: string
          vodId: string
          name: string
          pic: string
          lineIndex: number
          epIndexes: number[]
          epNames?: string[]
        }) => Promise<{ ok: boolean; added: number; error?: string }>
        retry: (id: string) => Promise<void>
        pause: (id: string) => Promise<void>
        remove: (id: string) => Promise<DownloadTask[]>
        clearDone: () => Promise<DownloadTask[]>
          move: (id: string, dir: number) => Promise<DownloadTask[]>
          kick: () => Promise<void>
          cleanupWatched: (id: string) => Promise<boolean>
        playableUrl: (task: DownloadTask) => string
      }
  
      launch: {
        consume: () => Promise<
          | { type: 'none' }
          | { type: 'deeplink'; uri: string }
          | { type: 'url'; url: string }
          | { type: 'text'; text: string; subject?: string }
          | { type: 'video'; path: string; name?: string }
        >
      }
      network: {
        status: () => Promise<{ online: boolean; wifi: boolean }>
      }
      widget: {
        setContinue: (o: { has: boolean; title: string; sub: string; progress: number }) => Promise<void>
      }
      localVideos: {
        list: () => Promise<LocalVideoItem[]>
        pick: () => Promise<{ ok: boolean; items?: LocalVideoItem[]; error?: string }>
        remove: (id: string) => Promise<LocalVideoItem[]>
        rename: (id: string, name: string) => Promise<LocalVideoItem[]>
          saveMeta: (id: string, patch: Partial<Pick<LocalVideoItem, 'scrapedTitle' | 'year' | 'poster' | 'overview' | 'rating' | 'season' | 'episode'>>) => Promise<LocalVideoItem[]>
        saveProgress: (id: string, position: number, duration: number) => void
        playableUrl: (uri: string) => string
      }
      sync: {
        config: () => Promise<{
          folderUri: string
          folderName: string
          auto: boolean
          interval: number
          lastAt: number
          lastResult: string
        }>
        pickFolder: () => Promise<{
          ok: boolean
          error?: string
          cfg?: {
            folderUri: string
            folderName: string
            auto: boolean
            interval: number
            lastAt: number
            lastResult: string
          }
        }>
        set: (patch: { auto?: boolean; interval?: number; folderUri?: string; folderName?: string }) => Promise<{
          folderUri: string
          folderName: string
          auto: boolean
          interval: number
          lastAt: number
          lastResult: string
        }>
        now: () => Promise<{ ok: boolean; message: string; at?: number }>
      }
      backup: {
        export: () => Promise<{ ok: boolean; name?: string; error?: string }>
        import: () => Promise<{ ok: boolean; message: string }>
      }
      privacy: {
        status: () => Promise<PrivacyStatus>
        setup: (pin: string) => Promise<{ ok: boolean; error?: string }>
        unlock: (pin: string) => Promise<{ ok: boolean; error?: string }>
        lock: () => Promise<void>
        changePin: (oldPin: string, newPin: string) => Promise<{ ok: boolean; error?: string }>
        reset: (pin: string) => Promise<{ ok: boolean; error?: string }>
        setPrivateMode: (on: boolean) => Promise<{ ok: boolean; privateMode: boolean; error?: string }>
        favorites: () => Promise<FavoriteItem[]>
        addFavorite: (item: FavoriteItem) => Promise<{ ok: boolean; count: number }>
        removeFavorite: (siteId: string, vodId: string) => Promise<FavoriteItem[]>
        history: () => Promise<HistoryItem[]>
        removeHistory: (siteId: string, vodId: string) => Promise<HistoryItem[]>
        clearHistory: () => Promise<void>
        hiddenSubs: () => Promise<string[]>
        setSubHidden: (id: string, hidden: boolean) => Promise<{ ok: boolean; error?: string }>
      }
      ai: {
        chat: (messages: { role: 'system' | 'user' | 'assistant'; content: string }[]) => Promise<{
          ok: boolean
          content?: string
          error?: string
        }>
        resolvePicks: (content: string) => Promise<AiChatMessage['picks']>
        systemPrompt: () => string
      }
      nas: {
        config: () => Promise<{
          type: 'jellyfin' | 'emby' | 'plex' | 'webdav'
          url: string
          username: string
          password: string
          token: string
        }>
        setConfig: (patch: {
          type?: 'jellyfin' | 'emby' | 'plex' | 'webdav'
          url?: string
          username?: string
          password?: string
          token?: string
        }) => Promise<{
          type: 'jellyfin' | 'emby' | 'plex' | 'webdav'
          url: string
          username: string
          password: string
          token: string
        }>
        test: (cfg?: {
          type: 'jellyfin' | 'emby' | 'plex' | 'webdav'
          url: string
          username: string
          password: string
          token: string
        }) => Promise<{ ok: boolean; message: string }>
        list: (
          path: string,
          cfg?: {
            type: 'jellyfin' | 'emby' | 'plex' | 'webdav'
            url: string
            username: string
            password: string
            token: string
          }
        ) => Promise<NasEntry[]>
      }
      diagnostics: {
        siteHealth: () => Promise<SiteHealth[]>
        cacheInfo: () => Promise<{ keys: number; bytes: number; images: number }>
        clearCaches: () => Promise<{ clearedKeys: number; clearedImages: number; message: string }>
        crashList: () => Promise<{ at: number; msg: string; stack?: string }[]>
        crashClear: () => Promise<void>
        crashExport: () => Promise<{ ok: boolean; name?: string; error?: string }>
        releases: () => Promise<ReleaseItem[]>
      }
      lan: {
        start: (items: { name: string; path: string }[]) => Promise<{
          ok: boolean
          ip?: string
          port?: number
          code?: string
          url?: string
          count?: number
          error?: string
        }>
        stop: () => Promise<void>
        status: () => Promise<{
          ok: boolean
          ip?: string
          port?: number
          code?: string
          url?: string
          count?: number
        }>
      }
      media: {
        set: (o: {
          title: string
          subtitle: string
          playing: boolean
          hasNext: boolean
          hasPrev: boolean
          autoPip?: boolean
        }) => Promise<void>
        clear: () => Promise<void>
        pip: (width?: number, height?: number) => Promise<boolean>
        setBackgroundPlay?: (enabled: boolean) => Promise<void>
        background?: () => Promise<boolean>
        getScreenBrightness?: () => Promise<number | null>
        setScreenBrightness?: (value: number) => Promise<void>
        resetScreenBrightness?: () => Promise<void>
      }
      win: {
        min: () => Promise<void>
        max: () => Promise<void>
        close: () => Promise<void>
        state: () => Promise<{ maximized: boolean; fullScreen: boolean; pinned: boolean }>
        mini: () => Promise<boolean>
        pin: () => Promise<boolean>
        onMini: (fn: (mini: boolean) => void) => () => void
        answerClose: (action: 'exit' | 'tray', remember: boolean) => Promise<void>
        onCloseRequest: (fn: () => void) => () => void
        onState: (fn: (s: { maximized: boolean; fullScreen: boolean; pinned: boolean }) => void) => () => void
        /** 鼠标侧键：上侧键 back、下侧键 forward */
        onMouseNav: (fn: (dir: 'back' | 'forward') => void) => () => void
      }
    }
  }
}

export {}


