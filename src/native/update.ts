import type { ReleaseItem, ReleaseList, ReleaseRepo, UpdateInfo } from '@shared/types'
import { httpJson } from './http'

/**
 * 从 GitHub 查最新版本（公开仓库，匿名 API 即可，60 次/小时够用）。
 *
 * 版本来源优先级：
 * 1. 最新 Release 的 tag（发版标准做法：打 tag + 建 Release，正文写更新说明、附 APK）
 * 2. 没有 Release 时退回最新 tag
 * 3. 都没有 → 视为已最新
 *
 * 安卓没有应用内下载安装（平板装 APK 交给系统），所以这里只负责「有没有新版本」。
 */
const REPO = 'sunmanxu/MovieSMX-Android'
const API = `https://api.github.com/repos/${REPO}`
export const RELEASES_URL = `https://github.com/${REPO}/releases/latest`

/** 差分包最多占完整包的 55%，再大就直接下完整包，别为了差几分钱多一套合成风险 */
export const PATCH_MAX_RATIO = 0.55

/** 版本号转数字数组：v1.2.3 → [1,2,3] */
function parseVer(v: string): number[] {
  return String(v)
    .replace(/^v/i, '')
    .split(/[.+-]/)
    .map((x) => parseInt(x, 10) || 0)
}

/** 比较版本：a>b 返回 1，相等 0，a<b 返回 -1 */
export function cmpVer(a: string, b: string): number {
  const A = parseVer(a)
  const B = parseVer(b)
  const n = Math.max(A.length, B.length)
  for (let i = 0; i < n; i++) {
    const d = (A[i] ?? 0) - (B[i] ?? 0)
    if (d !== 0) return d > 0 ? 1 : -1
  }
  return 0
}

type Res = { reachable: boolean; data: unknown }

async function getJson(url: string, ms = 9000): Promise<Res> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), ms)
  try {
    const r = await fetch(url, {
      signal: ctl.signal,
      cache: 'no-store',
      headers: { Accept: 'application/vnd.github+json' }
    })
    if (!r.ok) return { reachable: true, data: null }
    return { reachable: true, data: await r.json() }
  } catch {
    return { reachable: false, data: null }
  } finally {
    clearTimeout(timer)
  }
}

interface GhRelease {
  tag_name?: string
  name?: string
  body?: string
  published_at?: string
  html_url?: string
  assets?: {
    name?: string
    browser_download_url?: string
    size?: number
    download_count?: number
  }[]
}
interface GhTag {
  name?: string
}

/** 三个客户端仓库：电脑端、安卓融合端、TV 端共用一套版本列表逻辑 */
const RELEASE_REPOS: Record<ReleaseRepo, string> = {
  pc: 'sunmanxu/MovieSMX',
  phone: REPO,
  tv: 'sunmanxu/MovieSMX-TV'
}
const RELEASE_LIMIT = 12
const RELEASE_CACHE_MS = 10 * 60_000
const releaseCache = new Map<ReleaseRepo, { at: number; list: ReleaseList }>()
/** 兼容老版本：这些内部编号的 Release 不再列出来 */
const LEGACY_TAGS = new Set(['v2.2.0', 'v2.2.1', 'v2.1.0', 'v2.0.0'])

/** release 正文是 Markdown，扒成能直接显示的多行纯文本 */
function mdNotes(md: string): string {
  let s = md.replace(/\r\n/g, '\n')
  s = s.replace(/```[\s\S]*?```/g, '')
  s = s.replace(/^#{1,6}\s+/gm, '')
  s = s.replace(/^\s*[-*+]\s+/gm, '· ')
  s = s.replace(/^\s*>\s*/gm, '')
  s = s.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/__([^_]+)__/g, '$1')
  s = s.replace(/`([^`]+)`/g, '$1')
  s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  s = s.split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).join('\n')
  return s.replace(/\n{3,}/g, '\n\n').trim().slice(0, 2600)
}

/** 正文开头那行通常就是版本号，跟左边标签重复了，去掉 */
function stripTagLine(notes: string, tag: string): string {
  const esc = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const lines = notes.split('\n')
  const first = (lines[0] ?? '').trim()
  if (new RegExp(`^(#{1,6}\\s*)?${esc}[：:。.\\s]*$`).test(first)) lines.shift()
  let s = lines.join('\n')
  s = s.replace(new RegExp(`^[^\\n。：]{0,12}?${esc}[。.：:\\s]+`), '')
  return s.replace(/^\n+/, '')
}

/** 国内直连 api.github.com 常超时，直连与镜像并发试，谁先回来用谁 */
async function fetchReleaseArray(apiUrl: string): Promise<{ list: unknown[]; error: string }> {
  const wraps: ((u: string) => string)[] = [
    (u) => u,
    (u) => `https://gh-proxy.com/${u}`,
    (u) => `https://ghfast.top/${u}`,
    (u) => `https://ghproxy.net/${u}`,
    (u) => `https://github.moeyy.xyz/${u}`
  ]
  return new Promise((resolve) => {
    let pending = wraps.length
    let lastError = ''
    let finished = false
    const done = (list: unknown[], error: string): void => {
      if (finished) return
      finished = true
      resolve({ list, error })
    }
    for (const wrap of wraps) {
      void httpJson<unknown>(wrap(apiUrl), {
        timeout: 8000,
        headers: { Accept: 'application/vnd.github+json' }
      })
        .then((data) => {
          if (!Array.isArray(data)) throw new Error('返回格式不对')
          done(data, '')
        })
        .catch((e) => {
          lastError = String((e as Error)?.message || '')
          pending--
          if (pending === 0) {
            const msg = /403|429|rate limit/i.test(lastError)
              ? 'GitHub 限流了'
              : /404/.test(lastError)
                ? '仓库不存在或还没发版'
                : '连不上 GitHub'
            done([], msg)
          }
        })
    }
  })
}

/** 拉某个客户端仓库的全部可下载版本（带下载次数、日期、清理后的更新说明） */
export async function listClientReleases(which: ReleaseRepo, force = false): Promise<ReleaseList> {
  const repo = RELEASE_REPOS[which] ?? REPO
  const base: ReleaseList = {
    ok: false,
    repo,
    pageUrl: `https://github.com/${repo}/releases`,
    items: []
  }
  const hit = releaseCache.get(which)
  if (!force && hit && Date.now() - hit.at < RELEASE_CACHE_MS) return hit.list

  const apiUrl = `https://api.github.com/repos/${repo}/releases?per_page=${RELEASE_LIMIT}`
  const { list, error } = await fetchReleaseArray(apiUrl)
  if (!list.length) return { ...base, error: error || '没有可下载的版本' }

  const wantExe = which === 'pc'
  try {
    const items = (list as GhRelease[])
      .map((r): ReleaseItem | null => {
        const tag = String(r.tag_name ?? '').trim()
        const assets = Array.isArray(r.assets) ? r.assets : []
        const usable = assets.filter((a) => {
          const name = String(a.name ?? '')
          return wantExe ? /\.(exe|zip)$/i.test(name) : /\.apk$/i.test(name)
        })
        if (!tag || (wantExe && LEGACY_TAGS.has(tag)) || !usable.length) return null
        const pick =
          (wantExe ? usable.find((a) => /\.exe$/i.test(String(a.name ?? ''))) : undefined) ??
          usable[0]
        const assetName = String(pick.name ?? '')
        const assetUrl = String(pick.browser_download_url ?? '')
        const size = Number(pick.size ?? 0) || 0
        const downloads = usable.reduce((n, a) => n + (Number(a.download_count) || 0), 0)
        const title = String(r.name || tag)
        return {
          tag,
          title,
          name: title,
          publishedAt: String(r.published_at ?? ''),
          notes: stripTagLine(mdNotes(String(r.body ?? '')), tag),
          url: String(r.html_url ?? ''),
          size,
          assetName,
          assetUrl,
          apkName: assetName,
          apkUrl: assetUrl,
          kind: wantExe ? (/\.exe$/i.test(assetName) ? 'exe' : 'zip') : 'apk',
          downloads
        }
      })
      .filter((x): x is ReleaseItem => Boolean(x))
      .slice(0, RELEASE_LIMIT)

    if (!items.length) return { ...base, error: '这个仓库还没有可下载的版本' }
    const result: ReleaseList = { ok: true, repo, pageUrl: base.pageUrl, items }
    releaseCache.set(which, { at: Date.now(), list: result })
    return result
  } catch {
    return { ...base, error: '解析版本列表失败' }
  }
}

/** 全部历史版本（维护诊断页用） */
export async function listReleases(): Promise<ReleaseItem[]> {
  const r = await listClientReleases('phone', true)
  return r.items
}

export async function checkUpdate(current: string): Promise<UpdateInfo> {
  const cur = String(current || '0.1.0').replace(/^v/i, '')

  const rel = await getJson(`${API}/releases/latest`)
  const r = rel.data as GhRelease | null
  if (r && r.tag_name) {
    const latest = String(r.tag_name).replace(/^v/i, '')
    const assets = r.assets ?? []
    const asset = assets.find((a) => /\.apk$/i.test(String(a.name ?? '')))
    const patchName = `MovieSMX-Android-v${cur}-to-v${latest}.patch`.toLowerCase()
    const patch = assets.find((a) => String(a.name ?? '').toLowerCase() === patchName)
    const fullSize = Number(asset?.size ?? 0) || 0
    const patchSize = Number(patch?.size ?? 0) || 0
    const usePatch =
      !!patch?.browser_download_url &&
      patchSize > 0 &&
      fullSize > 0 &&
      patchSize < fullSize * PATCH_MAX_RATIO
    return {
      ok: true,
      current: cur,
      latest,
      hasUpdate: cmpVer(latest, cur) > 0,
      notes: r.body ?? '',
      publishedAt: r.published_at ?? '',
      assetName: asset?.name,
      assetUrl: asset?.browser_download_url,
      size: asset?.size,
      patchName: usePatch ? patch?.name : undefined,
      patchUrl: usePatch ? patch?.browser_download_url : undefined,
      patchSize: usePatch ? patchSize : undefined
    }
  }

  const tg = await getJson(`${API}/tags`)
  const list = Array.isArray(tg.data) ? (tg.data as GhTag[]) : []
  const names = list
    .map((t) => String(t.name ?? ''))
    .filter((n) => /^v?\d+\.\d+/.test(n))
    .sort((a, b) => cmpVer(b, a))
  if (names.length) {
    const latest = names[0].replace(/^v/i, '')
    return { ok: true, current: cur, latest, hasUpdate: cmpVer(latest, cur) > 0 }
  }

  // 两个接口都没答复 = 网络不通；答复了但没数据 = 仓库还没发过版
  if (!rel.reachable && !tg.reachable) {
    return { ok: false, current: cur, error: '连不上 GitHub' }
  }
  return { ok: true, current: cur, hasUpdate: false }
}
