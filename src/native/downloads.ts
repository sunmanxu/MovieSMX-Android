import { Capacitor, registerPlugin } from '@capacitor/core'
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'
import type { DownloadTask } from '@shared/types'
import { JsonFile } from './store'
import { newId } from './stores'
import { httpBuffer, httpText } from './http'
import { resolvePlayUrl } from './resolve'
import * as svc from './service'
import { getSettings } from './stores'
import { clearDownloadNotify, networkStatus, notifyDownload } from './shell'

interface FileDownloadApi {
  start(o: { id: string; url: string; referer?: string }): Promise<{ ok: boolean; error?: string }>
  progress(o: { id: string }): Promise<{
    exists: boolean
    status?: 'running' | 'done' | 'error' | 'cancelled'
    done?: number
    total?: number
    speed?: number
    path?: string
    error?: string
  }>
  cancel(o: { id: string }): Promise<void>
  remove(o: { id: string }): Promise<void>
}

const FileDownload = registerPlugin<FileDownloadApi>('FileDownload')
export const downloadStore = new JsonFile<DownloadTask[]>('downloads.json', [])

let activeId = ''
let cancelFlag = false
let pumpScheduled = false

export async function bootDownloads(): Promise<void> {
  await downloadStore.load([])
  // 上次被杀进程时还在跑的任务归回队列，打开 App 后继续
  downloadStore.update((list) =>
    list.map((t) => (t.status === 'running' ? { ...t, status: 'queued', speed: 0 } : t))
  )
  schedulePump(600)
}

export function listDownloads(): DownloadTask[] {
  return [...downloadStore.get()].sort((a, b) => b.createdAt - a.createdAt)
}

function patchTask(id: string, patch: Partial<DownloadTask>): void {
  downloadStore.update((list) =>
    list.map((t) => (t.id === id ? { ...t, ...patch, updatedAt: Date.now() } : t))
  )
}

function schedulePump(delay = 50): void {
  if (pumpScheduled) return
  pumpScheduled = true
  setTimeout(() => {
    pumpScheduled = false
    void pump()
  }, delay)
}

export async function enqueueDownloads(input: {
  siteId: string
  siteName: string
  vodId: string
  name: string
  pic: string
  lineIndex: number
  epIndexes: number[]
  epNames?: string[]
}): Promise<{ ok: boolean; added: number; error?: string }> {
  if (!input.epIndexes.length) return { ok: false, added: 0, error: '没有选择集数' }
  const cur = downloadStore.get()
  let added = 0
  const maxPos = cur.reduce((m, t) => Math.max(m, Number(t.queuePos ?? t.createdAt) || 0), 0)
  let queueCursor = Math.max(Date.now(), maxPos + 1)
  const next = cur.slice()
  for (const epIndex of input.epIndexes) {
    const dup = next.find(
      (t) =>
        t.siteId === input.siteId &&
        t.vodId === input.vodId &&
        t.lineIndex === input.lineIndex &&
        t.epIndex === epIndex &&
        t.status !== 'error'
    )
    if (dup) continue
    next.push({
      id: newId('dl'),
      siteId: input.siteId,
      siteName: input.siteName,
      vodId: input.vodId,
      name: input.name,
      pic: input.pic,
      lineIndex: input.lineIndex,
      epIndex,
      epName: input.epNames?.[epIndex] || `第 ${epIndex + 1} 集`,
      status: 'queued',
      progress: 0,
      doneBytes: 0,
      totalBytes: 0,
      speed: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      queuePos: queueCursor++
    })
    added++
  }
  downloadStore.set(next)
  await downloadStore.flush()
  schedulePump()
  return { ok: true, added }
}

export async function retryDownload(id: string): Promise<void> {
  patchTask(id, { status: 'queued', error: '', progress: 0, doneBytes: 0, speed: 0 })
  await downloadStore.flush()
  schedulePump()
}

export async function pauseDownload(id: string): Promise<void> {
  if (activeId === id) {
    cancelFlag = true
    try {
      await FileDownload.cancel({ id })
    } catch {
      /* ignore */
    }
  }
  patchTask(id, { status: 'paused', speed: 0, error: '' })
  await downloadStore.flush()
  void clearDownloadNotify(id)
}

export async function removeDownload(id: string): Promise<DownloadTask[]> {
  if (activeId === id) {
    cancelFlag = true
    try {
      await FileDownload.cancel({ id })
    } catch {
      /* ignore */
    }
    activeId = ''
  }
  downloadStore.update((list) => list.filter((t) => t.id !== id))
  await downloadStore.flush()
  try {
    await FileDownload.remove({ id })
  } catch {
    /* ignore */
  }
  try {
    await Filesystem.rmdir({ path: `downloads/${id}`, directory: Directory.Data, recursive: true })
  } catch {
    /* 没有这个目录也正常 */
  }
  return listDownloads()
}

export function clearDoneDownloads(): Promise<DownloadTask[]> {
  return (async () => {
    const done = downloadStore.get().filter((t) => t.status === 'done')
    for (const t of done) await removeDownload(t.id)
    return listDownloads()
  })()
}

/** 调整排队顺序：dir=-1 提前，dir=1 延后（只在 queued 任务之间交换） */
export async function moveDownload(id: string, dir: number): Promise<DownloadTask[]> {
  const list = downloadStore.get()
  const queued = list
    .filter((t) => t.status === 'queued')
    .sort((a, b) => (Number(a.queuePos ?? a.createdAt) || 0) - (Number(b.queuePos ?? b.createdAt) || 0))
  const idx = queued.findIndex((t) => t.id === id)
  const swapIdx = idx + (dir < 0 ? -1 : 1)
  if (idx < 0 || swapIdx < 0 || swapIdx >= queued.length) return listDownloads()
  const a = queued[idx]!
  const b = queued[swapIdx]!
  const ap = Number(a.queuePos ?? a.createdAt) || 0
  const bp = Number(b.queuePos ?? b.createdAt) || 0
  downloadStore.set(
    list.map((t) => {
      if (t.id === a.id) return { ...t, queuePos: bp, updatedAt: Date.now() }
      if (t.id === b.id) return { ...t, queuePos: ap, updatedAt: Date.now() }
      return t
    })
  )
  await downloadStore.flush()
  schedulePump()
  return listDownloads()
}

/** 看完一集后按设置自动清理离线缓存；返回是否清理了 */
export async function cleanupWatched(taskId: string): Promise<boolean> {
  if (!getSettings().autoCleanWatched) return false
  const t = downloadStore.get().find((x) => x.id === taskId)
  if (!t || t.status !== 'done') return false
  await removeDownload(taskId)
  return true
}

/** 供下载页主动唤醒队列（如从后台回前台、网络恢复） */
export function kickDownloads(): void {
  schedulePump(30)
}

export function exportDownloads(): DownloadTask[] {
  return downloadStore.get()
}

export async function importDownloads(list: unknown): Promise<number> {
  if (!Array.isArray(list)) return 0
  const cur = downloadStore.get()
  const map = new Map(cur.map((t) => [t.id, t]))
  for (const raw of list) {
    const t = raw as Partial<DownloadTask>
    if (!t || !t.id) continue
    if (!map.has(t.id)) {
      map.set(t.id, {
        ...(t as DownloadTask),
        status: t.status === 'running' ? 'queued' : t.status || 'error'
      })
    }
  }
  downloadStore.set(Array.from(map.values()))
  await downloadStore.flush()
  schedulePump()
  return downloadStore.get().length
}

function bufToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  let out = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(out)
}

async function pump(): Promise<void> {
  if (activeId) return
  const next = downloadStore
    .get()
    .filter((t) => t.status === 'queued')
    .sort(
      (a, b) =>
        (Number(a.queuePos ?? a.createdAt) || 0) - (Number(b.queuePos ?? b.createdAt) || 0) ||
        a.createdAt - b.createdAt
    )[0]
  if (!next) return
  if (getSettings().downloadWifiOnly) {
    const net = await networkStatus()
    if (!net.online || !net.wifi) {
      patchTask(next.id, { error: '等待 Wi-Fi，连上后自动开始' })
      await downloadStore.flush()
      schedulePump(8000)
      return
    }
  }
  activeId = next.id
  cancelFlag = false
  patchTask(next.id, { status: 'running', progress: 0, doneBytes: 0, speed: 0, error: '' })
  await downloadStore.flush()
  void notifyDownload({
    id: next.id,
    title: next.name || 'MovieSMX 下载',
    text: `${next.epName || ''} · 开始下载`,
    progress: -1
  })
  try {
    await runTask(next)
    if (!cancelFlag) {
      patchTask(next.id, { status: 'done', progress: 1, speed: 0, error: '' })
      await downloadStore.flush()
      void notifyDownload({
        id: next.id,
        title: next.name || 'MovieSMX 下载',
        text: `${next.epName || ''} · 下载完成`,
        progress: 100,
        done: true
      })
    }
  } catch (e) {
    if (!cancelFlag) {
      patchTask(next.id, {
        status: 'error',
        error: (e as Error)?.message || '下载失败',
        speed: 0
      })
      await downloadStore.flush()
      void notifyDownload({
        id: next.id,
        title: next.name || 'MovieSMX 下载',
        text: `${next.epName || ''} · 下载失败`,
        done: true
      })
    }
  } finally {
    activeId = ''
    cancelFlag = false
    schedulePump(80)
  }
}

async function runTask(task: DownloadTask): Promise<void> {
  const id = task.id
  const payload = await svc.playPayload(task.siteId, task.vodId, task.name)
  const line = payload.detail?.lines?.[task.lineIndex]
  const ep = line?.episodes?.[task.epIndex]
  if (!ep) throw new Error('找不到这一集的播放地址')
  const referer = payload.siteApi || ''
  const res = await resolvePlayUrl(ep.url, referer)
  if (!res.ok || !res.url) throw new Error(res.error || '解析片源失败')
  patchTask(id, { sourceUrl: res.url, referer })
  const finalUrl = res.url
  if (/\.m3u8(\?|$)/i.test(finalUrl) || /mpegurl/i.test(finalUrl)) {
    await downloadHls(id, finalUrl, referer)
  } else {
    await downloadDirect(id, finalUrl, referer)
  }
}

async function downloadDirect(id: string, url: string, referer: string): Promise<void> {
  const r = await FileDownload.start({ id, url, referer })
  if (!r.ok) throw new Error(r.error || '无法开始下载')
  const taskInfo = downloadStore.get().find((t) => t.id === id)
  let lastDone = 0
  let lastAt = Date.now()
  let lastNotify = 0
  while (true) {
    if (cancelFlag) {
      await FileDownload.cancel({ id })
      throw new Error('已取消')
    }
    await new Promise((r) => setTimeout(r, 700))
    const p = await FileDownload.progress({ id })
    if (!p.exists) throw new Error('下载线程丢失')
    if (p.status === 'error') throw new Error(p.error || '下载失败')
    if (p.status === 'cancelled') throw new Error('已取消')
    const done = Number(p.done) || 0
    const total = Number(p.total) || 0
    const now = Date.now()
    const instSpeed = ((done - lastDone) * 1000) / Math.max(1, now - lastAt)
    lastDone = done
    lastAt = now
    patchTask(id, {
      progress: total > 0 ? Math.min(0.999, done / total) : 0,
      doneBytes: done,
      totalBytes: total,
      speed: instSpeed > 0 ? instSpeed : Number(p.speed) || 0
    })
    if (now - lastNotify > 1200) {
      lastNotify = now
      const pct = total > 0 ? Math.round((done / total) * 100) : -1
      const mb = (n: number): string => (n > 0 ? `${(n / 1048576).toFixed(1)}MB` : '')
      void notifyDownload({
        id,
        title: taskInfo?.name || 'MovieSMX 下载',
        text: [taskInfo?.epName, pct >= 0 ? `${pct}%` : '', mb(done), mb(total) ? `/ ${mb(total)}` : '']
          .filter(Boolean)
          .join(' · '),
        progress: pct
      })
    }
    if (p.status === 'done' && p.path) {
      patchTask(id, {
        fileUri: p.path,
        hls: false,
        progress: 1,
        doneBytes: done || total,
        totalBytes: total || done
      })
      await downloadStore.flush()
      return
    }
  }
}

function resolveUrl(base: string, rel: string): string {
  try {
    return new URL(rel, base).toString()
  } catch {
    return rel
  }
}

/** 把 HLS 的 m3u8 + 分片 + 密钥落进应用 Data 目录，写一份相对路径的本地 m3u8 */
async function downloadHls(id: string, url: string, referer: string): Promise<void> {
  const taskInfo = downloadStore.get().find((t) => t.id === id)
  let playlistUrl = url
  let text = await httpText(playlistUrl, { referer, timeout: 25000, retries: 1 })
  // master playlist：挑带宽最高的一条子播放列表
  if (/#EXT-X-STREAM-INF/i.test(text)) {
    const lines = text.split(/\r?\n/)
    let bestUrl = ''
    let bestBw = -1
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i]!.trim()
      if (!ln.startsWith('#EXT-X-STREAM-INF')) continue
      const m = /BANDWIDTH=(\d+)/i.exec(ln)
      const bw = m ? Number(m[1]) : 0
      for (let j = i + 1; j < lines.length; j++) {
        const cand = lines[j]!.trim()
        if (!cand || cand.startsWith('#')) continue
        if (bw > bestBw) {
          bestBw = bw
          bestUrl = resolveUrl(playlistUrl, cand)
        }
        break
      }
    }
    if (bestUrl) {
      playlistUrl = bestUrl
      text = await httpText(playlistUrl, { referer, timeout: 25000, retries: 1 })
    }
  }
  const lines = text.split(/\r?\n/)
  const out: string[] = []
  const jobs: { lineIndex: number; url: string; name: string; kind: 'seg' | 'key' | 'map' }[] = []
  let segNo = 0
  let keyNo = 0
  let mapNo = 0
  for (const raw of lines) {
    const ln = raw.trim()
    if (!ln) {
      out.push('')
      continue
    }
    if (ln.startsWith('#')) {
      if (ln.includes('URI="')) {
        const uri = /URI="([^"]+)"/.exec(ln)?.[1]
        if (uri) {
          const abs = resolveUrl(playlistUrl, uri)
          if (ln.startsWith('#EXT-X-KEY')) {
            const name = `key_${keyNo++}.key`
            out.push(ln.replace(/URI="[^"]+"/, `URI="${name}"`))
            jobs.push({ lineIndex: out.length - 1, url: abs, name, kind: 'key' })
            continue
          }
          if (ln.startsWith('#EXT-X-MAP')) {
            const name = `map_${mapNo++}.${/\.(mp4|m4s|ts)(\?|$)/i.exec(uri)?.[1]?.toLowerCase() || 'mp4'}`
            out.push(ln.replace(/URI="[^"]+"/, `URI="${name}"`))
            jobs.push({ lineIndex: out.length - 1, url: abs, name, kind: 'map' })
            continue
          }
        }
      }
      out.push(ln)
      continue
    }
    // 媒体分片
    const ext = /\.([a-z0-9]{2,5})(\?|$)/i.exec(ln)?.[1]?.toLowerCase() || 'ts'
    const name = `seg_${String(segNo++).padStart(5, '0')}.${ext === 'm4s' ? 'm4s' : 'ts'}`
    out.push(name)
    jobs.push({ lineIndex: out.length - 1, url: resolveUrl(playlistUrl, ln), name, kind: 'seg' })
  }
  if (!jobs.length) throw new Error('播放列表里没有可用分片')

  let doneBytes = 0
  let lastAt = Date.now()
  let lastBytes = 0
  let lastNotify = 0
  const dir = `downloads/${id}`
  let doneCount = 0
  for (const job of jobs) {
    if (cancelFlag) throw new Error('已取消')
    const buf = await httpBuffer(job.url, { referer, timeout: 30000, retries: 1 })
    await Filesystem.writeFile({
      path: `${dir}/${job.name}`,
      data: bufToBase64(buf),
      directory: Directory.Data,
      recursive: true
    })
    doneCount++
    doneBytes += buf.byteLength
    const now = Date.now()
    const speed = (doneBytes - lastBytes) * 1000 / Math.max(1, now - lastAt)
    if (now - lastAt > 1500) {
      lastAt = now
      lastBytes = doneBytes
    }
    patchTask(id, {
      progress: Math.min(0.99, doneCount / jobs.length),
      doneBytes,
      totalBytes: 0,
      speed
    })
    if (now - lastNotify > 1500) {
      lastNotify = now
      const pct = Math.min(99, Math.round((doneCount / jobs.length) * 100))
      void notifyDownload({
        id,
        title: taskInfo?.name || 'MovieSMX 下载',
        text: `${taskInfo?.epName || ''} · ${pct}% · ${(doneBytes / 1048576).toFixed(1)}MB`,
        progress: pct
      })
    }
  }
  await Filesystem.writeFile({
    path: `${dir}/index.m3u8`,
    data: out.join('\n'),
    directory: Directory.Data,
    recursive: true,
    encoding: Encoding.UTF8
  })
  const uri = await Filesystem.getUri({ path: `${dir}/index.m3u8`, directory: Directory.Data })
  patchTask(id, { fileUri: uri.uri, hls: true, progress: 1, speed: 0 })
  await downloadStore.flush()
}

/** 本地文件绝对路径 / file:// → WebView 可播放 URL */
export function downloadPlayableUrl(task: DownloadTask): string {
  if (!task.fileUri) return ''
  try {
    const p = task.fileUri.startsWith('file://') ? task.fileUri.replace(/^file:\/\//, '') : task.fileUri
    return Capacitor.convertFileSrc(decodeURIComponent(p))
  } catch {
    return task.fileUri
  }
}