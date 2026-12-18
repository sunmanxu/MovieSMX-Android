import type { ReleaseItem, SiteHealth } from '@shared/types'
import { JsonFile } from './store'
import { subsStore } from './stores'
import { activeSites } from './service'
import { httpRequestText } from './http'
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

/** 数据源健康探测：并发 4 路，5 秒超时 */
export async function siteHealth(): Promise<SiteHealth[]> {
  const siteNames = new Map<string, string>()
  for (const sub of subsStore.get()) {
    for (const s of sub.sites) siteNames.set(s.id, sub.name)
  }
  const sites = activeSites()
  const out: SiteHealth[] = new Array(sites.length)
  let idx = 0
  async function worker(): Promise<void> {
    while (true) {
      const i = idx++
      if (i >= sites.length) return
      const s = sites[i]!
      const api = String(s.api || '')
      const url = api.includes('?') ? `${api}&ac=list` : `${api}?ac=list`
      const t0 = Date.now()
      try {
        const r = await httpRequestText(url, 'GET', { timeout: 5000 })
        const ok = r.status >= 200 && r.status < 300 && r.text.trim().length > 0
        out[i] = {
          id: s.id,
          name: s.name,
          siteName: siteNames.get(s.id) || '',
          api,
          ok,
          ms: Date.now() - t0,
          error: ok ? undefined : r.status >= 300 ? `HTTP ${r.status}` : '空响应'
        }
      } catch (e) {
        out[i] = {
          id: s.id,
          name: s.name,
          siteName: siteNames.get(s.id) || '',
          api,
          ok: false,
          ms: Date.now() - t0,
          error: (e as Error)?.message || '连接失败'
        }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, sites.length) }, () => worker()))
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