import type { Episode, PlayLine, Vod, VodDetail } from '@shared/types'
import { httpText } from './http'

/**
 * 苹果CMS v10 的公开 JSON 接口（provide/vod）。
 * 桌面版原样移植：只把 Node 的 fetch 换成走原生通道的 httpText。
 */

/** 兼容桌面版 fetchText 的签名（url, referer, timeout, retries, headers） */
export function fetchText(
  url: string,
  referer?: string,
  timeout = 12000,
  retries = 1,
  headers?: Record<string, string>
): Promise<string> {
  return httpText(url, { referer, timeout, retries, ...(headers ? { headers } : {}) })
}

/** 接口地址可能带不带 query、以 / 结尾不带，这里统一拼参数 */
export function buildApiUrl(api: string, params: Record<string, string | number | undefined>): string {
  const u = new URL(api.trim())
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === '') continue
    u.searchParams.set(k, String(v))
  }
  return u.toString()
}

export interface RawVod {
  vod_id?: number | string
  vod_name?: string
  vod_sub?: string
  vod_pic?: string
  vod_remarks?: string
  vod_year?: string
  vod_area?: string
  vod_lang?: string
  vod_actor?: string
  vod_director?: string
  vod_content?: string
  vod_score?: string | number
  type_name?: string
  vod_play_from?: string
  vod_play_url?: string
}

export function normalizePicUrl(raw?: string): string {
  const text = String(raw ?? '').trim()
  if (!text) return ''
  const m = text.match(/(?:https?:)?\/\/[^\s"',|#$]+/i)
  if (!m) return ''
  const url = m[0]
  const out = url.startsWith('//') ? `https:${url}` : url
  return /^https?:\/\//i.test(out) ? out : ''
}

function stripTags(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .trim()
}

/** 把 vod_play_from / vod_play_url 拆成线路 + 集 */
export function parsePlayUrl(from: string | undefined, playUrl: string | undefined): PlayLine[] {
  if (!playUrl) return []
  const froms = (from ?? '').split('$$$')
  const groups = playUrl.split('$$$')
  return groups
    .map((group, gi): PlayLine => {
      const episodes: Episode[] = []
      for (const seg of group.split('#')) {
        if (!seg.trim()) continue
        const idx = seg.indexOf('$')
        if (idx < 0) {
          episodes.push({ name: `第 ${episodes.length + 1} 集`, url: seg.trim() })
          continue
        }
        const name = seg.slice(0, idx).trim() || `第 ${episodes.length + 1} 集`
        const url = seg.slice(idx + 1).trim()
        if (url) episodes.push({ name, url })
      }
      const label = (froms[gi] ?? '').trim()
      return { name: label || `线路${gi + 1}`, episodes }
    })
    .filter((line) => line.episodes.length > 0)
}

export function toVod(raw: RawVod, siteId: string, siteName: string): Vod {
  return {
    siteId,
    siteName,
    vodId: String(raw.vod_id ?? ''),
    name: (raw.vod_name ?? '').trim(),
    sub: stripTags(raw.vod_sub ?? '').replace(/\s+/g, ' ').slice(0, 300),
    pic: raw.vod_pic ?? '',
    remarks: raw.vod_remarks ?? '',
    year: raw.vod_year ?? '',
    area: raw.vod_area ?? '',
    lang: raw.vod_lang ?? '',
    actor: raw.vod_actor ?? '',
    director: raw.vod_director ?? '',
    content: stripTags(raw.vod_content ?? ''),
    score: raw.vod_score ? String(raw.vod_score) : '',
    typeName: raw.type_name ?? ''
  }
}

interface RawClass {
  type_id?: number | string
  type_pid?: number | string
  type_name?: string
}

interface ApiPayload {
  list?: RawVod[]
  class?: RawClass[]
  total?: number
  msg?: string
}

function decodeXmlText(input: string): string {
  return String(input ?? '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .trim()
}

function xmlTagText(block: string, tag: string): string {
  const m = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i'))
  return m ? decodeXmlText(m[1]) : ''
}

function xmlAttr(attrs: string, name: string): string {
  const m = attrs.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))
  return m ? decodeXmlText(m[1] ?? m[2] ?? m[3] ?? '') : ''
}

/** 苹果 CMS 的 XML 接口（provide/vod/at/xml）：<rss><list><video>...</video></list><class><ty>...</ty></class></rss> */
export function looksLikeMaccmsXml(text: string): boolean {
  const t = String(text ?? '').replace(/^\uFEFF/, '').trim()
  if (!t.startsWith('<')) return false
  // 空搜索结果只有 <rss><list .../></rss>，没有 <video>/<class>，也要认出来
  if (/<rss\b/i.test(t) && /<list\b/i.test(t)) return true
  return /<list\b/i.test(t) && /<video\b|<class\b|<ty\b/i.test(t)
}

function parseMaccmsXmlPayload(text: string): ApiPayload {
  const list: RawVod[] = []
  const videoRe = /<video\b[^>]*>([\s\S]*?)<\/video>/gi
  let vm: RegExpExecArray | null
  while ((vm = videoRe.exec(text))) {
    const block = vm[1] ?? ''
    const id = xmlTagText(block, 'id')
    const name = xmlTagText(block, 'name')
    if (!id || !name) continue
    const froms: string[] = []
    const urls: string[] = []
    const ddRe = /<dd\b([^>]*)>([\s\S]*?)<\/dd>/gi
    let dm: RegExpExecArray | null
    while ((dm = ddRe.exec(block))) {
      const urlText = decodeXmlText(dm[2] ?? '')
      if (!urlText) continue
      froms.push(xmlAttr(dm[1] ?? '', 'flag') || `线路${froms.length + 1}`)
      urls.push(urlText)
    }
    list.push({
      vod_id: id,
      vod_name: name,
      vod_sub: xmlTagText(block, 'subname'),
      vod_pic: xmlTagText(block, 'pic'),
      vod_remarks: xmlTagText(block, 'note'),
      vod_year: xmlTagText(block, 'year'),
      vod_area: xmlTagText(block, 'area'),
      vod_lang: xmlTagText(block, 'lang'),
      vod_actor: xmlTagText(block, 'actor'),
      vod_director: xmlTagText(block, 'director'),
      vod_content: xmlTagText(block, 'des'),
      type_name: xmlTagText(block, 'type'),
      ...(froms.length ? { vod_play_from: froms.join('$$$'), vod_play_url: urls.join('$$$') } : {})
    })
  }
  const classes: RawClass[] = []
  const tyRe = /<ty\b([^>]*)>([\s\S]*?)<\/ty>/gi
  let tm: RegExpExecArray | null
  while ((tm = tyRe.exec(text))) {
    const id = xmlAttr(tm[1] ?? '', 'id')
    const name = decodeXmlText(tm[2] ?? '')
    if (id && name) classes.push({ type_id: id, type_pid: '0', type_name: name })
  }
  return { list, class: classes }
}

/** 同一个接口可能是 JSON 也可能是 XML，按响应内容自动分流；空 XML 列表返回空数组而不是报错 */
export function parseApiPayload(text: string): ApiPayload {
  const clean = String(text ?? '').replace(/^\uFEFF/, '').trim()
  if (!clean) return { list: [], class: [] }
  if (looksLikeMaccmsXml(clean)) return parseMaccmsXmlPayload(clean)
  return JSON.parse(clean) as ApiPayload
}

/** 站点自己的分类表（苹果CMS 的 class 数组） */
export async function listClasses(
  site: { id: string; name: string; api: string }
): Promise<{ id: string; pid: string; name: string }[]> {
  const url = buildApiUrl(site.api, { ac: 'list' })
  const text = await fetchText(url, undefined, 5000)
  const json = parseApiPayload(text)
  return (json.class ?? [])
    .map((c) => ({
      id: String(c.type_id ?? ''),
      pid: String(c.type_pid ?? '0'),
      name: (c.type_name ?? '').trim()
    }))
    .filter((c) => c.id && c.name)
}

/** 搜索一个站点：detail 与 videolist 两个参数并行发，谁先拿到结果用谁 */
export async function searchSite(
  site: { id: string; name: string; api: string },
  wd: string,
  timeout = 7000,
  retries = 1
): Promise<Vod[]> {
  const one = async (ac: string): Promise<Vod[]> => {
    const url = buildApiUrl(site.api, { ac, wd })
    const text = await fetchText(url, undefined, timeout, retries)
    const json = parseApiPayload(text)
    return (json.list ?? [])
      .map((r) => toVod(r, site.id, site.name))
      .filter((v) => v.name && v.vodId)
  }
  // 不等两个参数都回来：哪个先返回非空结果就立刻用哪个，慢的那个不再拖时间
  return new Promise<Vod[]>((resolve) => {
    let pending = 2
    let done = false
    const settle = (list: Vod[]) => {
      if (done) return
      if (list.length) {
        done = true
        resolve(list)
        return
      }
      pending -= 1
      if (pending <= 0) resolve([])
    }
    const fail = () => {
      if (done) return
      pending -= 1
      if (pending <= 0) resolve([])
    }
    one('detail').then(settle, fail)
    one('videolist').then(settle, fail)
  })
}

/**
 * 精选好片用的轻量搜索：只打 videolist 一个接口，避免 detail + videolist 双请求把并发翻倍。
 * 超时放宽到 4.5s（平板网络首次请求会比桌面慢一截），不重试。
 */
export async function searchSiteFast(
  site: { id: string; name: string; api: string },
  wd: string,
  timeout = 4500
): Promise<Vod[]> {
  const url = buildApiUrl(site.api, { ac: 'videolist', wd })
  const text = await fetchText(url, undefined, timeout, 0)
  const json = parseApiPayload(text)
  return (json.list ?? [])
    .map((r) => toVod(r, site.id, site.name))
    .filter((v) => v.name && v.vodId)
}

/** 拉一个站点的最近更新 */
export async function listSite(
  site: { id: string; name: string; api: string },
  page = 1,
  typeId?: number | string,
  timeout = 12000
): Promise<Vod[]> {
  const url = buildApiUrl(site.api, { ac: 'detail', pg: page, t: typeId })
  const text = await fetchText(url, undefined, timeout)
  const json = parseApiPayload(text)
  return (json.list ?? [])
    .map((r) => toVod(r, site.id, site.name))
    .filter((v) => v.name && v.vodId)
}

/** 拉详情（含所有线路和集数） */
export async function detailSite(
  site: { id: string; name: string; api: string },
  vodId: string,
  mode: 'detail' | 'videolist' = 'detail'
): Promise<VodDetail | null> {
  const url = buildApiUrl(site.api, { ac: mode, ids: vodId })
  let text: string
  try {
    text = await fetchText(url, undefined, 8000, 0)
  } catch (e) {
    const msg = String((e as Error)?.message ?? '')
    if (/abort|timeout|ETIMEDOUT/i.test(msg)) throw new Error('片源 8 秒没响应，换个片源或稍后再试')
    throw new Error(`片源请求失败：${msg || '网络异常'}`)
  }
  const json = parseApiPayload(text)
  const raw = (json.list ?? [])[0]
  if (!raw) return null
  return {
    ...toVod(raw, site.id, site.name),
    lines: parsePlayUrl(raw.vod_play_from, raw.vod_play_url)
  }
}

