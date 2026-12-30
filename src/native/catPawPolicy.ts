import type { Site, Subscription } from '@shared/types'

/**
 * 内置猫源（工程版）里固定关闭的 B 站短视频/课堂类子源。
 * 只按猫源 spider 路径/名称命中；哔哩|影视（spider/biliys）不在名单内，保持原状态。
 */
const BLOCKED_SPIDER_PATHS = new Set([
  '小学课堂',
  '初中课堂',
  '高中教育',
  '少儿教育',
  'bilibili',
  'bilixiqu',
  'biliych'
])

const BLOCKED_NAMES = new Set([
  '小学|课堂',
  '初中|课堂',
  '高中|课堂',
  '少儿|教育',
  '哔哩|合集',
  '哔哩|戏曲',
  '哔哩|歌曲'
])

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

function spiderPathOf(api: string): string {
  const m = /^catpaw:\/\/[a-z0-9]+\/spider\/([^/?#]+)/i.exec(String(api || '').trim())
  return m ? safeDecode(m[1]) : ''
}

export function isBlockedCatPawSite(site: Pick<Site, 'api' | 'name'>): boolean {
  const api = String(site.api || '').trim()
  if (!/^catpaw:\/\//i.test(api)) return false
  if (BLOCKED_SPIDER_PATHS.has(spiderPathOf(api))) return true
  return BLOCKED_NAMES.has(String(site.name || '').trim())
}

export function normalizeBlockedCatPawSub(sub: Subscription): Subscription {
  const sites = sub.sites ?? []
  let changed = false
  const nextSites = sites.map((site) => {
    if (!isBlockedCatPawSite(site) || site.enabled === false) return site
    changed = true
    return { ...site, enabled: false }
  })
  return changed ? { ...sub, sites: nextSites } : sub
}

export function normalizeBlockedCatPawSubs(subs: Subscription[]): Subscription[] {
  let changed = false
  const next = (subs || []).map((sub) => {
    const normalized = normalizeBlockedCatPawSub(sub)
    if (normalized !== sub) changed = true
    return normalized
  })
  return changed ? next : subs
}

/** 这些子源的 siteId 集合，用来过滤旧的首页缓存条目 */
export function blockedCatPawSiteIds(subs: Subscription[]): Set<string> {
  const ids = new Set<string>()
  for (const sub of subs || []) {
    for (const site of sub.sites ?? []) {
      if (isBlockedCatPawSite(site)) ids.add(site.id)
    }
  }
  return ids
}