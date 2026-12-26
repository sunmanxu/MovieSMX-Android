import type { Vod } from '@shared/types'
import { ipTagOf } from '@shared/ipdb'

/**
 * 打进包里的漫威 / DC 完整片池（与 PC 端 build/ipcache.json 对齐）。
 *
 * 数据源：public/ipcache.json
 * - 漫威 140 部 / DC 115 部，共 255 部
 * - 全部带精确上映日期 date 与宇宙归属 universe
 * - 封面已全量落到 public/ipcovers/（255 张），断网也能看
 *
 * 内置卡片的 siteId 统一是 'ipstatic'，点击时走站内搜索再进详情，
 * 这样用户禁用了某个采集源也不会点到不存在的站点。
 */

type Owner = 'marvel' | 'dc'

interface IpCache {
  marvel?: { items?: Vod[] }
  dc?: { items?: Vod[] }
}

let cache: IpCache | null | undefined
let manifest: Record<string, string> | null | undefined

async function load(): Promise<IpCache | null> {
  if (cache !== undefined) return cache
  try {
    const r = await fetch('/ipcache.json', { cache: 'force-cache' })
    cache = r.ok ? ((await r.json()) as IpCache) : null
  } catch {
    cache = null
  }
  return cache
}

async function loadManifest(): Promise<Record<string, string> | null> {
  if (manifest !== undefined) return manifest
  try {
    const r = await fetch('/ipcovers/manifest.json', { cache: 'force-cache' })
    manifest = r.ok ? ((await r.json()) as Record<string, string>) : null
  } catch {
    manifest = null
  }
  return manifest
}

function sha1Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text)
  if (!globalThis.crypto?.subtle) return Promise.resolve('')
  return crypto.subtle.digest('SHA-1', bytes).then((buf) =>
    [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
  )
}

/** 原始封面 URL → 随包本地封面路径；没收录返回空串 */
async function localCover(url: string): Promise<string> {
  if (!url || url.startsWith('/ipcovers/')) return url || ''
  if (!/^https?:\/\//i.test(url)) return ''
  const map = await loadManifest()
  if (!map) return ''
  const hash = await sha1Hex(url)
  const ext = hash ? map[hash] : ''
  return ext ? `/ipcovers/${hash}.${ext}` : ''
}

/** 内置片单（按厂牌过滤），保留规则表里的 date / universe / kind 等全部字段 */
export async function staticIpPool(owner: Owner): Promise<Vod[]> {
  const data = await load()
  const list = data?.[owner]?.items ?? []
  return Promise.all(
    list.map(async (v, i) => {
      const s = (x: unknown): string => (x == null ? '' : String(x))
      const pic = await localCover(String(v.pic ?? ''))
      const year = s(v.year)
      const typeName = s(v.typeName)
      // 随包快照里的 ip 标签是旧规则生成的；读进来时按最新规则重打一遍，
      // 这样时间线分支/顺序和年度补丁都能立刻生效。
      const fresh = ipTagOf(s(v.name), year, typeName)
      const ownerOk = fresh && fresh.owner === owner
      return {
        ...v,
        siteId: 'ipstatic',
        siteName: '内置片单',
        vodId: `st-${owner}-${i}`,
        name: s(v.name),
        sub: s(v.sub),
        pic: pic || s(v.pic),
        year,
        remarks: s(v.remarks),
        area: s(v.area),
        lang: s(v.lang),
        actor: s(v.actor),
        director: s(v.director),
        content: s(v.content),
        score: s(v.score),
        typeName,
        ip: ownerOk ? { ...v.ip, ...fresh } : v.ip
      }
    })
  )
}