import type { ReleaseItem, Site, SiteHealth, Vod } from '@shared/types'
import { classifyPlayFailure, playFailureMessage } from '@shared/playError'
import { JsonFile } from './store'
import { subsStore } from './stores'
import { detailSite, listSite } from './cms'
import { probeHtmlSite } from './htmlRules'
import { javaSpiderStatus, runtimeClasses, spiderRequest } from './runtime'
import { pythonSpiderStatus } from './pythonRuntime'
import { resolvePlayUrl } from './resolve'
import { checkMedia } from './mediaCheck'
import {
  bootSourceHealth,
  flushSourceHealth,
  recordHealthCheck,
  type HealthCheckInput
} from './sourceHealth'
import { clearImageDisk, clearImageMem, coverCacheInfo } from './imgCache'
import { saf } from './saf'
import { listReleases } from './update'

interface CrashEntry {
  at: number
  msg: string
  stack?: string
}

const crashStore = new JsonFile<CrashEntry[]>('crash-log.json', [])
let crashLoaded = false
let crashTimer: ReturnType<typeof setTimeout> | null = null

function persistCrash(): void {
  if (crashTimer) return
  crashTimer = setTimeout(() => {
    crashTimer = null
    void crashStore.flush()
  }, 1200)
}

function recordCrash(msg: string, stack?: string): void {
  if (!crashLoaded) return
  crashStore.update((list) => [{ at: Date.now(), msg: msg.slice(0, 500), stack: (stack || '').slice(0, 2000) }, ...list].slice(0, 50))
  persistCrash()
}

export async function installCrashLogging(): Promise<void> {
  if (crashLoaded) return
  await crashStore.load([])
  crashLoaded = true
  try {
    window.addEventListener('error', (e) => {
      recordCrash(e.message || '脚本错误', e.error?.stack)
    })
    window.addEventListener('unhandledrejection', (e) => {
      const r = e.reason
      recordCrash(r?.message ? String(r.message) : String(r), r?.stack)
    })
  } catch {
    /* 非浏览器环境 */
  }
}

export function listCrashLog(): CrashEntry[] {
  return crashStore.get()
}

export async function clearCrashLog(): Promise<void> {
  crashStore.set([])
  await crashStore.flush()
}

export async function exportCrashLog(): Promise<{ ok: boolean; name?: string; error?: string }> {
  const rows = crashStore.get()
  const text = rows.length
    ? rows
        .map((r) => `[${new Date(r.at).toLocaleString()}] ${r.msg}${r.stack ? `\n${r.stack}` : ''}`)
        .join('\n\n')
    : '暂无崩溃日志'
  const d = new Date()
  const name = `moviesmx-crash-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.txt`
  const r = await saf.saveText({ name, mime: 'text/plain', content: text })
  return r.ok ? { ok: true, name: r.name } : { ok: false, error: r.error || '导出失败' }
}

function refererOf(api: string): string | undefined {
  try {
    return api ? `${new URL(api).origin}/` : undefined
  } catch {
    return undefined
  }
}

function isCmsSite(site: Site): boolean {
  return !site.kind || site.kind === 'cms'
}

/**
 * 片源健康体检：
 * 1. 接口测活：拉最近更新，记录耗时 / 错误
 * 2. 采样播放：从前 5 条里随机取 1 条，详情 → 解析 → m3u8/首分片预检
 * 3. 持久化到 source-health.json，连续两次失败自动隐藏；同步回调进度给设置页
 */
export async function siteHealth(
  onProgress?: (done: number, total: number, current: SiteHealth) => void
): Promise<SiteHealth[]> {
  await bootSourceHealth()
  const targets: { site: Site; subId: string; subName: string }[] = []
  for (const sub of subsStore.get()) {
    if (!sub.enabled) continue
    for (const site of sub.sites) {
      if (site.enabled) targets.push({ site, subId: sub.id, subName: sub.name })
    }
  }

  const out: SiteHealth[] = new Array(targets.length)
  let idx = 0
  let done = 0

  const probeOne = async (site: Site, subId: string, subName: string): Promise<SiteHealth> => {
    const base = {
      id: site.id,
      name: site.name,
      siteName: subName,
      api: String(site.api || ''),
      subId,
      kind: site.kind || 'cms'
    }
    if (site.kind === 'html') {
      const r = await probeHtmlSite(site, 8000)
      return recordHealthCheck({
        ...base,
        runtime: 'html',
        runtimeOk: true,
        runtimeError: '内置 HTML 规则解析器',
        apiOk: r.ok,
        apiMs: r.ms,
        apiError: r.ok ? undefined : r.error,
        ok: r.ok,
        ms: r.ms,
        error: r.ok ? undefined : r.error
      })
    }
    if (site.kind === 'python') {
      const st = await pythonSpiderStatus()
      if (!st.ok) {
        const msg = st.error || 'Python 运行时未就绪'
        return recordHealthCheck({
          ...base,
          runtime: 'python',
          runtimeOk: false,
          runtimeError: msg,
          apiOk: false,
          apiMs: 0,
          apiError: msg,
          ok: false,
          ms: 0,
          error: msg
        })
      }
      const t0 = Date.now()
      try {
        await runtimeClasses(site)
        const ms = Date.now() - t0
        return recordHealthCheck({
          ...base,
          runtime: 'python',
          runtimeOk: true,
          runtimeError: `Python ${st.python || ''} 运行时已就绪`.trim(),
          apiOk: true,
          apiMs: ms,
          ok: true,
          ms
        })
      } catch (e) {
        const ms = Date.now() - t0
        const msg = String((e as Error)?.message ?? e ?? 'Python 片源初始化失败')
        return recordHealthCheck({
          ...base,
          runtime: 'python',
          runtimeOk: true,
          runtimeError: `Python ${st.python || ''} 运行时已就绪`.trim(),
          apiOk: false,
          apiMs: ms,
          apiError: msg,
          ok: false,
          ms,
          error: msg
        })
      }
    }
    if (site.kind === 'jar') {
      const st = await javaSpiderStatus()
      if (!st.ok) {
        const msg = st.error || 'Java Spider 运行时未就绪'
        return recordHealthCheck({
          ...base,
          runtime: 'java',
          runtimeOk: false,
          runtimeError: msg,
          apiOk: false,
          apiMs: 0,
          apiError: msg,
          ok: false,
          ms: 0,
          error: msg
        })
      }
      const t0 = Date.now()
      try {
        await spiderRequest(site, 'home', {})
        const ms = Date.now() - t0
        return recordHealthCheck({
          ...base,
          runtime: 'java',
          runtimeOk: true,
          runtimeError: `Java Spider 已就绪${st.version ? `（${st.version}）` : ''}`,
          apiOk: true,
          apiMs: ms,
          ok: true,
          ms
        })
      } catch (e) {
        const ms = Date.now() - t0
        const msg = String((e as Error)?.message ?? e ?? 'Java Spider 初始化失败')
        return recordHealthCheck({
          ...base,
          runtime: 'java',
          runtimeOk: true,
          runtimeError: `Java Spider 已就绪${st.version ? `（${st.version}）` : ''}`,
          apiOk: false,
          apiMs: ms,
          apiError: msg,
          ok: false,
          ms,
          error: msg
        })
      }
    }
    if (!isCmsSite(site)) {
      const isNode = site.kind === 'drpy' || site.kind === 'catvod' || site.kind === 'xbpq' || site.kind === 'catpaw'
      const input: HealthCheckInput = {
        ...base,
        skipped: true,
        ok: true,
        ms: 0,
        runtime: isNode ? 'node' : site.kind === 'm3u' ? 'native' : 'none',
        ...(isNode ? { runtimeOk: true, runtimeError: '内置 Node 脚本运行时（按需启动，不参与 CMS 测活）' } : {})
      }
      return recordHealthCheck(input)
    }

    const t0 = Date.now()
    let apiOk = false
    let apiMs = 0
    let apiError = ''
    let apiStatus: number | undefined
    let list: Vod[] = []
    const apiCheckedAt = Date.now()
    try {
      list = await listSite(site, 1, undefined, 6500)
      apiMs = Date.now() - t0
      apiOk = true
    } catch (e) {
      apiMs = Date.now() - t0
      const raw = String((e as Error)?.message ?? e ?? '连接失败')
      const info = classifyPlayFailure('api', raw)
      apiError = info.message
      const sm = /(?:HTTP\s*)?(\d{3})\b/i.exec(raw)
      if (sm) apiStatus = Number(sm[1])
    }

    let playOk: boolean | null = null
    let playMs: number | undefined
    let playError: string | undefined
    let playSampleName: string | undefined
    let probeAttempts = 0
    let probeHits = 0

    if (apiOk && list.length === 0) {
      playOk = false
      playError = playFailureMessage('resolve', '接口返回空列表，解析为空')
      apiError = playError
    } else if (apiOk && list.length > 0) {
      const pickFrom = list.slice(0, Math.min(5, list.length))
      const sample = pickFrom[Math.floor(Math.random() * pickFrom.length)] ?? list[0]!
      playSampleName = sample.name
      const referer = refererOf(String(site.api || ''))
      const p0 = Date.now()
      probeAttempts = 1
      try {
        const d = await detailSite(site, sample.vodId)
        if (!d) throw new Error('解析为空：片源没返回详情')
        const ep = d.lines?.flatMap((l) => l.episodes ?? []).find((e) => e?.url)
        if (!ep?.url) throw new Error('解析为空：片源没返回选集')
        const resolved = await resolvePlayUrl(ep.url, referer)
        if (!resolved.ok || !resolved.url) throw new Error(playFailureMessage('resolve', resolved.error || '没有返回播放地址'))
        const check = await checkMedia(resolved.url, referer)
        if (!check.ok) {
          const raw = check.blocked
            ? `m3u8 403：CDN 拒绝本机 IP（${check.error || '连接被重置'}）`
            : check.error || '播放地址无法访问'
          throw new Error(playFailureMessage('preflight', raw))
        }
        playOk = true
        probeHits = 1
        playMs = Date.now() - p0
      } catch (e) {
        playOk = false
        playMs = Date.now() - p0
        const msg = String((e as Error)?.message ?? e ?? '播放失败')
        const already = /^(m3u8 403|解析为空|播放地址 404|播放列表无效|播放列表超时|播放地址异常|播放地址无法访问)[:：]/.test(msg)
        playError = already ? msg : playFailureMessage('resolve', msg)
      }
    }

    const ok = apiOk && playOk === true
    const error = !apiOk ? apiError : playOk === false ? playError || '播放探测失败' : undefined
    const input: HealthCheckInput = {
      ...base,
      apiOk,
      apiStatus,
      apiMs,
      apiError: apiOk ? (apiError || undefined) : apiError || '接口无法访问',
      apiCheckedAt,
      playOk,
      playMs,
      playError,
      playSampleName,
      probeAttempts,
      probeHits,
      ok,
      ms: apiMs + (playMs || 0),
      error
    }
    return recordHealthCheck(input)
  }

  const worker = async (): Promise<void> => {
    for (;;) {
      const i = idx++
      if (i >= targets.length) return
      const target = targets[i]!
      let rec: SiteHealth
      try {
        rec = await probeOne(target.site, target.subId, target.subName)
      } catch (e) {
        const msg = String((e as Error)?.message ?? '测源异常')
        rec = recordHealthCheck({
          id: target.site.id,
          name: target.site.name,
          siteName: target.subName,
          api: String(target.site.api || ''),
          subId: target.subId,
          kind: target.site.kind || 'cms',
          ok: false,
          ms: 0,
          error: msg,
          apiOk: false,
          apiError: msg
        })
      }
      out[i] = rec
      done++
      try {
        onProgress?.(done, targets.length, rec)
      } catch {
        /* 回调异常不影响测源 */
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(4, targets.length) }, () => worker()))
  await flushSourceHealth()
  return out.filter(Boolean)
}

const CACHE_KEYS = [
  'moviesmx:home-cache',
  'moviesmx.classes.v1',
  'moviesmx.mix.v1',
  'moviesmx.mix.try',
  'moviesmx:bad-cdn'
]

export function cacheInfo(): { keys: number; bytes: number; images: number } {
  let bytes = 0
  let keys = 0
  for (const k of CACHE_KEYS) {
    try {
      const v = localStorage.getItem(k)
      if (v != null) {
        keys++
        bytes += v.length * 2
      }
    } catch {
      /* ignore */
    }
  }
  const covers = coverCacheInfo()
  return { keys, bytes: bytes + covers.bytes, images: covers.count }
}

export async function clearAppCaches(): Promise<{ clearedKeys: number; clearedImages: number; message: string }> {
  let clearedKeys = 0
  for (const k of CACHE_KEYS) {
    try {
      if (localStorage.getItem(k) != null) {
        localStorage.removeItem(k)
        clearedKeys++
      }
    } catch {
      /* ignore */
    }
  }
  const clearedMemory = clearImageMem()
  const clearedDisk = await clearImageDisk()
  const clearedImages = clearedMemory + clearedDisk
  try {
    if ('caches' in window) {
      const names = await caches.keys()
      await Promise.all(names.map((n) => caches.delete(n)))
    }
  } catch {
    /* WebView 可能没有 CacheStorage */
  }
  return {
    clearedKeys,
    clearedImages,
    message: `已清理 ${clearedKeys} 项片单缓存、${clearedImages} 张封面缓存`
  }
}

export async function allReleases(): Promise<ReleaseItem[]> {
  return listReleases()
}
