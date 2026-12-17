import type { HistoryItem } from '@shared/types'

export function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0
  const total = Math.floor(sec)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (n: number): string => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`
}

/** 看过多少，拿不到时长就返回 null（不画进度条） */
export function watchPercent(item: HistoryItem | undefined): number | null {
  if (!item || !item.duration || item.duration <= 0) return null
  const pct = (item.position / item.duration) * 100
  if (!Number.isFinite(pct)) return null
  return Math.min(100, Math.max(0, pct))
}

export function relativeTime(ts: number | undefined): string {
  if (!ts) return ''
  const diff = Date.now() - ts
  if (diff < 60_000) return '刚刚'
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)} 小时前`
  if (diff < 7 * 86400_000) return `${Math.floor(diff / 86400_000)} 天前`
  const d = new Date(ts)
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`
}

/** 详情页简介经常是一坨空白分隔的段落，收拾一下 */
export function tidyText(text: string): string {
  return text
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim()
}

export function metaLine(parts: (string | undefined)[]): string {
  return parts.filter((p) => p && p.trim()).join(' · ')
}

/** 采集站给的线路名常是 feifan / ffm3u8 这种拼音，认不出就退回「线路 N」 */
export function lineLabel(name: string | undefined, index: number): string {
  const n = (name ?? '').trim()
  if (!n) return `线路 ${index + 1}`
  const readable = /[\u4e00-\u9fa5]/.test(n) || /^(线路|超清|高清|标清|蓝光)/.test(n)
  if (readable && n.length <= 8) return n
  return `线路 ${index + 1}`
}

/** 文件大小：1536 → 1.5 KB */
export function fmtBytes(bytes: number): string {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(n < 10485760 ? 1 : 0)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}

