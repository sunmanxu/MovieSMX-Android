/**
 * 片源可达性排序。
 *
 * 各采集站的播放 CDN 会按出口 IP / 区域做限制：同一部片，甲站 403、乙站秒开。
 * 2026-12 在家庭宽带（平板直连）实测过一轮，把能直连的站排到最前，
 * 已知被墙的排到最后 —— 这样首页、搜索聚合、自动换源都会优先挑能播的站。
 *
 * 名单随时会变，所以只用来「排先后」，不用来「过滤」：没见过的站留在中间照常参与。
 */

/** 实测 m3u8 与分片都能拉下来的站 */
const OK_HOSTS = [
  'hongniuzy2.com', // 红牛资源
  'rycjapi.com', // 如意资源
  'jyzyapi.com', // 金鹰资源
  'mdzyapi.com', // 魔都资源
  'apibdzy.com', // 百度采集
  'zuidapi.com', // 最大资源
  'suoniapi.com', // 索尼资源
  'sdzyapi.com' // 闪电资源
]

/** 实测播放地址 403 / 连接被重置的站 */
const BAD_HOSTS = [
  'ffzyapi.com', // 非凡资源
  'lziapi.com', // 量子资源
  'dyttzyapi.com', // 电影天堂
  'guangsuapi.com', // 光速资源
  'subocaiji.com', // 素博资源
  'bfzyapi.com', // 暴风资源
  'wujinapi.me', // 无尽资源
  'jszyapi.com', // 极速资源
  'hhzyapi.com', // 火狐资源
  'huyaapi.com' // 虎牙资源
]

function hostOf(api: string): string {
  try {
    return new URL(api).hostname.toLowerCase()
  } catch {
    return api.toLowerCase()
  }
}

function match(host: string, list: string[]): boolean {
  return list.some((h) => host === h || host.endsWith(`.${h}`) || host.includes(h))
}

/** 0 = 能播，1 = 未知，2 = 大概率播不了 */
export function rankOf(api: string): number {
  const host = hostOf(api)
  if (match(host, OK_HOSTS)) return 0
  if (match(host, BAD_HOSTS)) return 2
  return 1
}

/** 按可达性稳定排序（不改原数组） */
export function byRank<T extends { api: string }>(list: T[]): T[] {
  return [...list].sort((a, b) => rankOf(a.api) - rankOf(b.api))
}
