import type { CatKey } from './types'

export type RankingSource = 'douban' | 'bangumi' | 'anilist' | 'bilibili'
export type RankingTone = 'blue' | 'violet' | 'amber' | 'rose' | 'teal' | 'green'

export interface RankingEntry {
  /** 数据源里的原始名次，从 1 开始，不重新排序 */
  rank: number
  title: string
  originalTitle?: string
  aliases?: string[]
  year?: string
  /** 豆瓣 / Bangumi 为 10 分制，AniList 为百分制 */
  score?: number
  cover?: string
  /** 国家、类型、频道等辅助信息 */
  subtitle?: string
  /** 数据源标注的地区（豆瓣 card_subtitle 第二段 / 站内 area） */
  area?: string
  url?: string
}

export interface RankingChart {
  id: string
  title: string
  subtitle: string
  source: RankingSource
  sourceLabel: string
  updatedAt: number
  items: RankingEntry[]
  /** 网络失败时返回的旧缓存 */
  stale?: boolean
  /** 仅 Bangumi 在无网络兜底时使用随包快照 */
  seeded?: boolean
}

export interface RankingDef {
  id: string
  cat: CatKey
  title: string
  sub: string
  tone: RankingTone
  source: RankingSource
  sourceLabel: string
}

/** 各分类页的大卡片榜单：一源一卡，顺序与 PC 端最新方案一致 */
export const RANKING_DEFS: RankingDef[] = [
  /* ---------------- 电影：国内 → 海外 → 高分 ---------------- */
  {
    id: 'douban_movie_cn',
    cat: 'movie',
    title: '国内热门电影',
    sub: '华语热门 · 豆瓣',
    tone: 'rose',
    source: 'douban',
    sourceLabel: '豆瓣'
  },
  {
    id: 'douban_movie_global',
    cat: 'movie',
    title: '海外热门电影',
    sub: '海外热门 · 豆瓣',
    tone: 'teal',
    source: 'douban',
    sourceLabel: '豆瓣'
  },
  {
    id: 'douban_movie_top250',
    cat: 'movie',
    title: '高分电影',
    sub: '豆瓣电影 Top250',
    tone: 'amber',
    source: 'douban',
    sourceLabel: '豆瓣'
  },

  /* ---------------- 剧集：国内 → 海外 → 高分 ---------------- */
  {
    id: 'douban_tv_cn',
    cat: 'tv',
    title: '国内热门剧集',
    sub: '国产 / 华语热播 · 豆瓣',
    tone: 'teal',
    source: 'douban',
    sourceLabel: '豆瓣'
  },
  {
    id: 'douban_tv_global',
    cat: 'tv',
    title: '海外热门剧集',
    sub: '海外热播 · 豆瓣',
    tone: 'amber',
    source: 'douban',
    sourceLabel: '豆瓣'
  },
  {
    id: 'douban_tv_high',
    cat: 'tv',
    title: '高分剧集',
    sub: '华语 / 全球口碑榜 · 豆瓣',
    tone: 'rose',
    source: 'douban',
    sourceLabel: '豆瓣'
  },

  /* ---------------- 综艺：国内 → 海外 → 高分 ---------------- */
  {
    id: 'douban_show_cn',
    cat: 'show',
    title: '国内热播综艺',
    sub: '国产热播 · 豆瓣',
    tone: 'rose',
    source: 'douban',
    sourceLabel: '豆瓣'
  },
  {
    id: 'douban_show_global',
    cat: 'show',
    title: '海外热门综艺',
    sub: '海外热门 · 豆瓣',
    tone: 'violet',
    source: 'douban',
    sourceLabel: '豆瓣'
  },
  {
    id: 'douban_show_high',
    cat: 'show',
    title: '高分综艺',
    sub: '口碑综艺 · 豆瓣',
    tone: 'teal',
    source: 'douban',
    sourceLabel: '豆瓣'
  },

  /* ---------------- 纪录片：国产 → 海外 → 高分 ---------------- */
  {
    id: 'douban_doc_cn',
    cat: 'doc',
    title: '国产纪录片',
    sub: '国产精选 · 豆瓣',
    tone: 'teal',
    source: 'douban',
    sourceLabel: '豆瓣'
  },
  {
    id: 'douban_doc_global',
    cat: 'doc',
    title: '海外纪录片',
    sub: '海外精选 · 豆瓣',
    tone: 'blue',
    source: 'douban',
    sourceLabel: '豆瓣'
  },
  {
    id: 'douban_doc_high',
    cat: 'doc',
    title: '高分纪录片',
    sub: '口碑纪录片 · 豆瓣',
    tone: 'amber',
    source: 'douban',
    sourceLabel: '豆瓣'
  },

  /* ---------------- 动漫：Bangumi 热门排行 → AniList → 当季新番 → 国内热门动漫 ---------------- */
  {
    id: 'bangumi_anime_recent',
    cat: 'anime',
    title: 'Bangumi 热门排行',
    sub: '近一年热度 · 番剧榜',
    tone: 'amber',
    source: 'bangumi',
    sourceLabel: 'Bangumi 排行'
  },
  {
    id: 'anilist_anime_trending',
    cat: 'anime',
    title: 'AniList 当季热门',
    sub: 'AniList 当前趋势动画',
    tone: 'violet',
    source: 'anilist',
    sourceLabel: 'AniList'
  },
  {
    id: 'bangumi_anime_season',
    cat: 'anime',
    title: '当季新番',
    sub: '本季放送 · Bangumi 每日放送',
    tone: 'teal',
    source: 'bangumi',
    sourceLabel: 'Bangumi 每日放送'
  },
  {
    id: 'bili_anime_domestic',
    cat: 'anime',
    title: '国内热门动漫',
    sub: '国创热门 · B站国创榜',
    tone: 'rose',
    source: 'bilibili',
    sourceLabel: 'B站国创'
  }
]

export function rankingDefsForCat(cat: CatKey): RankingDef[] {
  return RANKING_DEFS.filter((d) => d.cat === cat)
}

export function rankingDefById(id: string): RankingDef | undefined {
  return RANKING_DEFS.find((d) => d.id === id)
}