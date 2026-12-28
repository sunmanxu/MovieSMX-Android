/**
 * 页面按需加载的统一定义：路由真正进入时才 import，侧栏点按 / 空闲时可提前预热同一份模块。
 * 动态 import 失败不缓存，下次点按或再次进入还能重试。
 */

export const PAGE_LOADERS = {
  ai: () => import('@/pages/Ai').then((m) => ({ default: m.Ai })),
  bangumi: () => import('@/pages/Bangumi').then((m) => ({ default: m.Bangumi })),
  continue: () => import('@/pages/Continue').then((m) => ({ default: m.Continue })),
  detail: () => import('@/pages/Detail').then((m) => ({ default: m.Detail })),
  direct: () => import('@/pages/DirectPlayer').then((m) => ({ default: m.DirectPlayer })),
  douban: () => import('@/pages/Douban').then((m) => ({ default: m.Douban })),
  downloads: () => import('@/pages/Downloads').then((m) => ({ default: m.Downloads })),
  libraryHome: () => import('@/pages/LibraryHome').then((m) => ({ default: m.LibraryHome })),
  live: () => import('@/pages/Live').then((m) => ({ default: m.Live })),
  local: () => import('@/pages/Local').then((m) => ({ default: m.Local })),
  nas: () => import('@/pages/Nas').then((m) => ({ default: m.Nas })),
  player: () => import('@/pages/Player').then((m) => ({ default: m.Player })),
  privacy: () => import('@/pages/Privacy').then((m) => ({ default: m.Privacy })),
  search: () => import('@/pages/Search').then((m) => ({ default: m.Search })),
  settings: () => import('@/pages/Settings').then((m) => ({ default: m.Settings }))
} as const

export type PageKey = keyof typeof PAGE_LOADERS

/** React.lazy 和预热共用同一套 loader */
export function loadPage<K extends PageKey>(key: K): (typeof PAGE_LOADERS)[K] {
  return PAGE_LOADERS[key]
}

const ROUTE_KEYS: Record<string, PageKey> = {
  '/ai': 'ai',
  '/bangumi': 'bangumi',
  '/continue': 'continue',
  '/direct': 'direct',
  '/douban': 'douban',
  '/downloads': 'downloads',
  '/library': 'libraryHome',
  '/live': 'live',
  '/local': 'local',
  '/nas': 'nas',
  '/privacy': 'privacy',
  '/search': 'search',
  '/settings': 'settings'
}

const prefetched = new Set<PageKey>()

/** 侧栏点按或空闲预热：只提前拿 JS 模块，不改变当前页面 */
export function prefetchPage(to: string): void {
  const key = ROUTE_KEYS[to.split('?')[0]?.split('#')[0] ?? to]
  if (!key || prefetched.has(key)) return
  prefetched.add(key)
  void loadPage(key)().catch(() => {
    prefetched.delete(key)
  })
}