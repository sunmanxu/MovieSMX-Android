import type { Episode, PlayLine, Site, Vod, VodDetail } from '@shared/types'
import { fetchText, normalizePicUrl, toVod, type RawVod } from './cms'
import { callRuntime } from './runtime'

/**
 * TVBox 网页规则站（type: 1 + rules 字段）。
 * HTML 解析复用内置 Node 运行时的轻量 DOM（避免再打包一份 cheerio），
 * 网络请求仍走原生 HTTP，支持站点自定义 header。
 */

export interface HtmlRules {
  list?: string
  name?: string
  link?: string
  pic?: string
  remarks?: string
  search?: string
  detailName?: string
  detailContent?: string
  playList?: string
  playItem?: string
}

export function normalizeHtmlRules(raw: unknown): HtmlRules | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const pick = (...keys: string[]): string | undefined => {
    for (const k of keys) {
      const v = r[k]
      if (typeof v === 'string' && v.trim()) return v.trim()
    }
    return undefined
  }
  const rules: HtmlRules = {
    list: pick('list', 'vodList', 'listRule'),
    name: pick('name', 'vodName', 'title'),
    link: pick('link', 'vodLink', 'href'),
    pic: pick('pic', 'vodPic', 'image'),
    remarks: pick('remarks', 'vodRemarks', 'note'),
    search: pick('search', 'searchUrl'),
    detailName: pick('detailName'),
    detailContent: pick('detailContent', 'content'),
    playList: pick('playList', 'playFrom'),
    playItem: pick('playItem', 'playUrl')
  }
  const cleaned = Object.fromEntries(Object.entries(rules).filter(([, v]) => typeof v === 'string' && v))
  return Object.keys(cleaned).length ? (cleaned as HtmlRules) : undefined
}

function rulesOf(site: Site): HtmlRules {
  if (!site.rules) return {}
  try {
    return (JSON.parse(site.rules) as HtmlRules) || {}
  } catch {
    return {}
  }
}

function headersOf(site: Site): Record<string, string> | undefined {
  if (!site.header) return undefined
  try {
    const parsed = JSON.parse(site.header) as Record<string, unknown>
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && v) out[k] = v
    }
    return Object.keys(out).length ? out : undefined
  } catch {
    return undefined
  }
}

function absolutize(url: string, base: string): string {
  const value = String(url ?? '').trim()
  if (!value) return ''
  if (/^https?:\/\//i.test(value)) return value
  if (/^data:/i.test(value)) return value
  if (value.startsWith('//')) return `https:${value}`
  try {
    return new URL(value, base).toString()
  } catch {
    return value
  }
}

function searchUrlOf(site: Site, wd: string): string {
  const rules = rulesOf(site)
  const template = (rules.search || site.api || '').trim()
  if (!/^https?:\/\//i.test(template)) throw new Error('网页规则站需要一个 http(s) 搜索地址')
  return template.replace(/\{(wd|kw|key|keyword)\}/gi, encodeURIComponent(wd))
}

interface HtmlListResult {
  list: RawVod[]
}

interface HtmlDetailResult {
  name?: string
  content?: string
  pic?: string
  lines?: { name: string; episodes: Episode[] }[]
}

export async function htmlSearch(site: Site, wd: string, timeout = 12000): Promise<Vod[]> {
  const target = searchUrlOf(site, wd)
  const headers = headersOf(site)
  const text = await fetchText(target, undefined, timeout, 1, headers)
  const res = await callRuntime<HtmlListResult>('html/parse', { mode: 'list', html: text, rules: rulesOf(site), base: target }, 15000)
  const out: Vod[] = []
  for (const raw of res?.list ?? []) {
    if (!raw.vod_name) continue
    const v = toVod(raw, site.id, site.name)
    if (v.pic) v.pic = normalizePicUrl(v.pic) || v.pic
    out.push(v)
  }
  return out
}

export async function htmlDetail(site: Site, vodId: string): Promise<VodDetail | null> {
  if (!/^https?:\/\//i.test(vodId)) throw new Error('该网页规则站没有解析出可用的详情页地址')
  const headers = headersOf(site)
  const text = await fetchText(vodId, undefined, 15000, 1, headers)
  const res = await callRuntime<HtmlDetailResult>(
    'html/parse',
    { mode: 'detail', html: text, rules: rulesOf(site), base: vodId },
    15000
  )
  const lines: PlayLine[] = (res?.lines ?? []).map((l) => ({
    name: l.name || '默认线路',
    episodes: l.episodes.map((ep) => ({
      name: ep.name,
      url: absolutize(ep.url, vodId)
    }))
  }))
  if (!res?.name && !lines.length) throw new Error('详情页没有解析出内容，规则可能已失效')
  const raw: RawVod = {
    vod_id: vodId,
    vod_name: res?.name || vodId,
    vod_pic: res?.pic || '',
    vod_content: res?.content || ''
  }
  const base = toVod(raw, site.id, site.name)
  if (base.pic) base.pic = normalizePicUrl(base.pic) || base.pic
  return { ...base, lines }
}

export async function probeHtmlSite(site: Site, timeout = 8000): Promise<{ ok: boolean; ms: number; error?: string }> {
  const t0 = Date.now()
  try {
    const target = searchUrlOf(site, '测试')
    const headers = headersOf(site)
    const text = await fetchText(target, undefined, timeout, 1, headers)
    const ms = Date.now() - t0
    if (text.length < 50) return { ok: false, ms, error: '页面内容过短，可能被拦截' }
    const rules = rulesOf(site)
    if (rules.list) {
      const res = await callRuntime<{ count?: number }>(
        'html/parse',
        { mode: 'probe', html: text, rules, base: target },
        8000
      )
      if (!res?.count) return { ok: false, ms, error: '列表选择器没有匹配到节点，规则可能失效' }
    }
    return { ok: true, ms }
  } catch (err) {
    return { ok: false, ms: Date.now() - t0, error: (err as Error).message || '网页规则站连接失败' }
  }
}