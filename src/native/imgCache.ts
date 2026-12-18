import { Capacitor } from '@capacitor/core'
import { Directory, Filesystem } from '@capacitor/filesystem'
import { httpBlob } from './http'

/**
 * 封面走原生网络层取回，再交给页面用 blob 渲染。
 *
 * 为什么要有这一层：安卓 / 鸿蒙的 WebView 对第三方图床的限制不一样——
 * 华为 ArkWeb 会拦明文 http 图、对某些 CDN 的 UA / Referer 校验更严，
 * 表现就是「有片名、没海报，只剩首字占位」。列表数据本身走的是 CapacitorHttp
 * （原生 OkHttp），所以数据能出来、图出不来。这里把图也搬到同一条通道上，
 * 由 OkHttp 去处理 UA、Referer、http/https、证书，WebView 只管画本地 blob。
 *
 * 现在封面同时落一份到应用缓存目录：切分类、重启后都先读本地文件，
 * 不再每次重新联网。内存里保留最近用过的 blob 地址，切回分类时可以同步命中，
 * 不经过「先灰一下再淡入」。
 */

const KEY = 'smx.img.native'
const MAX_MEM = 360
const DISK_DIR = 'smx-covers'
const DISK_INDEX_KEY = 'smx.cover.disk.v1'
const MAX_DISK = 700
const MAX_DISK_BYTES = 80 * 1024 * 1024
const MAX_ONE_BYTES = 6 * 1024 * 1024

interface DiskEntry {
  /** 缓存文件名（不含目录） */
  f: string
  /** 最近使用时间，用来淘汰最久没看的封面 */
  t: number
  /** 原图字节数，用于缓存统计和容量控制 */
  b: number
}

const mem = new Map<string, string>()
const pending = new Map<string, Promise<string>>()
const failed = new Set<string>()
let cacheGen = 0

function loadDiskIndex(): Record<string, DiskEntry> {
  try {
    const raw = localStorage.getItem(DISK_INDEX_KEY)
    if (!raw) return {}
    const obj = JSON.parse(raw) as Record<string, DiskEntry>
    if (!obj || typeof obj !== 'object') return {}
    const out: Record<string, DiskEntry> = {}
    for (const [u, e] of Object.entries(obj)) {
      if (e && typeof e.f === 'string' && e.f && typeof e.t === 'number') {
        out[u] = { f: e.f, t: e.t, b: Number(e.b) || 0 }
      }
    }
    return out
  } catch {
    return {}
  }
}

const disk = loadDiskIndex()
let diskSaveTimer: ReturnType<typeof setTimeout> | null = null

function saveDiskIndexNow(): void {
  if (diskSaveTimer) {
    clearTimeout(diskSaveTimer)
    diskSaveTimer = null
  }
  try {
    localStorage.setItem(DISK_INDEX_KEY, JSON.stringify(disk))
  } catch {
    /* 配额满了也不影响图片显示，只是下次要重新下 */
  }
}

function scheduleSaveDiskIndex(): void {
  if (diskSaveTimer) return
  diskSaveTimer = setTimeout(() => {
    diskSaveTimer = null
    try {
      localStorage.setItem(DISK_INDEX_KEY, JSON.stringify(disk))
    } catch {
      /* ignore */
    }
  }, 250)
}

/** 简单双哈希：同一 URL 永远落到同一个文件名 */
function hashUrl(url: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < url.length; i++) {
    const c = url.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 16777619)
    h2 = Math.imul(h2 ^ c, 2246822519)
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0')
}

function mimeOf(url: string): string {
  const m = /\.([a-z0-9]+)(?:$|[?#])/i.exec(url)
  const ext = m ? m[1].toLowerCase() : ''
  if (ext === 'png') return 'image/png'
  if (ext === 'webp') return 'image/webp'
  if (ext === 'gif') return 'image/gif'
  if (ext === 'avif') return 'image/avif'
  if (ext === 'bmp') return 'image/bmp'
  return 'image/jpeg'
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  const chunk = 0x8000
  let bin = ''
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(bin)
}

function base64ToBlob(data: string, type: string): Blob {
  const bin = atob(data)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type })
}

function rememberMem(url: string, blobUrl: string): void {
  const old = mem.get(url)
  if (old && old !== blobUrl) {
    try {
      URL.revokeObjectURL(old)
    } catch {
      /* ignore */
    }
  }
  mem.delete(url)
  mem.set(url, blobUrl)
  while (mem.size > MAX_MEM) {
    const oldest = mem.keys().next().value
    if (!oldest) break
    const oldUrl = mem.get(oldest)
    if (oldUrl) {
      try {
        URL.revokeObjectURL(oldUrl)
      } catch {
        /* ignore */
      }
    }
    mem.delete(oldest)
  }
}

function trimDisk(): void {
  const entries = Object.entries(disk)
  let bytes = 0
  for (const [, e] of entries) bytes += e.b || 0
  if (entries.length <= MAX_DISK && bytes <= MAX_DISK_BYTES) return
  entries.sort((a, b) => a[1].t - b[1].t)
  let count = entries.length
  for (const [url, e] of entries) {
    if (count <= MAX_DISK && bytes <= MAX_DISK_BYTES) break
    delete disk[url]
    count--
    bytes -= e.b || 0
    void Filesystem.deleteFile({ path: `${DISK_DIR}/${e.f}`, directory: Directory.Cache }).catch(() => {})
  }
  saveDiskIndexNow()
}

async function readDisk(url: string): Promise<string> {
  if (!Capacitor.isNativePlatform()) return ''
  const ent = disk[url]
  if (!ent) return ''
  try {
    const r = await Filesystem.readFile({ path: `${DISK_DIR}/${ent.f}`, directory: Directory.Cache })
    let blob: Blob
    if (typeof r.data === 'string') {
      blob = base64ToBlob(r.data, mimeOf(url))
    } else {
      blob = r.data
    }
    if (!blob.size) throw new Error('空缓存')
    const obj = URL.createObjectURL(blob)
    rememberMem(url, obj)
    ent.t = Date.now()
    scheduleSaveDiskIndex()
    return obj
  } catch {
    delete disk[url]
    scheduleSaveDiskIndex()
    return ''
  }
}

async function saveDisk(url: string, blob: Blob): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  if (blob.size <= 0 || blob.size > MAX_ONE_BYTES) return
  try {
    const buf = await blob.arrayBuffer()
    const f = hashUrl(url) + '.img'
    const data = arrayBufferToBase64(buf)
    await Filesystem.writeFile({
      path: `${DISK_DIR}/${f}`,
      data,
      directory: Directory.Cache,
      recursive: true
    })
    disk[url] = { f, t: Date.now(), b: blob.size }
    trimDisk()
    scheduleSaveDiskIndex()
  } catch {
    /* 写盘失败不影响本次显示，下次联网再试 */
  }
}

/** 是否已经切到「原生取图」模式（安卓端始终走原生通道，顺便享受落盘缓存） */
export function nativeImgMode(): boolean {
  if (Capacitor.isNativePlatform()) return true
  try {
    return localStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}

export function setNativeImgMode(on: boolean): void {
  try {
    localStorage.setItem(KEY, on ? '1' : '0')
  } catch {
    /* 隐私模式下写不进去就算了 */
  }
}

/** 同步取已经拿到过的 blob 地址（切分类/重挂载时直接出图，不再闪骨架） */
export function peekNativeImage(url: string): string {
  return mem.get(url) ?? ''
}

/** 是否已经在这台设备的封面磁盘缓存里 */
export function hasDiskCover(url: string): boolean {
  return Boolean(disk[url])
}

/** 同一个地址只下一次；成功返回 blob URL，失败返回空串 */
export async function nativeImage(url: string): Promise<string> {
  if (!Capacitor.isNativePlatform()) return ''
  if (!/^https?:\/\//i.test(url)) return ''
  if (failed.has(url)) return ''

  const hit = mem.get(url)
  if (hit) return hit

  const running = pending.get(url)
  if (running) return running

  const gen = cacheGen
  const holder: { job?: Promise<string> } = {}
  const job = (async (): Promise<string> => {
    try {
      const fromDisk = await readDisk(url)
      if (gen !== cacheGen) return ''
      if (fromDisk) return fromDisk
      const blob = await httpBlob(url, { timeout: 12000, retries: 1 })
      if (gen !== cacheGen) return ''
      if (!blob || !blob.size) throw new Error('空图')
      const obj = URL.createObjectURL(blob)
      rememberMem(url, obj)
      void saveDisk(url, blob)
      return obj
    } catch {
      failed.add(url)
      return ''
    } finally {
      if (pending.get(url) === holder.job) pending.delete(url)
    }
  })()
  holder.job = job

  pending.set(url, job)
  return job
}

/** 缓存占用统计：封面磁盘缓存文件数和字节数 */
export function coverCacheInfo(): { count: number; bytes: number } {
  let bytes = 0
  let count = 0
  for (const e of Object.values(disk)) {
    count++
    bytes += e.b || 0
  }
  return { count, bytes }
}

/** 清空内存封面 blob 缓存（维护诊断里的「清理封面缓存」） */
export function clearImageMem(): number {
  cacheGen++
  let n = 0
  for (const [, url] of mem) {
    try {
      URL.revokeObjectURL(url)
    } catch {
      /* ignore */
    }
    n++
  }
  mem.clear()
  failed.clear()
  pending.clear()
  return n
}

/** 清空磁盘封面缓存，返回清掉的封面数 */
export async function clearImageDisk(): Promise<number> {
  cacheGen++
  const n = Object.keys(disk).length
  for (const k of Object.keys(disk)) delete disk[k]
  saveDiskIndexNow()
  if (!Capacitor.isNativePlatform()) return n
  try {
    await Filesystem.rmdir({ path: DISK_DIR, directory: Directory.Cache, recursive: true })
  } catch {
    /* 目录本来就不存在也无所谓 */
  }
  return n
}

/** 手动重试某张图（给「全链认输」后的自愈用） */
export function forgetNativeFail(url: string): void {
  failed.delete(url)
}