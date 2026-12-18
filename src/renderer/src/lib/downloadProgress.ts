export interface DownloadProgress {
  pos: number
  dur: number
  at: number
}

const STORE_KEY = 'smx.downloadProgress'

function readAll(): Record<string, DownloadProgress> {
  try {
    const raw = localStorage.getItem(STORE_KEY)
    if (!raw) return {}
    const data = JSON.parse(raw) as Record<string, DownloadProgress>
    return data && typeof data === 'object' ? data : {}
  } catch {
    return {}
  }
}

function writeAll(data: Record<string, DownloadProgress>): void {
  try {
    const entries = Object.entries(data)
      .sort((a, b) => (b[1]?.at || 0) - (a[1]?.at || 0))
      .slice(0, 800)
    localStorage.setItem(STORE_KEY, JSON.stringify(Object.fromEntries(entries)))
  } catch {
    /* ignore */
  }
}

export function getDownloadProgress(taskId: string): DownloadProgress | null {
  if (!taskId) return null
  const p = readAll()[taskId]
  if (!p || !Number.isFinite(p.pos) || !Number.isFinite(p.dur) || p.dur <= 0) return null
  return p
}

export function saveDownloadProgress(taskId: string, pos: number, dur: number): void {
  if (!taskId || !Number.isFinite(pos) || !Number.isFinite(dur) || dur <= 0) return
  const all = readAll()
  all[taskId] = { pos: Math.max(0, pos), dur, at: Date.now() }
  writeAll(all)
}

export function clearDownloadProgress(taskId: string): void {
  if (!taskId) return
  const all = readAll()
  if (!(taskId in all)) return
  delete all[taskId]
  writeAll(all)
}