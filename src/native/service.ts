import type {
  CatKey,
  FavoriteItem,
  HistoryGroup,
  HistoryItem,
  HomeSection,
  LiveGroup,
  PlayPayload,
  Site,
  Subscription,
  Vod,
  VodBundle,
  VodDetail
} from '@shared/types'
import { CURATED, curatedRank } from '@shared/curated'
import { detailSite, fetchText, listClasses, listSite, looksLikeMaccmsXml, searchSite, searchSiteFast } from './cms'
import { decodeConfigPayload } from './configDecode'
import { htmlDetail, htmlSearch, normalizeHtmlRules } from './htmlRules'
import { httpPostJson } from './http'
import { clearM3uCache, looksLikeM3u, m3uClasses, m3uDetail, m3uList, m3uSearch, validateM3uText } from './m3u'
import { catPawSites, catPawWebsiteUrl, clearJsCache, prepareCatPawBundle, runtimeClasses, runtimeDetail, runtimeList, runtimePlay, runtimeSearch, type RuntimePlayInfo } from './runtime'
import { warmPythonScriptCache } from './pythonRuntime'
import { loadSubText } from './subtext'
import { catFilterActive, genreTextMatches, isFilterCat, matchCatFilter, normalizeCatFilter, type CatFilter, type FilterCat } from '@shared/catfilter'
import { loadLive } from './live'
import { PRESET_CCTV, PRESET_LIVE, PRESET_SITES } from './preset'
import { byRank, rankOf } from './siteRank'
import { followsStore, getSettings, libStore, newId, subsStore, subTombStore } from './stores'
import { addPrivateFavorite, filterHiddenSubs, isPrivateModeActive, recordPrivateHistory } from './privacy'
import { healthRank, isAutoHidden } from './sourceHealth'
import { histKeyOf, isSyncedSubUrl, notifyLocalProgressChange, subUrlKey } from './progressSync'
import { blockedCatPawSiteIds, isBlockedCatPawSite, normalizeBlockedCatPawSub, normalizeBlockedCatPawSubs } from './catPawPolicy'
import { is4kVod, is4kSourceText } from '@shared/quality'
import { k4RecencyOf } from '@shared/k4'

/* -------------------------------------------------------------- 订阅管理 */

interface TvBoxSite {
  key?: string
  name?: string
  api?: string
  type?: number | string
  kind?: string
  enabled?: boolean
  ext?: unknown
  jar?: string
  spider?: string
  rules?: unknown
  header?: unknown
}

interface TvBoxConfig {
  sites?: TvBoxSite[]
  lives?: ({ name?: string; url?: string } | string)[]
  urls?: unknown
  repos?: unknown
  storeHouse?: unknown
  depots?: unknown
  spider?: unknown
  jar?: unknown
  name?: unknown
  key?: unknown
  api?: unknown
  list?: unknown
  class?: unknown
}

function shortHash(s: string): string {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

function cleanUrlText(s: string): string {
  return s.replace(/^\uFEFF/, '').trim()
}

/** TVBox 配置经常带 // 注释、尾逗号，宽松解析一下，别一上来就判死 */
function parseLooseJson(text: string): unknown {
  const clean = cleanUrlText(text)
  let out = ''
  let inStr = false
  let quote = ''
  let esc = false
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]
    if (inStr) {
      out += ch
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === quote) {
        inStr = false
        quote = ''
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      inStr = true
      quote = ch
      out += ch
      continue
    }
    if (ch === '/' && clean[i + 1] === '/') {
      while (i < clean.length && clean[i] !== '\n') i++
      out += '\n'
      continue
    }
    if (ch === '/' && clean[i + 1] === '*') {
      i += 2
      while (i < clean.length && !(clean[i] === '*' && clean[i + 1] === '/')) i++
      i++
      continue
    }
    out += ch
  }
  out = out.replace(/,\s*([}\]])/g, '$1')
  return JSON.parse(out)
}

function resolveRefUrl(ref: string, base?: string): string {
  const t = ref.trim()
  if (!t) return t
  if (/^https?:\/\//i.test(t)) return t
  if (/^content:\/\//i.test(t)) return t
  if (/^[a-z]:[\\/]/i.test(t)) return t
  // csp_xxx / cat: / drpy: 这类是 TVBox 的规则标识，不是相对路径
  if (/^[a-z][a-z0-9+.-]*:/i.test(t)) return t
  if (!base || !/^https?:\/\//i.test(base)) return t
  if (t.startsWith('//') || t.startsWith('/') || t.startsWith('./') || t.startsWith('../') || /^[^/\s]+(?:[?#]|$)/.test(t)) {
    try {
      return new URL(t, base).toString()
    } catch {
      /* ignore */
    }
  }
  return t
}

/** TVBox 里写相对路径的 api 很常见，按订阅地址补全；csp_/cat:/drpy: 等规则标识保持原样 */
function resolveSiteApi(apiRaw: string, base?: string): string {
  if (!apiRaw) return apiRaw
  if (/^(?:csp_|cat:|drpy|js:|xbpq|catpaw:)/i.test(apiRaw)) return apiRaw
  if (/^[a-z][a-z0-9+.-]*:/i.test(apiRaw) || /^[a-z]:[\\/]/i.test(apiRaw)) return apiRaw
  if (!base || !/^https?:\/\//i.test(base)) return apiRaw
  try {
    return new URL(apiRaw, base).toString()
  } catch {
    return apiRaw
  }
}

/** 解析 TVBox 站点的 ext：支持相对路径、ext 对象里的相对字段，以及 a$$$b 这种多段拼接 */
function extOf(s: TvBoxSite, baseUrl?: string, apiRaw?: string): string | undefined {
  const raw = s.ext
  if (raw === undefined || raw === null || raw === '') return undefined
  if (typeof raw === 'string') {
    let ext = raw
    const isDrpy = /^csp_(?:drpy|hipy)/i.test(apiRaw ?? '') || /drpy/i.test(apiRaw ?? '')
    if (/^\.{1,2}\//.test(ext.trim())) ext = resolveRefUrl(ext, baseUrl)
    else if (isDrpy && !ext.trimStart().startsWith('{') && !/\b(?:function|=>|var |let |const |class )\b/.test(ext)) {
      ext = resolveRefUrl(ext, baseUrl)
    } else if (ext.includes('$$$')) {
      ext = ext
        .split('$$$')
        .map((part) => (/^\.{1,2}\//.test(part.trim()) ? resolveRefUrl(part.trim(), baseUrl) : part))
        .join('$$$')
    }
    return ext
  }
  if (typeof raw === 'object') {
    const copy: Record<string, unknown> = { ...(raw as Record<string, unknown>) }
    for (const field of ['json', 'url', 'rule', 'config', 'commonConfig', 'token', 'ext']) {
      const val = copy[field]
      if (typeof val === 'string' && /^\.{1,2}\//.test(val.trim())) copy[field] = resolveRefUrl(val.trim(), baseUrl)
    }
    return JSON.stringify(copy)
  }
  return String(raw)
}

function absoluteRuntimeUrl(value: string | undefined, base: string): string {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  const m = /^(.*?)(;md5;.*)?$/i.exec(raw)
  const spec = (m?.[1] ?? raw).trim()
  const suffix = m?.[2] ?? ''
  if (/^(https?:|file:)/i.test(spec)) return spec + suffix
  if (!spec) return ''
  try {
    if (/^https?:\/\//i.test(base)) return new URL(spec, base).toString() + suffix
  } catch {
    /* ignore */
  }
  return spec + suffix
}

/** 第三方 TVBox 配置里的站点类型映射到 MovieSMX 的站点类型 */
function siteKindOf(s: TvBoxSite, api: string): Site['kind'] {
  const raw = `${s.kind ?? ''} ${s.type ?? ''} ${api}`.toLowerCase()
  if (raw.includes('bili')) return 'bili'
  if (/bilibili\.com/i.test(api)) return 'bili'
  if (/\.m3u8?(?:[?#]|$)/i.test(api)) return 'm3u'
  if (/\.py(?:[?#]|$)/i.test(api)) return 'python'
  if (/\.m?js(?:[?#]|$)/i.test(api)) return 'drpy'
  return undefined
}

function headerOf(s: TvBoxSite): string | undefined {
  if (!s.header || typeof s.header !== 'object' || Array.isArray(s.header)) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(s.header as Record<string, unknown>)) {
    if (typeof v === 'string' && v.trim()) out[k] = v
  }
  return Object.keys(out).length ? JSON.stringify(out) : undefined
}

function htmlRulesOf(s: TvBoxSite): string | undefined {
  let raw: unknown = s.rules
  if (raw === undefined || raw === null) {
    const ext = s.ext
    if (ext && typeof ext === 'object' && !Array.isArray(ext)) raw = (ext as Record<string, unknown>).rules
  }
  const rules = normalizeHtmlRules(raw)
  return rules ? JSON.stringify(rules) : undefined
}

function scopeHash(s: string): string {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

/** 第三方配置里的站点：补全相对地址、识别 Python / Java Spider / 网页规则，并给 id 加订阅前缀防冲突 */
function toSites(raw: TvBoxSite[] | undefined, stamp: number, baseUrl?: string, rootSpiderRaw?: string): Site[] {
  const out: Site[] = []
  const scope = scopeHash(baseUrl || 'config')
  const usedIds = new Set<string>()
  const rootSpider = rootSpiderRaw ? absoluteRuntimeUrl(String(rootSpiderRaw), baseUrl || '') : ''
  const makeId = (key: string, api: string): string => {
    const base = `${scope}_${key || scopeHash(api)}`
    let id = base
    let n = 2
    while (usedIds.has(id)) id = `${base}_${n++}`
    usedIds.add(id)
    return id
  }
  for (const s of raw ?? []) {
    if (!s || typeof s !== 'object') continue
    const apiRaw = String(s.api ?? '').trim()
    const name = String(s.name ?? s.key ?? '').trim()
    if (!name && !apiRaw) continue
    const key = String(s.key ?? '').trim() || name || apiRaw || `site_${out.length}`
    const apiResolved = resolveSiteApi(apiRaw, baseUrl)
    const ext = extOf(s, baseUrl, apiResolved)
    const header = headerOf(s)
    const rules = htmlRulesOf(s)
    const declaredType = Number(s.type)
    const lower = `${s.kind ?? ''} ${s.type ?? ''} ${apiResolved} ${s.jar ?? ''}`.toLowerCase()
    const jarResolved = s.jar ? absoluteRuntimeUrl(String(s.jar), baseUrl || '') : ''
    const id = makeId(key, apiResolved || apiRaw)
    const siteBase: Site = {
      id,
      name: name || '未命名站点',
      api: apiResolved || apiRaw,
      enabled: s.enabled !== false,
      ...(ext ? { ext } : {}),
      ...(header ? { header } : {}),
      syncedAt: stamp
    }
    const unsupported = (reason: string): void => {
      out.push({ ...siteBase, enabled: false, disabledReason: reason })
    }

    // 0. 网页规则站：type 1 + rules 选择器（也有不带 type 只写 rules 的）
    if (rules && (!apiResolved || /^https?:\/\//i.test(apiResolved))) {
      if (/\{(?:wd|kw|key|keyword)\}/i.test(apiRaw)) {
        out.push({ ...siteBase, api: apiRaw, kind: 'html', rules, ...(baseUrl ? { configUrl: baseUrl } : {}) })
        continue
      }
      out.push({ ...siteBase, kind: 'html', rules, ...(baseUrl ? { configUrl: baseUrl } : {}) })
      continue
    }

    // 1. Python 规则源：远程 .py 脚本交给内置 Chaquopy Python 运行时，脚本首次使用时下载并按哈希缓存
    if (
      /\.py(?:[?#]|$)/i.test(apiRaw) ||
      /\.py(?:[?#]|$)/i.test(apiResolved) ||
      /^py_/i.test(key) ||
      /^py_/i.test(apiRaw)
    ) {
      if (/^https?:\/\//i.test(apiResolved)) {
        out.push({
          ...siteBase,
          api: apiResolved,
          kind: 'python',
          ...(baseUrl ? { configUrl: baseUrl } : {})
        })
      } else {
        unsupported('Python 规则源（缺少可访问的 .py 脚本地址）')
      }
      continue
    }

    // 2. HTTP(S) / content 直连：CMS / M3U / JS（含相对路径补全后的地址）
    if (/^https?:\/\//i.test(apiResolved) || /^content:\/\//i.test(apiResolved)) {
      const kind = siteKindOf(s, apiResolved)
      out.push({ ...siteBase, api: apiResolved, ...(kind ? { kind } : {}) })
      continue
    }

    // 3. csp_*：XBPQ 配置 / drpy JS / CatPaw 服务包 / Java Spider / 其它专用 csp_
    if (/^(?:csp_|cat:|drpy|js:|xbpq)/i.test(apiResolved) || lower.includes('xbpq')) {
      const extStr = ext
      if (lower.includes('xbpq') || lower.includes('xbiu')) {
        out.push({ ...siteBase, api: `xbpq://${encodeURIComponent(key)}`, kind: 'xbpq', ...(extStr ? { ext: extStr } : {}) })
        continue
      }
      if (lower.includes('catpaw') || /cat:node/i.test(apiResolved)) {
        if (extStr && /\.m?js(?:\.md5)?(?:[?#]|$)/i.test(extStr)) {
          out.push({ ...siteBase, api: extStr, kind: 'drpy' })
        } else {
          unsupported('CatPaw/Node 规则源（当前配置没有可直接导入的 JS 入口）')
        }
        continue
      }
      if (lower.includes('drpy') || lower.includes('hipy') || /\.m?js(?:[?#]|$)/i.test(extStr ?? '')) {
        if (extStr && /^https?:\/\//i.test(extStr)) {
          out.push({ ...siteBase, api: extStr, kind: 'drpy' })
        } else {
          unsupported('drpy 规则源（缺少可访问的 JS 脚本地址）')
        }
        continue
      }
      // Java Spider：csp_ 接口 + 根级 spider 或站点级 jar
      if (/^csp_/i.test(apiResolved) && (rootSpider || jarResolved || s.jar)) {
        out.push({
          ...siteBase,
          api: apiResolved,
          kind: 'jar',
          runtimeKey: key,
          spider: rootSpider || jarResolved,
          ...(jarResolved ? { jar: jarResolved } : {}),
          ...(baseUrl ? { configUrl: baseUrl } : {}),
          ...(header ? { header } : {})
        })
        continue
      }
      // 其它 jar / 专用 csp_ 类爬虫：没有配套 spider/jar 时标为不支持
      unsupported(
        /^csp_/i.test(apiResolved)
          ? 'Java Spider 站点缺少 spider/jar 配置，无法初始化'
          : '暂不支持该类型的 TVBox 站点'
      )
      continue
    }

    // 4. 猫源生成的 catpaw://（从备份恢复时出现）
    if (/^catpaw:\/\//i.test(apiRaw)) {
      out.push({ ...siteBase, api: apiRaw, kind: 'catpaw' })
      continue
    }
    if (declaredType === 3) unsupported('TVBox Spider 站点格式不受支持')
  }
  return out
}

function stableHash(text: string): string {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(36)
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '')
  } catch {
    return 'api'
  }
}

function singleApiSiteId(url: string): string {
  const host = hostOf(url).replace(/[^a-z0-9.-]/gi, '_') || 'api'
  return `api_${host}_${stableHash(url)}`
}

function singleApiSite(url: string, name: string | undefined, stamp: number): Site {
  return {
    id: singleApiSiteId(url),
    name: name?.trim() || hostOf(url) || '苹果CMS站点',
    api: url,
    enabled: true,
    syncedAt: stamp
  }
}

/** 识别直接把苹果 CMS 点播接口当订阅地址时返回的 JSON（没有 sites，只有 list/class） */
function isSingleApiJson(json: unknown): boolean {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return false
  const j = json as TvBoxConfig
  if (j.sites != null || j.lives != null || j.urls != null || j.storeHouse != null || j.depots != null) return false
  if (Array.isArray(j.list) || Array.isArray(j.class)) return true
  // 兼容部分接口的空结果 / 分页信息
  const raw = j as { code?: unknown; msg?: unknown; page?: unknown; total?: unknown }
  return raw.code === 1 && 'msg' in raw && (typeof raw.page === 'number' || typeof raw.total === 'number')
}

function repoEntries(json: TvBoxConfig): { url: string; name?: string }[] {
  const out: { url: string; name?: string }[] = []
  for (const key of ['urls', 'repos', 'storeHouse', 'depots'] as const) {
    const val = json[key]
    const arr = Array.isArray(val) ? val : typeof val === 'string' ? [val] : []
    for (const item of arr) {
      if (typeof item === 'string' && item.trim()) {
        const u = item.trim()
        if (u.includes('/') || /^https?:\/\//i.test(u)) out.push({ url: u })
      } else if (item && typeof item === 'object') {
        const o = item as { url?: unknown; sourceUrl?: unknown; api?: unknown; name?: unknown; sourceName?: unknown; title?: unknown }
        const rawUrl = [o.url, o.sourceUrl, o.api].find((v) => typeof v === 'string' && v.trim()) as string | undefined
        if (!rawUrl) continue
        const u = rawUrl.trim()
        if (
          !/^https?:\/\//i.test(u) &&
          !u.startsWith('//') &&
          !u.startsWith('/') &&
          !u.startsWith('./') &&
          !u.startsWith('../') &&
          !/^[^\s]+\.[a-zA-Z0-9]{1,8}(?:[?#].*)?$/.test(u)
        ) {
          continue
        }
        const nm = [o.name, o.sourceName, o.title].find((v) => typeof v === 'string' && v.trim()) as string | undefined
        out.push({ url: u, name: nm?.trim() })
      }
    }
  }
  return out
}

function liveEntriesOf(raw: TvBoxConfig['lives']): { name: string; url: string }[] {
  const out: { name: string; url: string }[] = []
  for (const l of raw ?? []) {
    if (typeof l === 'string' && l.trim()) out.push({ name: '直播源', url: l.trim() })
    else if (l && typeof l === 'object' && typeof l.url === 'string' && l.url.trim()) {
      out.push({ name: l.name || '直播源', url: l.url.trim() })
    }
  }
  return out
}

function detectJsKind(code: string): 'drpy' | 'catvod' {
  if (/__jsEvalReturn|class\s+Spider\b|homeContent\s*[:(]/.test(code)) return 'catvod'
  return 'drpy'
}

interface ParsedSubscription {
  sites: Site[]
  live: { name: string; url: string }[]
  singleApi: boolean
}

/** 解析一份配置文本：M3U / 单仓 / 多仓 / 单接口；多仓递归展开并限制深度、去重循环引用 */
async function parseConfigBody(
  text: string,
  sourceUrl: string,
  stamp: number,
  depth: number,
  visited: Set<string>,
  repoName?: string
): Promise<{ sites: Site[]; live: { name: string; url: string }[]; singleApi: boolean }> {
  const body = decodeConfigPayload(cleanUrlText(text), sourceUrl)
  if (!body) {
    throw new Error('这个地址返回的内容是空的，可能接口已经失效或需要验证，换一个接口地址试试')
  }
  if (looksLikeM3u(body)) {
    validateM3uText(body)
    return {
      sites: [
        {
          id: `m3u_${shortHash(sourceUrl)}`,
          name: repoName || 'M3U 点播源',
          api: sourceUrl,
          kind: 'm3u',
          enabled: true,
          syncedAt: stamp
        }
      ],
      live: [],
      singleApi: false
    }
  }
  if (looksLikeMaccmsXml(body)) {
    if (!/^https?:\/\//i.test(sourceUrl)) {
      throw new Error('这个 XML 接口需要填写完整的 http(s) 接口地址，不能只粘贴本地文件内容')
    }
    return {
      sites: [
        {
          id: singleApiSiteId(sourceUrl),
          name: repoName?.trim() || hostOf(sourceUrl) || '苹果CMS站点',
          api: sourceUrl,
          kind: 'cms',
          enabled: true,
          syncedAt: stamp
        }
      ],
      live: [],
      singleApi: true
    }
  }
  if (body.startsWith('<')) {
    throw new Error('这个地址返回的是网页（HTML），不是订阅配置 JSON 或 M3U 播放列表；可能地址失效，或者把网站首页填进来了')
  }
  let parsedJson: unknown
  try {
    parsedJson = parseLooseJson(body)
  } catch {
    throw new Error('这个地址返回的内容不是有效的 JSON / M3U 配置，可能不是订阅接口，或者内容已经损坏')
  }
  // MacroMovie 等 TVBox 客户端兼容的写法：根节点直接是 sites 数组
  let json: TvBoxConfig
  if (Array.isArray(parsedJson)) {
    json = { sites: parsedJson as TvBoxSite[] }
  } else if (parsedJson && typeof parsedJson === 'object') {
    json = parsedJson as TvBoxConfig
  } else {
    throw new Error('这个配置格式不对：最外层应该是一个 JSON 对象或 sites 数组')
  }
  // 单站点对象：{ key/name, api, ... } 自动包成 sites 数组
  if (
    json.sites == null &&
    json.urls == null &&
    json.storeHouse == null &&
    json.depots == null &&
    typeof json.api === 'string' &&
    (typeof json.name === 'string' || typeof json.key === 'string')
  ) {
    json = { sites: [json as unknown as TvBoxSite] }
  }
  const repos = repoEntries(json)
  if (repos.length) {
    if (depth >= 6) throw new Error('多仓嵌套超过 6 层，可能配置写错了或者循环引用')
    const sites: Site[] = []
    const liveMap = new Map<string, { name: string; url: string }>()
    const failed: string[] = []
    for (const repo of repos) {
      const childUrl = resolveRefUrl(repo.url, sourceUrl)
      if (visited.has(childUrl)) continue
      visited.add(childUrl)
      try {
        const childText = await loadSubText(childUrl, 15000)
        const child = await parseConfigBody(childText, childUrl, stamp, depth + 1, visited, repo.name)
        const prefix = repo.name?.trim()
        for (const s of child.sites) {
          const site = prefix && !s.name.startsWith(prefix) ? { ...s, name: `${prefix} · ${s.name}` } : s
          if (!sites.some((x) => x.api === site.api)) sites.push(site)
        }
        for (const l of child.live) if (!liveMap.has(l.url)) liveMap.set(l.url, l)
      } catch (err) {
        failed.push(`${repo.name || repo.url}: ${(err as Error).message}`)
      }
    }
    if (!sites.length && !liveMap.size) {
      throw new Error(`多仓里的子仓都读取失败${failed[0] ? `：${failed[0]}` : ''}`)
    }
    return { sites, live: [...liveMap.values()], singleApi: false }
  }
  if (Array.isArray(json.sites) && json.sites.length > 0) {
    const rootSpider = typeof json.spider === 'string' ? json.spider : typeof json.spider === 'number' ? String(json.spider) : ''
    const sites = toSites(json.sites, stamp, sourceUrl, rootSpider)
    if (!sites.length) {
      const apis = json.sites.map((s) => String((s && s.api) || '').trim()).filter(Boolean)
      const cspCount = apis.filter((a) => /^csp_/i.test(a)).length
      const pyCount = apis.filter((a) => /\.py(?:[?#]|$)/i.test(a)).length
      const sample = [...new Set(apis.filter((a) => /^(?:csp_|jar|cat:|py:|drpy)/i.test(a)))].slice(0, 3).join('、')
      if (pyCount) {
        throw new Error(`这个配置里的 ${pyCount} 个 Python 站点缺少可访问的 .py 脚本地址${sample ? `（${sample}）` : ''}，暂时导入不了。`)
      }
      if (cspCount || sample) {
        throw new Error(
          `这个配置里有 ${json.sites.length} 个站点，但都缺少可用的 spider/jar 配置${sample ? `（${sample}）` : ''}，暂时无法初始化 Java Spider。`
        )
      }
      throw new Error('这个配置里的站点地址都不受支持（需要 HTTP(S) 地址、DRPY、XBPQ、CatPaw、Java Spider、网页规则或 M3U）')
    }
    return { sites, live: liveEntriesOf(json.lives), singleApi: false }
  }
  if (/^https?:\/\//i.test(sourceUrl) && isSingleApiJson(json)) {
    return { sites: [singleApiSite(sourceUrl, repoName, stamp)], live: [], singleApi: true }
  }
  throw new Error('这个配置里没有可用的站点：支持 TVBox sites 配置、多仓 urls/repos/storeHouse/depots、苹果CMS 单接口和 M3U 点播列表')
}

interface LoadedSub {
  sites: Site[]
  live: { name: string; url: string }[]
  singleApi: boolean
  sourceType: 'config' | 'single' | 'm3u' | 'catpaw' | 'js' | 'python'
}

async function loadSubscription(clean: string, customName: string | undefined, stamp: number): Promise<LoadedSub> {
  // 独立 .py 脚本订阅：直接识别为 Python 片源并缓存脚本
  if (/\.py(?:[?#]|$)/i.test(clean)) {
    const code = await loadSubText(clean, 20000)
    if (!code.trim()) throw new Error('这个 Python 脚本是空的')
    if (/^\s*<(?:!doctype|html)\b/i.test(code)) {
      throw new Error('这个地址返回的是网页，不是 Python 脚本；可能地址失效了')
    }
    await warmPythonScriptCache(clean, code, stamp)
    const name = customName?.trim() || clean.split(/[\\/]/).pop()?.replace(/\.py(?:[?#].*)?$/i, '') || 'Python 片源'
    return {
      sites: [
        {
          id: `py_${shortHash(clean)}`,
          name,
          api: clean,
          kind: 'python',
          enabled: true,
          syncedAt: stamp
        }
      ],
      live: [],
      singleApi: false,
      sourceType: 'python'
    }
  }
  // 猫源标准入口 .js.md5，或者直接填打包好的猫源 index.js
  if (/\.js\.md5(?:[?#]|$)/i.test(clean)) {
    const installed = await prepareCatPawBundle(clean)
    if (!installed) throw new Error('猫源入口不是有效的 .js.md5 地址')
    const sites = await catPawSites(clean)
    return { sites, live: [], singleApi: false, sourceType: 'catpaw' }
  }
  if (/\.m?js(?:[?#]|$)/i.test(clean)) {
    let bundle = null
    try {
      bundle = await prepareCatPawBundle(clean)
    } catch (err) {
      if (!/\.js\.md5/i.test(clean)) throw err
    }
    if (bundle) {
      const sites = await catPawSites(clean)
      return { sites, live: [], singleApi: false, sourceType: 'catpaw' }
    }
    const code = await loadSubText(clean, 20000)
    if (!code.trim()) throw new Error('这个 JS 文件是空的')
    const name = customName?.trim() || clean.split(/[\\/]/).pop()?.replace(/\.m?js$/i, '') || 'JS 片源'
    return {
      sites: [
        {
          id: `js_${shortHash(clean)}`,
          name,
          api: clean,
          kind: detectJsKind(code),
          enabled: true,
          syncedAt: stamp
        }
      ],
      live: [],
      singleApi: false,
      sourceType: 'js'
    }
  }
  const text = await loadSubText(clean, 15000)
  const parsed = await parseConfigBody(text, clean, stamp, 0, new Set())
  const sourceType: LoadedSub['sourceType'] = parsed.singleApi
    ? 'single'
    : parsed.sites.length === 1 && parsed.sites[0].kind === 'm3u'
      ? 'm3u'
      : 'config'
  return { ...parsed, sourceType }
}

function subDefaultName(clean: string, customName: string | undefined, loaded: LoadedSub): string {
  if (customName?.trim()) return customName.trim()
  if (loaded.sourceType === 'single') return hostOf(clean) || '苹果CMS站点'
  if (loaded.sourceType === 'catpaw') {
    try {
      return `猫源 · ${new URL(clean).hostname}`
    } catch {
      return '猫源'
    }
  }
  return clean.split(/[\\/]/).pop()?.replace(/\.(?:json|m3u8?|txt|m?js|js\.md5|py)$/i, '') || '订阅'
}

export function listSubs(): Subscription[] {
  return filterHiddenSubs(subsStore.get())
}

export async function addSub(url: string, name?: string): Promise<Subscription> {
  const clean = url.trim()
  if (!clean) throw new Error('订阅地址不能为空')
  const isFile = !/^https?:\/\//i.test(clean)
  if (isFile && !/^content:\/\//i.test(clean)) {
    if (/^[a-z0-9\u4e00-\u9fa5.-]+\.[a-z]{2,}(:\d+)?(\/|$)/i.test(clean)) {
      throw new Error('网址需要以 http:// 或 https:// 开头，填完整地址再试')
    }
    throw new Error('本地订阅文件请点「本地文件」按钮，用系统文件选择器选取')
  }
  const existing = subsStore.get().find((s) => s.url === clean)
  if (existing) return existing
  const stamp = Date.now()
  const loaded = await loadSubscription(clean, name, stamp)
  const sub: Subscription = {
    id: newId('sub'),
    name: subDefaultName(clean, name, loaded),
    url: clean,
    enabled: true,
    sites: loaded.sites,
    live: loaded.live,
    syncedAt: stamp,
    sourceType: loaded.sourceType
  }
  subsStore.update((list) => [...list, sub])
  notifyLocalProgressChange()
  return sub
}

/** 用 SAF 选中的本地文件直接导入订阅（content:// URI） */
export function addSubFromUri(uri: string, fileName: string, name?: string): Promise<Subscription> {
  if (!/^content:\/\//i.test(uri)) return Promise.reject(new Error('本地文件地址无效'))
  if (/\.py$/i.test(fileName)) {
    return Promise.reject(new Error('Python 片源暂不支持本地文件导入，请填写远程 .py 脚本地址'))
  }
  const displayName = name?.trim() || fileName.replace(/\.(?:json|m3u8?|txt|m?js|js\.md5|py)$/i, '') || '本地订阅'
  return addSub(uri, displayName)
}

export function removeSub(id: string): Subscription[] {
  const target = subsStore.get().find((s) => s.id === id)
  // 远程 http(s) 订阅删除时留墓碑，避免别的设备下一次同步又把它加回来
  if (target && isSyncedSubUrl(target.url)) {
    const k = subUrlKey(target.url)
    subTombStore.update((t) => ({ ...t, [k]: Date.now() }))
  }
  const next = subsStore.update((list) => list.filter((s) => s.id !== id))
  if (target) notifyLocalProgressChange()
  return next
}

export function toggleSub(id: string, enabled: boolean): Subscription[] {
  const next = subsStore.update((list) => list.map((s) => (s.id === id ? { ...s, enabled } : s)))
  notifyLocalProgressChange()
  return next
}

export function setSubHidden(id: string, hidden: boolean): Subscription[] {
  return subsStore.update((list) => list.map((s) => (s.id === id ? { ...s, hidden: hidden || undefined } : s)))
}

export async function syncSub(id: string): Promise<Subscription> {
  const sub = subsStore.get().find((s) => s.id === id)
  if (!sub) throw new Error('订阅不存在')
  try {
    const stamp = Date.now()
    let loaded: LoadedSub
    const isCatPaw =
      /\.js\.md5(?:[?#]|$)/i.test(sub.url) ||
      sub.sourceType === 'catpaw' ||
      (sub.sites.length > 0 && sub.sites.every((s) => s.kind === 'catpaw'))
    if (isCatPaw) {
      await prepareCatPawBundle(sub.url)
      const sites = await catPawSites(sub.url)
      loaded = { sites, live: [], singleApi: false, sourceType: 'catpaw' }
    } else {
      loaded = await loadSubscription(sub.url, sub.name, stamp)
    }
    const old = new Map(sub.sites.map((s) => [s.api, s]))
    const sites = loaded.sites.map((s) => ({ ...s, id: old.get(s.api)?.id ?? s.id }))
    const next = normalizeBlockedCatPawSub({
      ...sub,
      sites,
      live: loaded.live,
      syncedAt: stamp,
      error: undefined,
      sourceType: loaded.sourceType
    })
    subsStore.update((list) => list.map((s) => (s.id === id ? next : s)))
    clearM3uCache()
    clearJsCache()
    notifyLocalProgressChange()
    return next
  } catch (err) {
    const msg = (err as Error).message
    subsStore.update((list) => list.map((s) => (s.id === id ? { ...s, error: msg } : s)))
    throw err
  }
}

export async function syncAll(): Promise<Subscription[]> {
  const subs = subsStore.get()
  await Promise.allSettled(subs.map((s) => syncSub(s.id)))
  return subsStore.get()
}

/** 订阅列表里的「配置」按钮：猫源打开它的本地配置页，其它订阅返回空 */
export async function subConfigUrl(id: string): Promise<string> {
  const sub = subsStore.get().find((s) => s.id === id)
  if (!sub) throw new Error('订阅不存在')
  if (sub.sourceType !== 'catpaw' && !/\.js\.md5(?:[?#]|$)/i.test(sub.url)) return ''
  return catPawWebsiteUrl(sub.url)
}

/** 把 mxplay:// 选集参数换成脚本源的最终播放地址 */
export async function resolveRuntimePlay(siteId: string, flag: string, id: string): Promise<RuntimePlayInfo> {
  const site = subsStore.get().flatMap((s) => s.sites).find((x) => x.id === siteId) ?? activeSites().find((x) => x.id === siteId)
  if (!site) throw new Error('找不到对应的片源站点，可能订阅已被删除')
  if (site.kind === 'm3u') {
    const d = await m3uDetail(site, id)
    const ep = d?.lines.flatMap((l) => l.episodes).find((e) => e.name === flag) ?? d?.lines.flatMap((l) => l.episodes).find((e) => e.url === id)
    if (ep?.url) return { url: ep.url, parse: 0, kind: 'm3u' }
    throw new Error('M3U 片源里找不到这一集')
  }
  if (isScriptSite(site)) return runtimePlay(site, flag, id)
  throw new Error('这个片源不支持 mxplay 解析')
}

export function activeSites(): Site[] {
  const raw = filterHiddenSubs(subsStore.get())
    .filter((s) => s.enabled)
    .flatMap((s) => s.sites)
    .filter((s) => s.enabled && !isBlockedCatPawSite(s))
  // 自动隐藏长期不可用的源；如果隐藏后一个都不剩，则退回完整列表避免功能空白
  const autoHide = getSettings().sourceHealthAutoHide !== false
  let list = raw
  if (autoHide) {
    const visible = raw.filter((s) => !isAutoHidden(s.id))
    if (visible.length > 0) list = visible
  }
  // 先按站点静态权重排序，再把健康可播的提前、不健康/自动隐藏的降到后面
  return byRank(list).sort((a, b) => healthRank(a.id) - healthRank(b.id))
}

/** 只给 CMS 直连站用的列表（健康检查、漫威/DC 重扫不走脚本源 / M3U / 猫源） */
export function cmsSites(): Site[] {
  return activeSites().filter((s) => !s.kind || s.kind === 'cms')
}

function isCms(site: Site): boolean {
  return !site.kind || site.kind === 'cms'
}

function isScriptSite(site: Site): boolean {
  return site.kind === 'drpy' || site.kind === 'catvod' || site.kind === 'xbpq' || site.kind === 'catpaw' || site.kind === 'jar' || site.kind === 'python'
}

async function listClassesAny(site: Site): Promise<{ id: string; pid: string; name: string }[]> {
  if (site.kind === 'm3u') return m3uClasses(site)
  if (site.kind === 'html') return []
  if (isScriptSite(site)) return runtimeClasses(site)
  if (site.kind === 'bili') return []
  return listClasses(site)
}

async function listAny(site: Site, page = 1, typeId?: string, timeout = 12000): Promise<Vod[]> {
  if (site.kind === 'm3u') return m3uList(site, page, typeId, timeout)
  if (site.kind === 'html') return []
  if (isScriptSite(site)) return runtimeList(site, page, typeId, timeout)
  if (site.kind === 'bili') return []
  return listSite(site, page, typeId, timeout)
}

async function searchAny(site: Site, wd: string, timeout = 7000, retries = 1): Promise<Vod[]> {
  if (site.kind === 'm3u') return m3uSearch(site, wd, timeout)
  if (site.kind === 'html') return htmlSearch(site, wd, timeout)
  if (isScriptSite(site)) return runtimeSearch(site, wd, timeout)
  if (site.kind === 'bili') return []
  return searchSite(site, wd, timeout, retries)
}

async function searchAnyFast(site: Site, wd: string, timeout = 4500): Promise<Vod[]> {
  if (site.kind === 'm3u') return m3uSearch(site, wd, timeout)
  if (site.kind === 'html') return htmlSearch(site, wd, timeout)
  if (isScriptSite(site)) return runtimeSearch(site, wd, timeout)
  if (site.kind === 'bili') return []
  return searchSiteFast(site, wd, timeout)
}

async function detailAny(site: Site, vodId: string, mode: 'detail' | 'videolist' = 'detail'): Promise<VodDetail | null> {
  if (site.kind === 'm3u') return m3uDetail(site, vodId)
  if (site.kind === 'html') return htmlDetail(site, vodId)
  if (isScriptSite(site)) return runtimeDetail(site, vodId)
  if (site.kind === 'bili') return null
  return detailSite(site, vodId, mode)
}

/* ------------------------------------------------------------------ 缓存 */

const cache = new Map<string, { at: number; data: unknown }>()
const inflight = new Map<string, Promise<unknown>>()

function cached<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < ttl) return Promise.resolve(hit.data as T)
  const running = inflight.get(key)
  if (running) return running as Promise<T>
  const p = load()
    .then((data) => {
      cache.set(key, { at: Date.now(), data })
      return data
    })
    .finally(() => inflight.delete(key))
  inflight.set(key, p)
  return p
}

/* ------------------------------------------------------------------ 首页 */

const HOME_BUCKETS: { title: string; match: RegExp }[] = [
  { title: '动漫', match: /(动漫|动画|番剧|国漫|日漫)/ },
  { title: '综艺', match: /(综艺|真人秀|脱口秀)/ },
  { title: '纪录片', match: /(纪录)/ },
  { title: '电影', match: /(电影|片$)/ },
  { title: '电视剧', match: /(剧|连续)/ }
]

function bucketOf(typeName: string): string | null {
  const name = typeName.trim()
  if (!name) return null
  for (const b of HOME_BUCKETS) if (b.match.test(name)) return b.title
  return null
}

/* 分类/首页片流不展示的成人向类型；单独搜索片名不受影响 */
const BLOCKED_TYPE = /(伦理|色情|情色|三级|福利|理论片|成人|写真|热舞|女优|(^|[^a-z])av([^a-z]|$))/i

function isBlockedType(name?: string): boolean {
  return BLOCKED_TYPE.test(String(name ?? ''))
}

export async function home(): Promise<HomeSection[]> {
  const sites = activeSites().slice(0, 3)
  const limit = getSettings().homeLimit

  const pages = await Promise.all(
    sites.flatMap((site) =>
      [1, 2].map((pg) =>
        cached(`list:${site.id}:${pg}`, 10 * 60_000, () => listAny(site, pg)).catch(() => [] as Vod[])
      )
    )
  )

  const seen = new Set<string>()
  const all: Vod[] = []
  for (const list of pages) {
    for (const vod of list) {
      if (isBlockedType(vod.typeName)) continue
      const key = `${vod.siteId}-${vod.vodId}`
      if (seen.has(key) || !vod.pic) continue
      seen.add(key)
      all.push(vod)
    }
  }
  if (!all.length) return []

  const buckets = new Map<string, Vod[]>()
  const byType = new Map<string, Vod[]>()
  for (const vod of all) {
    const b = bucketOf(vod.typeName)
    if (b) {
      const arr = buckets.get(b) ?? []
      if (arr.length < limit) arr.push(vod)
      buckets.set(b, arr)
    }
    if (vod.typeName) {
      const arr = byType.get(vod.typeName) ?? []
      arr.push(vod)
      byType.set(vod.typeName, arr)
    }
  }

  const sections: HomeSection[] = [{ key: 'latest', title: '最新上线', items: all.slice(0, limit) }]

  for (const b of HOME_BUCKETS) {
    if (sections.length >= 4) break
    const items = buckets.get(b.title)
    if (items && items.length >= 4) sections.push({ key: `b-${b.title}`, title: b.title, items })
  }

  if (sections.length < 4) {
    const extra = [...byType.entries()]
      .filter(([name]) => !HOME_BUCKETS.some((b) => b.title === name))
      .sort((a, b) => b[1].length - a[1].length)
    for (const [name, items] of extra) {
      if (sections.length >= 4) break
      if (items.length < 8) continue
      sections.push({ key: `t-${name}`, title: name, items: items.slice(0, limit) })
    }
  }

  if (sections.length) writeHomeCache(sections)
  return sections
}

const HOME_CACHE_KEY = 'moviesmx:home-cache'

function writeHomeCache(sections: HomeSection[]): void {
  try {
    localStorage.setItem(HOME_CACHE_KEY, JSON.stringify({ at: Date.now(), sections }))
  } catch {
    /* 写不进去只是少了预填，不影响功能 */
  }
}

/** 上次的首页片单，超过三天就不要了 */
export function homeCached(): HomeSection[] {
  try {
    const raw = localStorage.getItem(HOME_CACHE_KEY)
    if (!raw) return []
    const data = JSON.parse(raw) as { at?: number; sections?: HomeSection[] }
    if (!data.at || Date.now() - data.at > 3 * 86400_000) return []
    if (Array.isArray(data.sections)) {
      const blockedIds = blockedCatPawSiteIds(subsStore.get())
      return data.sections
        .map((s) => {
          if (isBlockedType(s.title)) return { ...s, items: [] }
          return {
            ...s,
            items: (s.items ?? []).filter(
              (v) => !isBlockedType(v.typeName) && !blockedIds.has(v.siteId)
            )
          }
        })
        .filter((s) => s.items?.length)
    }
    return []
  } catch {
    return []
  }
}

/* ------------------------------------------------------------------ 分类 */

export const CATS: { key: CatKey; title: string }[] = [
  { key: 'movie', title: '电影' },
  { key: 'tv', title: '剧集' },
  { key: 'show', title: '综艺' },
  { key: 'anime', title: '动漫' },
  { key: 'doc', title: '纪录片' }
]

const CAT_RULES: { key: CatKey; test: RegExp }[] = [
  { key: 'doc', test: /(纪录|记录|紀録|紀錄)/ },
  { key: 'anime', test: /(动漫|动画|番剧|国漫|漫畫|漫画)/ },
  { key: 'show', test: /(综艺|真人秀|脱口秀|訪談|访谈)/ },
  { key: 'tv', test: /(剧|劇)/ },
  { key: 'movie', test: /(电影|片)/ }
]

function catOf(name: string): CatKey | null {
  for (const rule of CAT_RULES) if (rule.test.test(name)) return rule.key
  return null
}

interface SiteClass {
  id: string
  pid: string
  name: string
}

const CLASS_LS = 'moviesmx.classes.v1'
const CLASS_TTL = 6 * 60 * 60_000

interface ClassEntry {
  at: number
  types: SiteClass[]
}

const classCache = new Map<string, ClassEntry>()

/** 站点分类表落盘：重启后直接读，省掉一整轮接口往返（首屏快一拍） */
function hydrateClasses(): void {
  if (classCache.size) return
  try {
    const raw = localStorage.getItem(CLASS_LS)
    if (!raw) return
    const db = JSON.parse(raw) as Record<string, ClassEntry>
    for (const id of Object.keys(db)) {
      const e = db[id]
      if (e && Array.isArray(e.types) && e.types.length && Number(e.at)) classCache.set(id, e)
    }
  } catch {
    /* 坏数据当没有 */
  }
}

function saveClasses(): void {
  try {
    const out: Record<string, ClassEntry> = {}
    for (const [id, e] of classCache) if (e.types.length) out[id] = e
    localStorage.setItem(CLASS_LS, JSON.stringify(out))
  } catch {
    /* 配额满了算了，内存里还有 */
  }
}

async function siteClasses(site: Site): Promise<SiteClass[]> {
  hydrateClasses()
  const hit = classCache.get(site.id)
  if (hit && Date.now() - hit.at < CLASS_TTL) return hit.types
  try {
    const types = await listClassesAny(site)
    classCache.set(site.id, { at: Date.now(), types })
    if (types.length) saveClasses()
    return types
  } catch {
    // 失败也记一下（内存），免得同一次启动里反复重试拖慢首屏；空的不落盘
    classCache.set(site.id, { at: Date.now(), types: [] })
    return []
  }
}

async function bucketTypes(site: Site, bucket: CatKey): Promise<string[]> {
  const types = await siteClasses(site)
  const picked = new Set<string>()
  for (const t of types) {
    if (isBlockedType(t.name)) continue
    if (catOf(t.name) !== bucket) continue
    const hasChild = types.some((c) => c.pid === t.id)
    if (!hasChild) picked.add(t.id)
  }
  if (!picked.size) {
    for (const t of types) {
      if (isBlockedType(t.name)) continue
      if (catOf(t.name) === bucket) picked.add(t.id)
    }
  }
  return [...picked]
}

const SOFT_WAIT = 3800
const feedSeed = Math.floor(Date.now() / 60000) & 0xffff

function pickFilterTypes(bucket: FilterCat, types: SiteClass[], filter: CatFilter): string[] {
  const usable = types.filter((t) => !isBlockedType(t.name))
  const leaf = usable.filter((t) => catOf(t.name) === bucket && !usable.some((c) => c.pid === t.id))
  const anyBucket = usable.filter((t) => catOf(t.name) === bucket)
  const base = leaf.length ? leaf : anyBucket
  if (filter.genre && filter.genre !== 'all') {
    const byGenre = base.filter((t) => genreTextMatches(t.name, filter.genre as string))
    if (byGenre.length) return byGenre.map((t) => t.id).slice(0, 6)
    const byGenreAll = usable.filter((t) => genreTextMatches(t.name, filter.genre as string))
    if (byGenreAll.length && !base.length) return byGenreAll.map((t) => t.id).slice(0, 6)
  }
  return base.map((t) => t.id).slice(0, 6)
}

/** 可作为分类片池的站点：排除 M3U / B 站这类不适合按分类流筛片的源 */
function poolSites(only4k: boolean): Site[] {
  const all = activeSites().filter((s) => s.kind !== 'bili' && s.kind !== 'm3u')
  if (!only4k) return all.slice(0, 6)
  const k4Sites = all.filter((s) => is4kSourceText(s.name, s.api))
  // 有明确 4K 源就先从 4K 源取片；没有 4K 源时退回多扫几个普通源，再按片名/备注里的 4K 标记过滤
  return (k4Sites.length ? k4Sites : all).slice(0, 8)
}

/** 筛选 / 4K / 最新排序时把各站该分类的片单拉回来再过滤（先到先用，慢站不拖死首屏） */
async function buildCategoryPool(
  bucket: FilterCat,
  filter: CatFilter,
  only4k: boolean
): Promise<{ items: Vod[]; complete: boolean }> {
  const sites = poolSites(only4k)
  if (!sites.length) return { items: [], complete: true }
  const activeFilter = catFilterActive(filter)
  // 只排序/只开 4K 时每站取一个主分类就够铺满好几页；只有按年份/地区/类型筛选才需要展开多分类
  const perSiteCap = activeFilter ? 6 : 1
  const infoList: { site: Site; typeIds: string[] }[] = []
  const classAll = Promise.all(
    sites.map(async (site) => {
      let typeIds: string[] = []
      try {
        const types = await siteClasses(site)
        typeIds = pickFilterTypes(bucket, types, filter).slice(0, perSiteCap)
      } catch {
        typeIds = []
      }
      infoList.push({ site, typeIds })
    })
  ).then(() => true)
  // 分类表最多等 4s（筛选时 5s）：一个慢站不该把所有片单请求都堵在后面
  let complete = await Promise.race([
    classAll,
    new Promise<boolean>((r) => setTimeout(() => r(false), activeFilter ? 5000 : 4000))
  ])
  if (!infoList.length) {
    await classAll
    complete = true
  }

  // 跨站轮流取细分类，别让前几个站的多个分类把并发名额占满
  const combos: { site: Site; typeId: string }[] = []
  const snapshot = infoList.slice()
  const maxTypes = Math.max(0, ...snapshot.map((x) => x.typeIds.length))
  for (let r = 0; r < maxTypes; r++) {
    for (const info of snapshot) {
      const typeId = info.typeIds[r]
      if (typeId !== undefined) combos.push({ site: info.site, typeId })
    }
  }
  for (const info of snapshot) {
    if (!info.typeIds.length && !only4k) combos.push({ site: info.site, typeId: '' })
  }
  if (!combos.length) return { items: [], complete }

  const seenItem = new Set<string>()
  const byName = new Map<string, Vod>()
  const collected: Vod[] = []
  const absorb = (vod: Vod, site: Site): void => {
    if (!vod.pic) return
    if (isBlockedType(vod.typeName)) return
    if (activeFilter && !matchCatFilter(vod, filter)) return
    const withSite = vod.siteName ? vod : { ...vod, siteName: site.name }
    if (only4k && !is4kVod(withSite)) return
    const ik = `${withSite.siteId}-${withSite.vodId}`
    if (seenItem.has(ik)) return
    let nk = nameKey(withSite.name)
    if (withSite.year) nk += `#${withSite.year}`
    if (!nk) return
    const kept = byName.get(nk)
    if (kept) {
      if (!kept.score && withSite.score) kept.score = withSite.score
      if (!kept.year && withSite.year) kept.year = withSite.year
      if (!kept.area && withSite.area) kept.area = withSite.area
      if (!kept.classes && withSite.classes) kept.classes = withSite.classes
      if (!kept.typeName && withSite.typeName) kept.typeName = withSite.typeName
      if (!kept.remarks && withSite.remarks) kept.remarks = withSite.remarks
      seenItem.add(ik)
      return
    }
    seenItem.add(ik)
    byName.set(nk, withSite)
    collected.push(withSite)
  }

  const comboLimit = activeFilter ? 24 : 8
  const maxPages = bucket === 'doc' ? 3 : 2
  const enough = activeFilter ? 60 : 30
  const deadline = Date.now() + (activeFilter ? 8000 : 6500)
  for (let pg = 1; pg <= maxPages; pg++) {
    const wave = Promise.all(
      combos.slice(0, comboLimit).map(async (c) => {
        try {
          const list = await cached(`catf:${c.site.id}:${c.typeId}:${pg}`, 5 * 60_000, () =>
            listAny(c.site, pg, c.typeId || undefined, 6500)
          )
          for (const vod of list) absorb(vod, c.site)
        } catch {
          /* 单站失败不影响其他站 */
        }
      })
    ).then(() => true)
    const remaining = Math.max(800, deadline - Date.now())
    const finished = await Promise.race([
      wave,
      new Promise<boolean>((r) => setTimeout(() => r(false), remaining))
    ])
    if (!finished) {
      complete = false
      break
    }
    // 首波通常已经够铺满一页并留出排序余量；不够再补一页，避免等多轮导致首屏拖太久
    if (collected.length >= enough) break
  }
  return { items: collected, complete }
}

const CAT_NEWEST_PAGE_SIZE = 30

async function categoryOptionFeed(
  bucket: FilterCat,
  page: number,
  filter: CatFilter,
  sort: 'default' | 'newest'
): Promise<{ items: Vod[]; hasMore: boolean }> {
  const only4k = filter.only4k === true
  const sig = `${only4k ? '4k' : 'all'}:${filter.year}|${filter.region}|${filter.genre}`
  const poolKey = `catpool:${bucket}:${sig}`
  const poolHit = cache.get(poolKey)
  let pool: Vod[]
  if (poolHit && Date.now() - poolHit.at < 10 * 60_000) {
    pool = poolHit.data as Vod[]
  } else {
    const built = await buildCategoryPool(bucket, filter, only4k)
    pool = built.items
    // 超时拿到的半份片池不缓存，下次点进来可以继续吃已缓存回来的站点补全
    if (built.complete && pool.length) cache.set(poolKey, { at: Date.now(), data: pool })
  }
  let ordered: Vod[]
  if (sort === 'newest') {
    ordered = pool
      .map((vod, idx) => ({ vod, rec: k4RecencyOf(vod), idx }))
      .sort((a, b) => b.rec.year - a.rec.year || b.rec.date - a.rec.date || a.idx - b.idx)
      .map((x) => x.vod)
  } else {
    ordered = shuffled(pool, feedSeed)
  }
  const start = Math.max(0, page) * CAT_NEWEST_PAGE_SIZE
  return {
    items: ordered.slice(start, start + CAT_NEWEST_PAGE_SIZE),
    hasMore: ordered.length > start + CAT_NEWEST_PAGE_SIZE
  }
}

export async function categoryFeed(
  bucket: CatKey,
  page = 0,
  onPartial?: (feed: { items: Vod[]; hasMore: boolean }) => void,
  rawFilter?: Partial<CatFilter>
): Promise<{ items: Vod[]; hasMore: boolean }> {
  const filter = normalizeCatFilter(rawFilter)
  const sort: 'default' | 'newest' = filter.k4sort === 'newest' ? 'newest' : 'default'
  if (isFilterCat(bucket)) {
    if (filter.only4k || catFilterActive(filter) || sort === 'newest') {
      return categoryOptionFeed(bucket, Math.max(0, Math.floor(page)), filter, sort)
    }
  }
  const sites = activeSites().slice(0, 6)
  if (!sites.length) return { items: [], hasMore: false }

  const items: Vod[] = []
  const seenItem = new Set<string>()
  const byName = new Map<string, Vod>()
  let full = false

  const absorb = (value: Vod[]): void => {
    if (value.length >= 15) full = true
    let added = false
    for (const vod of value) {
      if (!vod.pic) continue
      if (isBlockedType(vod.typeName)) continue
      const ik = `${vod.siteId}-${vod.vodId}`
      if (seenItem.has(ik)) continue
      let nk = nameKey(vod.name)
      if (vod.year) nk += `#${vod.year}`
      if (!nk) continue
      const kept = byName.get(nk)
      if (kept) {
        if (!kept.score && vod.score) kept.score = vod.score
        if (!kept.year && vod.year) kept.year = vod.year
        if (!kept.remarks && vod.remarks) kept.remarks = vod.remarks
        seenItem.add(ik)
        continue
      }
      seenItem.add(ik)
      byName.set(nk, vod)
      items.push(vod)
      added = true
    }
    if (added && onPartial) onPartial({ items: items.slice(), hasMore: full && page < 60 })
  }

  /*
   * 每个站各走各的：分类表 → 该分类第 N 个细分类 → 片单。
   * 以前要等六个站的分类表全部回来才发片单请求，一个站卡 10 秒整页就跟着等 10 秒。
   * 现在谁先回来先铺谁的片（先到的在前，后来的往后接），慢站不挡快站。
   */
  let started = 0
  let done = 0
  const tasks = sites.map(async (site) => {
    try {
      const types = await bucketTypes(site, bucket)
      if (!types.length) return
      const typeId = types[page % types.length]
      const pg = 1 + Math.floor(page / types.length)
      started++
      try {
        const v = await cached(`cat:${site.id}:${typeId}:${pg}`, 5 * 60_000, () =>
          listAny(site, pg, typeId, 7000)
        )
        if (v.length) absorb(v)
      } finally {
        done++
      }
    } catch {
      /* 单站失败不影响其他站 */
    }
  })
  const allDone = Promise.all(tasks)
  await Promise.race([allDone, new Promise((r) => setTimeout(r, SOFT_WAIT))])
  void allDone
  if (!items.length) await allDone
  // 还有站没回来：后面可能还有货，留着继续往下滚
  if (started > done) full = true
  return { items, hasMore: full && page < 60 }
}

const WARM_CATS: CatKey[] = ['movie', 'tv', 'show', 'anime', 'doc']

export async function warmFeeds(onItems?: (list: Vod[]) => void): Promise<void> {
  if (!activeSites().length) return
  await Promise.all(
    WARM_CATS.map(async (cat, i) => {
      if (i > 0) await new Promise((r) => setTimeout(r, i * 350))
      try {
        const res = await categoryFeed(cat, 0)
        if (res.items.length && onItems) onItems(res.items)
      } catch {
        /* 某个分类抽风不影响其它四个 */
      }
    })
  )
}

/* --------------------------------------------------------- 精选好片（名作墙） */

const MIX_KEY = 'moviesmx.mix.v1'
const MIX_TRY_KEY = 'moviesmx.mix.try'
const MIX_TTL = 30 * 60_000
const MIX_DISK_TTL = 24 * 3600_000

function rand32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffled<T>(arr: T[], seed: number): T[] {
  const rnd = rand32(seed)
  const out = arr.slice()
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    const t = out[i]
    out[i] = out[j]
    out[j] = t
  }
  return out
}

/** 搜到的片名得对得上片单那一条：只认同名或续集/副标题，别让「燃烧」搜出「燃烧吧！爸爸」 */
function nameHit(found: string, want: string): boolean {
  const a = nameKey(found)
  const b = nameKey(want)
  if (!a || !b) return false
  if (a === b) return true
  const raw = String(found).trim()
  const target = String(want).trim()
  if (!target || !raw.startsWith(target)) return false
  const rest = raw.slice(target.length).trim()
  if (!rest) return true
  return /^([0-9]{1,2}|第[0-9一二三四五六七八九十百]{1,3}[季部集篇]|[：:\-—·（(【\[])/.test(rest)
}

/** 片单去重（原表里有重复片名），并打上原始排名 */
const MIX_POOL = (() => {
  const seen = new Set<string>()
  const out: { name: string; rank: number }[] = []
  for (const it of CURATED) {
    const k = nameKey(it.name)
    if (!k || seen.has(k)) continue
    seen.add(k)
    out.push({ name: it.name, rank: it.rank ?? 9999 })
  }
  return out
})()

interface MixDisk {
  at: number
  data: Vod[]
}

function readMixDisk(): MixDisk | null {
  try {
    const raw = localStorage.getItem(MIX_KEY)
    if (!raw) return null
    const db = JSON.parse(raw) as Partial<MixDisk>
    if (db && Array.isArray(db.data) && db.data.length && Number(db.at)) {
      return { at: Number(db.at), data: db.data }
    }
  } catch {
    /* 坏数据当没有 */
  }
  return null
}

function writeMixDisk(data: Vod[]): void {
  try {
    localStorage.setItem(MIX_KEY, JSON.stringify({ at: Date.now(), data }))
  } catch {
    /* 配额满了算了 */
  }
}

const mixMem = new Map<string, { at: number; data: Vod[] }>()
let mixRefreshing = false

async function buildMix(
  cap: number,
  salt: number,
  seed: number,
  key: string,
  onPartial?: (list: Vod[]) => void,
  only4k = false
): Promise<Vod[]> {
  const all = activeSites().filter((s) => s.kind !== 'bili' && s.kind !== 'm3u')
  const k4Sites = all.filter((s) => is4kSourceText(s.name, s.api))
  const sites = (only4k && k4Sites.length ? k4Sites : all).slice(0, only4k ? 8 : 6)
  if (!sites.length || !MIX_POOL.length) return []

  // 候选池按名气排好；多留余量，但搜够 cap 个就停，避免把站点请求量打满
  const want = shuffled(MIX_POOL, seed)
    .slice(0, Math.min(MIX_POOL.length, Math.max(cap * 2, 54)))
    .sort((a, b) => a.rank - b.rank)

  // 平板实测非凡资源搜索响应约 1s 且名作命中率高，但播放 CDN 可能 403，
  // 所以只把它放在搜索第一位抢首屏；其余仍优先能直连播放的站。
  const ffzy = sites.find((s) => s.api.includes('ffzyapi'))
  const useSites = [...(ffzy ? [ffzy] : []), ...sites.filter((s) => s !== ffzy).slice(0, 4)]
  const out: Vod[] = []
  const taken = new Set<string>()
  let emitTimer = 0

  const emit = () => {
    if (!onPartial) return
    if (emitTimer) return
    emitTimer = window.setTimeout(() => {
      emitTimer = 0
      onPartial(out.slice().sort((a, b) => curatedRank(a.name) - curatedRank(b.name)).slice(0, cap))
    }, 60)
  }

  /**
   * 一个片名在 4 个站并行搜，谁先返回匹配结果就用谁。
   * 单站只打 videolist 单接口（searchSiteFast），超时 4.5s 不重试：
   * 4×10 并发约等于搜索页同时请求量，但 30 部名作能在一两批内到齐。
   */
  const pick = (name: string): Promise<void> =>
    new Promise((resolve) => {
      if (out.length >= cap) return resolve()
      let pending = useSites.length
      let settled = false
      const finish = () => {
        pending -= 1
        if (pending <= 0) resolve()
      }
      if (!pending) return resolve()
      for (const site of useSites) {
        searchAnyFast(site, name, 4500)
          .then((list) => {
            if (settled) return
            const ok = list.filter((v) => {
              if (!v.pic || !v.name || !v.vodId) return false
              if (!only4k) return true
              return is4kVod(v.siteName ? v : { ...v, siteName: site.name })
            })
            const got =
              ok.find((v) => nameKey(v.name) === nameKey(name)) ?? ok.find((v) => nameHit(v.name, name))
            if (!got) return finish()
            settled = true
            const nk = nameKey(got.name)
            if (out.length < cap && !taken.has(nk)) {
              taken.add(nk)
              out.push(got)
              emit()
            }
            resolve()
          })
          .catch(() => {
            if (!settled) finish()
          })
      }
    })

  // 限制同时搜的片名数量，稳稳地 streaming：每搜到一个立刻吐给界面，不等整批
  let cursor = 0
  const CONCURRENCY = 14
  const worker = async (): Promise<void> => {
    while (out.length < cap) {
      const idx = cursor++
      if (idx >= want.length) return
      await pick(want[idx].name)
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, want.length) }, () => worker())
  )

  if (emitTimer) {
    window.clearTimeout(emitTimer)
    emitTimer = 0
  }
  out.sort((a, b) => curatedRank(a.name) - curatedRank(b.name))
  const result = out.slice(0, cap)
  if (result.length) {
    mixMem.set(key, { at: Date.now(), data: result })
    if (salt === 0 && !only4k) writeMixDisk(result)
  }
  if (onPartial && result.length) onPartial(result)
  return result
}

export async function curatedMixPicks(
  n = 30,
  salt = 0,
  onPartial?: (list: Vod[]) => void,
  only4k = false
): Promise<Vod[]> {
  const cap = Math.max(1, Math.min(60, n))
  const slot = Math.floor(Date.now() / (10 * 60_000))
  const seed = slot * 37 + salt * 911
  const key = `mix:${cap}:${seed}${only4k ? ':4k' : ''}`

  const mem = mixMem.get(key)
  if (mem && Date.now() - mem.at < MIX_TTL) return mem.data.slice(0, cap)

  // 普通精选才用落盘缓存；4K 过滤的结果单独拉取，避免把上次的全量片单当 4K 片单铺出来
  if (!only4k && salt === 0) {
    const disk = readMixDisk()
    if (disk && disk.data.length) {
      const age = Date.now() - disk.at
      const valid = disk.data.filter((v) => v && v.pic && v.siteId && v.vodId)
      if (valid.length) {
        mixMem.set(key, { at: Date.now(), data: valid })
        const needMore = valid.length < Math.min(cap, 20) || age >= MIX_DISK_TTL
        let lastTry = 0
        try {
          lastTry = Number(localStorage.getItem(MIX_TRY_KEY) || 0)
        } catch {
          /* ignore */
        }
        if (needMore && !mixRefreshing && Date.now() - lastTry > 15 * 60_000) {
          mixRefreshing = true
          try {
            localStorage.setItem(MIX_TRY_KEY, String(Date.now()))
          } catch {
            /* ignore */
          }
          const base = valid.slice()
          window.setTimeout(() => {
            void buildMix(cap, 0, seed, key, (part) => {
              if (!onPartial) return
              const seen = new Set(base.map((v) => nameKey(v.name)))
              const merged = base.slice()
              for (const v of part) {
                const k = nameKey(v.name)
                if (seen.has(k)) continue
                seen.add(k)
                merged.push(v)
              }
              merged.sort((a, b) => curatedRank(a.name) - curatedRank(b.name))
              onPartial(merged.slice(0, cap))
            })
              .catch(() => undefined)
              .finally(() => {
                mixRefreshing = false
              })
          }, 3000)
        }
        return valid.slice(0, cap)
      }
    }
  }

  return buildMix(cap, salt, seed, key, onPartial, only4k)
}

/* ------------------------------------------------------------------ 搜索 */

export function nameKey(name: string): string {
  return name
    .replace(/[\s·:：\-—_,，.。!！?？'"“”‘’()（）[\]【】《》〈〉「」『』]/g, '')
    .toLowerCase()
}

/** 搜索词清理：去掉书名号、引号这类标点，避免用户输入《武林外传》时站点搜不到 */
export function cleanSearchKeyword(raw: string): string {
  return raw
    .replace(/[《》〈〉「」『』【】\[\]"“”'‘’]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function cleanVodYear(raw: unknown): string {
  const m = String(raw ?? '').match(/(?:19|20)\d{2}/)
  return m ? m[0] : ''
}

function inferVodYear(...texts: Array<string | undefined>): string {
  for (const raw of texts) {
    const text = String(raw ?? '')
      .replace(/\d{2,4}\s*[x×*]\s*\d{3,4}/gi, ' ')
      .replace(/\d{3,4}\s*[pP]\b/g, ' ')
    const m =
      text.match(/(?:19|20)\d{2}\s*年/) ||
      text.match(/[（(【\[]\s*((?:19|20)\d{2})\s*[）)】\]]/) ||
      text.match(/(?:^|[^\d])((?:19|20)\d{2})(?!\d)/)
    if (m) {
      const y = cleanVodYear(m[0])
      if (y) return y
    }
  }
  return ''
}

function bundleOf(all: Vod[], query = ''): VodBundle[] {
  // 同一部片的多个站里，把能直连的站排前面，自动换源第一枪就打在能播的站上
  const rank = new Map(activeSites().map((s) => [s.id, rankOf(s.api)]))
  const items = [...all].sort(
    (a, b) => (rank.get(a.siteId) ?? 1) - (rank.get(b.siteId) ?? 1)
  )
  const map = new Map<string, VodBundle>()
  for (const vod of items) {
    const key = nameKey(vod.name)
    if (!key) continue
    const bundle = map.get(key)
    if (!bundle) {
      map.set(key, {
        name: vod.name,
        pic: vod.pic,
        remarks: vod.remarks,
        year: cleanVodYear(vod.year),
        items: [vod]
      })
    } else {
      if (!bundle.pic) bundle.pic = vod.pic
      bundle.items.push(vod)
    }
  }
  // 聚合源里经常只有部分站点带年份，合并时补齐；没有显式年份的再从片名/备注里识别（如 2026、2009年上映）
  for (const bundle of map.values()) {
    let explicit = ''
    for (const item of bundle.items) {
      const y = cleanVodYear(item.year)
      if (y) {
        explicit = y
        break
      }
    }
    bundle.year =
      explicit ||
      inferVodYear(
        bundle.name,
        bundle.remarks,
        ...bundle.items.map((v) => `${v.name} ${v.remarks}`)
      )
  }
  const q = nameKey(query)
  if (!q) {
    return [...map.values()].sort((a, b) => {
      if (a.items.length !== b.items.length) return b.items.length - a.items.length
      return a.name.localeCompare(b.name, 'zh-CN')
    })
  }
  // 带年份搜索（如「哈利波特 2026」）时，站点常把年份当模糊词，结果里全是系列旧片；
  // 按片名/年份的相关度打分，把真正带该年份的版本排到前面。
  const yearMatch = query.match(/(?:19|20)\d{2}/g)
  const year = yearMatch ? yearMatch[yearMatch.length - 1]! : ''
  const base = year ? q.replace(new RegExp(year, 'g'), '') : q
  const scoreOf = (b: VodBundle): number => {
    const name = nameKey(b.name)
    let score = 0
    if (name === q) score += 400
    else if (name.startsWith(q)) score += 220
    else if (name.includes(q)) score += 150
    if (base && base !== q && name.includes(base)) score += 120
    if (year) {
      const yr = `${b.year ?? ''} ${b.name} ${b.remarks ?? ''}`
      if (yr.includes(year)) score += 90
    }
    return score
  }
  return [...map.values()].sort((a, b) => {
    const diff = scoreOf(b) - scoreOf(a)
    if (diff !== 0) return diff
    if (a.items.length !== b.items.length) return b.items.length - a.items.length
    return a.name.localeCompare(b.name, 'zh-CN')
  })
}

/** 搜索相关性：只保留片名/别名/演员/导演里确实包含关键词的条目，防止个别站忽略 wd 返回整页新片 */
function isSearchRelevant(v: Vod, keyword: string): boolean {
  const tokens = keyword
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean)
  if (!tokens.length) return true
  const hay = [v.name, v.sub, v.actor, v.director, v.year, v.remarks]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
  return tokens.every((t) => hay.includes(t))
}

interface SearchJob {
  at: number
  done: boolean
  bundles: VodBundle[]
  listeners: Set<(bundles: VodBundle[]) => void>
  promise: Promise<VodBundle[]>
}

/** 同片名搜索共享：搜索页/详情/播放页复用同一个在途请求，并各自订阅分批结果 */
const searchJobs = new Map<string, SearchJob>()
const SEARCH_JOB_TTL = 5 * 60_000

function pruneSearchJobs(now: number): void {
  if (searchJobs.size < 40) return
  for (const [key, job] of searchJobs) {
    if (job.done && now - job.at >= SEARCH_JOB_TTL) searchJobs.delete(key)
  }
}

export function search(
  wd: string,
  onChunk?: (bundles: VodBundle[]) => void
): Promise<VodBundle[]> {
  const keyword = cleanSearchKeyword(wd)
  if (!keyword) return Promise.resolve([])
  const key = nameKey(keyword) || keyword.toLowerCase()
  const now = Date.now()
  let job = searchJobs.get(key)
  if (job && job.done && now - job.at >= SEARCH_JOB_TTL) {
    searchJobs.delete(key)
    job = undefined
  }
  if (job) {
    if (onChunk) {
      if (job.done) {
        try {
          onChunk(job.bundles)
        } catch {
          /* ignore listener error */
        }
      } else {
        if (job.bundles.length) {
          try {
            onChunk(job.bundles)
          } catch {
            /* ignore listener error */
          }
        }
        job.listeners.add(onChunk)
      }
    }
    return job.promise
  }

  const sites = activeSites()
  const all: Vod[] = []
  const listeners = new Set<(bundles: VodBundle[]) => void>()
  if (onChunk) listeners.add(onChunk)
  const next: SearchJob = {
    at: now,
    done: false,
    bundles: [],
    listeners,
    promise: Promise.resolve([])
  }
  const publish = (): void => {
    const bundles = bundleOf(all, keyword)
    next.bundles = bundles
    for (const fn of Array.from(listeners)) {
      try {
        fn(bundles)
      } catch {
        /* ignore listener error */
      }
    }
  }
  next.promise = Promise.all(
    sites.map(async (site) => {
      try {
        const list = (await searchAny(site, keyword)).filter((v) =>
          isSearchRelevant(v, keyword)
        )
        if (list.length) {
          all.push(...list)
          publish()
        }
      } catch {
        /* 单个站点挂了不影响其他 */
      }
    })
  ).then(() => {
    const final = bundleOf(all, keyword)
    next.bundles = final
    next.done = true
    next.at = Date.now()
    next.listeners.clear()
    return final
  })
  searchJobs.set(key, next)
  pruneSearchJobs(now)
  return next.promise
}

/** 输入框联想缓存：同一关键词 5 分钟内不重复打各站点 */
const suggestCache = new Map<string, { at: number; names: string[] }>()

/** 输入框联想：并发问各站点，短超时收口，只回片名列表并做缓存 */
export async function suggest(wd: string, limit = 12): Promise<string[]> {
  const keyword = cleanSearchKeyword(wd)
  if (!keyword) return []
  const cacheKey = keyword.toLowerCase()
  const hit = suggestCache.get(cacheKey)
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.names
  const names = new Map<string, { name: string; count: number }>()
  const collect = (list: Vod[]): void => {
    for (const v of list) {
      const name = String(v?.name ?? '').trim()
      if (!name) continue
      const k = nameKey(name)
      if (!k) continue
      const seen = names.get(k)
      if (seen) seen.count++
      else names.set(k, { name, count: 1 })
    }
  }
  const sites = activeSites().filter((s) => s.kind !== 'bili')
  const work = Promise.allSettled(
    sites.map(async (site) => {
      try {
        const list = await searchAnyFast(site, keyword, 1600)
        collect(list)
      } catch {
        /* 单个站点超时/失败不影响联想 */
      }
    })
  )
  await Promise.race([work, new Promise<void>((r) => setTimeout(r, 1800))])
  const low = keyword.toLowerCase()
  const out = [...names.values()]
    .sort((a, b) => {
      const al = a.name.toLowerCase()
      const bl = b.name.toLowerCase()
      const ap = al.startsWith(low) ? 0 : 1
      const bp = bl.startsWith(low) ? 0 : 1
      return (
        ap - bp ||
        b.count - a.count ||
        a.name.length - b.name.length ||
        a.name.localeCompare(b.name, 'zh-CN', { numeric: true })
      )
    })
    .slice(0, Math.max(1, limit))
    .map((x) => x.name)
  if (suggestCache.size > 80) suggestCache.delete(suggestCache.keys().next().value as string)
  suggestCache.set(cacheKey, { at: Date.now(), names: out })
  return out
}

/* ------------------------------------------------------ 分类页外部榜单片源匹配 */

export interface RankingTitleQuery {
  names: string[]
  year?: string
  /** AniList 只有日文/罗马音标题，先用 Bangumi 搜一下中文名再去本地片源匹配 */
  translate?: boolean
}

const rankingMatchCache = new Map<string, { at: number; vod: Vod | null }>()
const bangumiCnCache = new Map<string, { at: number; name: string }>()

function raceTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([
    p.catch(() => null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))
  ])
}

async function bangumiChineseName(names: string[]): Promise<string> {
  const keyword =
    names.find((s) => /[\u3040-\u30ff\u3400-\u9fff]/.test(s)) || names.find(Boolean) || ''
  const key = rankNorm(keyword)
  if (!key) return ''
  const hit = bangumiCnCache.get(key)
  if (hit && Date.now() - hit.at < 6 * 60 * 60_000) return hit.name
  try {
    const res = await raceTimeout(
      httpPostJson<{ data?: { name?: string; name_cn?: string }[] }>(
        'https://api.bgm.tv/v0/search/subjects?limit=3',
        { keyword, filter: { type: [2] } },
        {
          timeout: 2200,
          retries: 0,
          headers: {
            'User-Agent': 'MovieSMX/1.3.7 (https://sunmanxu.cn)',
            'Content-Type': 'application/json'
          }
        }
      ),
      2500
    )
    const list = res?.data ?? []
    const wantFull = rankNorm(keyword)
    const wantBase = stripSeasonName(wantFull)
    let name = ''
    for (const item of list) {
      const cn = String(item.name_cn ?? '').trim()
      if (!cn) continue
      const n = rankNorm(item.name ?? '')
      const nb = stripSeasonName(rankNorm(cn))
      if (n === wantFull || stripSeasonName(n) === wantBase || nb === wantBase) {
        name = cn
        break
      }
    }
    if (!name) name = String(list.find((x) => String(x.name_cn ?? '').trim())?.name_cn ?? '').trim()
    if (bangumiCnCache.size > 120) {
      bangumiCnCache.delete(bangumiCnCache.keys().next().value as string)
    }
    bangumiCnCache.set(key, { at: Date.now(), name })
    return name
  } catch {
    bangumiCnCache.set(key, { at: Date.now(), name: '' })
    return ''
  }
}

function rankNorm(raw: string): string {
  return String(raw ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s·•・:：;；,，.。!！?？'"“”‘’()（）[\]【】《》<>〈〉「」『』/\\|_\-—–~～〜+＋&＆]/g, '')
}

function stripSeasonName(s: string): string {
  return s.replace(/(第[一二三四五六七八九十百零〇两\d]+[季期部]|season\d+|s\d{1,2}|part\d+)$/g, '')
}

function rankVariants(raw: string): string[] {
  const full = rankNorm(raw)
  if (!full) return []
  const out = new Set<string>()
  const add = (s: string): void => {
    if (s.length >= 2) out.add(s)
  }
  add(full)
  add(stripSeasonName(full))
  return [...out]
}

function vodYear(v: Vod): number {
  const m = /(\d{4})/.exec(String(v.year ?? ''))
  return m ? Number(m[1]) : 0
}

/**
 * 分类页外部榜单专用：拿榜单前几条片名去各站点快搜，拿到一条能直接进详情页的 Vod。
 * 不走完整 search（7 秒等慢站），每站 2.2 秒收口、最多 4 个关键词并发，后台补齐大卡迷你海报。
 */
export async function resolveRankingTitles(
  queries: RankingTitleQuery[],
  concurrency = 4
): Promise<(Vod | null)[]> {
  // 只走 CMS 直连站：脚本源 runtimeSearch 不带超时，榜单后台补片时会一直挂住
  const sites = cmsSites()
  const out: (Vod | null)[] = queries.map(() => null)
  if (!sites.length || !queries.length) return out

  const searchOne = async (q: RankingTitleQuery): Promise<Vod | null> => {
    const rawNames = (q.names ?? [])
      .map((s) =>
        cleanSearchKeyword(String(s ?? ''))
          .replace(/[〜～~]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
      )
      .filter(Boolean)
    let names = [...new Set(rawNames)].slice(0, 4)
    if (!names.length) return null
    if (q.translate) {
      const cn = await bangumiChineseName(names)
      if (cn && !names.includes(cn)) names = [cn, ...names].slice(0, 5)
    }
    const qKeys = new Set<string>()
    for (const n of names) for (const k of rankVariants(n)) qKeys.add(k)
    if (!qKeys.size) return null
    const qnorm = [...qKeys]
    const qFull = new Set(names.map((n) => rankNorm(n)).filter(Boolean))
    const qBase = new Set([...qFull].map((n) => stripSeasonName(n)).filter(Boolean))
    const wantYear = Number(String(q.year ?? '').match(/\d{4}/)?.[0]) || 0

    const pick = (all: Vod[]): Vod | null => {
      const seen = new Set<string>()
      let best: Vod | null = null
      let bestScore = -1
      for (const v of all) {
        if (!v?.name || !v.siteId || !v.vodId) continue
        if (/解说|影评|讲电影|盘电影|混剪|速看|一口气|reaction|预告|花絮/i.test(v.name)) continue
        const id = `${v.siteId}-${v.vodId}`
        if (seen.has(id)) continue
        seen.add(id)
        const cFull = rankNorm(v.name)
        if (!cFull) continue
        const cBase = stripSeasonName(cFull)
        let titleScore = 0
        if (qFull.has(cFull)) titleScore = 100
        else if (qBase.has(cBase)) titleScore = cFull === cBase ? 78 : 68
        else {
          for (const qk of qnorm) {
            if (qk.length >= 4 && cFull.length >= 4) {
              if (cFull.startsWith(qk) || qk.startsWith(cFull)) titleScore = Math.max(titleScore, 55)
              else if (cFull.includes(qk) || qk.includes(cFull)) titleScore = Math.max(titleScore, 25)
            }
          }
        }
        if (!titleScore) continue
        let score = titleScore
        const vy = vodYear(v)
        if (wantYear && vy) {
          if (wantYear === vy) score += 30
          else if (Math.abs(wantYear - vy) <= 1) score += 12
        }
        if (v.pic) score += 10
        if (score > bestScore) {
          bestScore = score
          best = v
        }
      }
      return best
    }

    for (const name of names) {
      const cacheKey = rankNorm(name)
      if (!cacheKey) continue
      const hit = rankingMatchCache.get(cacheKey)
      if (hit && Date.now() - hit.at < 30 * 60_000) {
        if (hit.vod) return hit.vod
        continue
      }
      try {
        const lists = await Promise.all(
          sites.map(async (site) => {
            try {
              return (await raceTimeout(searchAnyFast(site, name, 1600), 1800)) ?? ([] as Vod[])
            } catch {
              return [] as Vod[]
            }
          })
        )
        const best = pick(lists.flat())
        if (best) {
          if (rankingMatchCache.size > 160) {
            rankingMatchCache.delete(rankingMatchCache.keys().next().value as string)
          }
          rankingMatchCache.set(cacheKey, { at: Date.now(), vod: best })
          return best
        }
      } catch {
        /* 单个别名失败继续试下一个 */
      }
    }
    return null
  }

  let cursor = 0
  const worker = async (): Promise<void> => {
    while (true) {
      const i = cursor++
      if (i >= queries.length) return
      out[i] = await searchOne(queries[i])
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, concurrency), queries.length) }, () => worker())
  )
  return out
}

/* ------------------------------------------------------------ 详情 / 播放 */

/** 等一组候选里第一个真正带选集的详情，其余结果丢弃即可 */
function firstWithLines(jobs: Promise<VodDetail | null>[]): Promise<VodDetail | null> {
  if (!jobs.length) return Promise.resolve(null)
  return new Promise((resolve) => {
    let left = jobs.length
    let done = false
    for (const job of jobs) {
      job.then(
        (d) => {
          if (done) return
          if (d?.lines?.some((l) => l.episodes?.length)) {
            done = true
            resolve(d)
            return
          }
          left -= 1
          if (left === 0) {
            done = true
            resolve(null)
          }
        },
        () => {
          if (done) return
          left -= 1
          if (left === 0) {
            done = true
            resolve(null)
          }
        }
      )
    }
  })
}

/** 当前源拿不到选集时，按片名并行问所有站点，谁先搜到同名条目并返回选集就用谁（不等慢站） */
function fallbackDetail(name: string, skipSiteId: string, skipVodId: string): Promise<VodDetail | null> {
  const clean = name.trim()
  if (!clean) return Promise.resolve(null)
  const key = nameKey(clean)
  const sites = activeSites()
  if (!sites.length) return Promise.resolve(null)
  return new Promise((resolve) => {
    let left = sites.length
    let done = false
    const finish = (d: VodDetail | null): void => {
      if (done) return
      done = true
      resolve(d)
    }
    for (const site of sites) {
      const run = async (): Promise<VodDetail | null> => {
        const list = await searchAny(site, clean, 3500, 0)
        const matches = list
          .filter((v) => {
            if (v.siteId === skipSiteId && v.vodId === skipVodId) return false
            const nk = nameKey(v.name)
            return nk === key || nk.includes(key) || key.includes(nk)
          })
          .sort((a, b) => {
            const ae = nameKey(a.name) === key ? 0 : 1
            const be = nameKey(b.name) === key ? 0 : 1
            return ae - be
          })
        if (!matches.length) return null
        const jobs = matches.slice(0, 2).map((v) => detailAny(site, v.vodId).catch(() => null))
        return firstWithLines(jobs)
      }
      run().then(
        (d) => {
          if (done) return
          if (d?.lines?.some((l) => l.episodes?.length)) {
            finish(d)
            return
          }
          left -= 1
          if (left === 0) finish(null)
        },
        () => {
          if (done) return
          left -= 1
          if (left === 0) finish(null)
        }
      )
    }
  })
}

export async function detail(siteId: string, vodId: string, hintName = '', force = false): Promise<VodDetail | null> {
  const site = activeSites().find((s) => s.id === siteId)
  if (!site) throw new Error('站点不存在或已被禁用')
  const key = `detail:${siteId}:${vodId}`
  const ttl = 5 * 60_000
  const hit = cache.get(key)
  if (!force && hit && Date.now() - hit.at < ttl) {
    const old = hit.data as VodDetail | null
    if (old?.lines?.length) return old
    cache.delete(key)
  }

  const load = async (): Promise<VodDetail | null> => {
    let first: VodDetail | null = null
    let firstErr: unknown = null
    try {
      first = await detailAny(site, vodId)
    } catch (e) {
      firstErr = e
    }
    if (first?.lines?.some((l) => l.episodes?.length)) return first

    const name = first?.name || hintName
    const jobs: Promise<VodDetail | null>[] = []
    if (first) {
      // 同一个站点换一种接口参数再问一次（有的采集站只对 videolist 返回选集）
      jobs.push(detailAny(site, vodId, 'videolist').catch(() => null))
    } else {
      // 源站超时/报错：稍等重试一次，同时拿片名去其它站兜底
      jobs.push(
        new Promise<VodDetail | null>((resolve) => {
          window.setTimeout(() => {
            detailAny(site, vodId).then(resolve, () => resolve(null))
          }, 350)
        })
      )
    }
    if (name) jobs.push(fallbackDetail(name, siteId, vodId))
    const alt = await firstWithLines(jobs)
    if (alt?.lines?.some((l) => l.episodes?.length)) return alt
    if (first) return first
    throw firstErr ?? new Error('站点没返回选集')
  }

  const running = inflight.get(key)
  let data: VodDetail | null
  if (running) {
    data = (await running) as VodDetail
  } else {
    const job = load()
    inflight.set(key, job)
    try {
      data = await job
    } finally {
      inflight.delete(key)
    }
  }
  if (data?.lines?.length) cache.set(key, { at: Date.now(), data })
  return data
}

export async function playPayload(siteId: string, vodId: string, hintName = ''): Promise<PlayPayload> {
  const site = activeSites().find((s) => s.id === siteId)
  if (!site) return { detail: null, others: [], error: '站点不存在或已被禁用' }
  let vod: VodDetail | null = null
  try {
    vod = await detail(siteId, vodId, hintName)
  } catch (e) {
    return { detail: null, others: [], error: String((e as Error)?.message || '片源没响应') }
  }
  if (!vod) return { detail: null, others: [], error: '站点没返回这部影片' }
  const realSite = activeSites().find((s) => s.id === vod.siteId) || site
  return { detail: vod, others: [], siteApi: realSite.api }
}

export function otherSources(
  siteId: string,
  vodId: string,
  name: string,
  onPartial?: (list: Vod[]) => void
): Promise<Vod[]> {
  const clean = name.trim()
  if (!clean) return Promise.resolve([])
  const wantedKey = nameKey(clean)
  const pick = (bundles: VodBundle[]): Vod[] => {
    const bundle = bundles.find((b) => nameKey(b.name) === wantedKey)
    return (bundle?.items ?? []).filter((v) => !(v.siteId === siteId && v.vodId === vodId))
  }
  const emit = (bundles: VodBundle[]): void => {
    if (!onPartial) return
    const list = pick(bundles)
    if (!list.length) return
    try {
      onPartial(list)
    } catch {
      /* ignore callback error */
    }
  }
  try {
    return search(clean, emit)
      .then((bundles) => pick(bundles))
      .catch(() => [])
  } catch {
    return Promise.resolve([])
  }
}

/* ------------------------------------------------------------------ 片库 */

export function historyGroups(): HistoryGroup[] {
  const groups = new Map<string, HistoryGroup>()
  for (const item of libStore.get().history) {
    const key = nameKey(item.name)
    const g = groups.get(key)
    if (!g) {
      groups.set(key, { key, name: item.name, pic: item.pic, items: [item] })
    } else if (!g.pic) {
      g.pic = item.pic
      g.items.push(item)
    } else {
      g.items.push(item)
    }
  }
  const list = [...groups.values()]
  for (const g of list) g.items.sort((a, b) => b.updatedAt - a.updatedAt)
  return list.sort((a, b) => (b.items[0]?.updatedAt ?? 0) - (a.items[0]?.updatedAt ?? 0))
}

export function recordHistory(item: HistoryItem): HistoryItem[] {
  const now = Date.now()
  // 私密观看模式：进度只写隐私空间，不进普通历史 / 继续观看，也不推进普通追剧进度、不触发跨设备同步
  if (isPrivateModeActive()) {
    recordPrivateHistory({ ...item, updatedAt: now })
    return libStore.get().history
  }
  // 正在追的剧看到了新的集数：同步推进“已看”，首页/追剧页的红点能立刻消掉
  if (item.epIndex >= 0) {
    followsStore.update((list) =>
      list.map((f) => {
        if (f.siteId !== item.siteId || f.vodId !== item.vodId) return f
        const ep = item.epIndex + 1
        if (ep <= f.seenCount) return f
        const latest = Math.max(f.latestCount, ep)
        return {
          ...f,
          seenCount: ep,
          // 已经看到最新一集：红点自动消掉
          readCount: ep >= f.latestCount ? Math.max(f.readCount ?? 0, latest) : f.readCount,
          latestCount: latest,
          updatedAt: now
        }
      })
    )
  }
  const next = libStore.update((lib) => {
    const rest = lib.history.filter(
      (h) =>
        !(
          h.siteId === item.siteId &&
          h.vodId === item.vodId &&
          h.lineIndex === item.lineIndex &&
          h.epIndex === item.epIndex
        )
    )
    return { ...lib, history: [{ ...item, updatedAt: now }, ...rest].slice(0, 300) }
  }).history
  notifyLocalProgressChange()
  return next
}

export function removeHistory(siteId: string, vodId: string): HistoryItem[] {
  const now = Date.now()
  const before = libStore.get().history
  const removed = before.filter((h) => h.siteId === siteId && h.vodId === vodId)
  if (removed.length) {
    const next = libStore.update((lib) => {
      const tombstones: Record<string, number> = { ...(lib.tombstones ?? {}) }
      for (const h of removed) tombstones[histKeyOf(h)] = now
      return {
        ...lib,
        history: lib.history.filter((h) => !(h.siteId === siteId && h.vodId === vodId)),
        tombstones
      }
    }).history
    notifyLocalProgressChange()
    return next
  }
  return before
}

export function clearHistory(): void {
  const now = Date.now()
  const had = libStore.get().history.length > 0
  libStore.update((lib) => {
    const tombstones: Record<string, number> = { ...(lib.tombstones ?? {}) }
    for (const h of lib.history) tombstones[histKeyOf(h)] = now
    return { ...lib, history: [], tombstones }
  })
  if (had) notifyLocalProgressChange()
}

export function favorites(): FavoriteItem[] {
  return [...libStore.get().favorites].sort((a, b) => b.addedAt - a.addedAt)
}

export function addFavorite(item: FavoriteItem): FavoriteItem[] {
  // 隐私观看模式：收藏只进隐私空间，不污染普通收藏列表
  if (isPrivateModeActive()) {
    addPrivateFavorite(item)
    return favorites()
  }
  libStore.update((lib) => ({
    ...lib,
    favorites: [
      { ...item, addedAt: Date.now() },
      ...lib.favorites.filter((f) => !(f.siteId === item.siteId && f.vodId === item.vodId))
    ]
  }))
  return favorites()
}

export function removeFavorite(siteId: string, vodId: string): FavoriteItem[] {
  libStore.update((lib) => ({
    ...lib,
    favorites: lib.favorites.filter((f) => !(f.siteId === siteId && f.vodId === vodId))
  }))
  return favorites()
}

/* ------------------------------------------------------------------ 直播 */

export async function live(refresh = false): Promise<LiveGroup[]> {
  const key = 'live:all'
  if (refresh) cache.delete(key)
  return cached(key, 30 * 60_000, async () => {
    const sources = subsStore
      .get()
      .filter((s) => s.enabled)
      .flatMap((s) => s.live)
    const groups: LiveGroup[] = []
    // 内置央视 1~17 补充源放最前面：同名频道优先走这两年被验证可播的直链
    if (PRESET_CCTV.length) {
      groups.push({
        name: '内置源·央视频道',
        channels: PRESET_CCTV.map((c) => ({ ...c }))
      })
    }
    for (const src of sources) {
      try {
        const parsed = await loadLive(src.url)
        for (const g of parsed) groups.push({ name: `${src.name}·${g.name}`, channels: g.channels })
      } catch {
        /* 单个直播源挂掉不影响别的 */
      }
    }
    return groups
  })
}

/* -------------------------------------------------------------- 首次启动 */

/** 没有任何订阅时，落一条内置源；开启空壳模式时保持空订阅，不塞内置采集源 */
export function seedPreset(): void {
  if (getSettings().libraryMode) return
  if (subsStore.get().length > 0) return
  const stamp = Date.now()
  subsStore.set([
    {
      id: newId('sub'),
      name: '内置源 · 公开采集站',
      url: '',
      enabled: true,
      sites: PRESET_SITES.map((s) => ({
        id: s.key,
        name: s.name,
        api: s.api,
        enabled: true,
        syncedAt: stamp
      })),
      live: PRESET_LIVE,
      syncedAt: stamp
    }
  ])
}

/**
 * 工程版专属内置猫源：只有构建期通过 .internal-sources.json 注入了地址才生效。
 * 公共发布构建里 __INTERNAL_CATPAW_URL__ 恒为空字符串，不会创建这个订阅。
 */
/** 启动时把已保存订阅里被关闭的猫源 B 站短视频/课堂子源归位为关闭 */
export function enforceBlockedCatPawSites(): void {
  const current = subsStore.get()
  const next = normalizeBlockedCatPawSubs(current)
  if (next !== current) subsStore.set(next)
}

export async function ensureInternalCatPaw(): Promise<void> {
  enforceBlockedCatPawSites()
  const url = __INTERNAL_CATPAW_URL__
  if (!url) return
  const existing = subsStore.get().find((s) => s.url === url)
  if (existing) {
    if (existing.enabled && existing.sites.length === 0) {
      try {
        await syncSub(existing.id)
      } catch {
        /* 错误已写入订阅，后续手动同步或下次启动会重试 */
      }
    }
    return
  }
  const stamp = Date.now()
  const sub: Subscription = {
    id: newId('sub'),
    name: '内置猫源 · 工程版',
    url,
    enabled: true,
    sites: [],
    live: [],
    syncedAt: stamp,
    sourceType: 'catpaw'
  }
  subsStore.update((list) => (list.some((s) => s.url === url) ? list : [...list, sub]))
  try {
    await syncSub(sub.id)
  } catch {
    /* syncSub 已把错误写进订阅，下次启动或手动同步会重试 */
  }
}


