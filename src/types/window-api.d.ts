import type {
  ActorInfo,
  AppInfo,
  AppSettings,
  Credit,
  DanmakuHit,
  DanmakuResult,
  DoubanComment,
  DoubanInterestPage,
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
      /** 豆瓣「看过 / 想看」：status=done 看过，wish 想看；force 跳过缓存 */
      doubanInterests: (status: 'done' | 'wish', force?: boolean) => Promise<DoubanInterestPage>
      subs: {
        list: () => Promise<Subscription[]>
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
        epIndex: number
      ) => Promise<DanmakuResult>
      danmakuForget: (name: string) => Promise<boolean>
      /** 平板端：弹幕服务地址（PC 的局域网 9322） */
      danmakuBase: () => string
      danmakuSetBase: (v: string) => void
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
