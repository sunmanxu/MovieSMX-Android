import type { LiveGroup } from '@shared/types'
import { fetchText } from './cms'

/**
 * 直播源只有两种大众格式：
 *  · txt：`频道名,地址`，分组行是 `#genre#` 结尾（也有写作 `频道分类,#genre#`）
 *  · m3u：`#EXTINF:-1 tvg-name="xx",频道名` 下一行是地址
 */
export function parseLiveTxt(text: string): LiveGroup[] {
  const groups: LiveGroup[] = []
  let current: LiveGroup | null = null

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('//')) continue

    if (/,#genre#$/i.test(line)) {
      const name = line.replace(/,#genre#$/i, '').trim() || '未分组'
      current = { name, channels: [] }
      groups.push(current)
      continue
    }

    const comma = line.indexOf(',')
    if (comma < 0) continue
    const name = line.slice(0, comma).trim()
    const url = line.slice(comma + 1).trim()
    if (!/^https?:\/\//i.test(url)) continue
    if (!current) {
      current = { name: '未分组', channels: [] }
      groups.push(current)
    }
    current.channels.push({ name: name || url, url })
  }
  return groups.filter((g) => g.channels.length > 0)
}

export function parseLiveM3u(text: string): LiveGroup[] {
  const lines = text.split(/\r?\n/)
  const groupMap = new Map<string, LiveGroup>()
  let title = ''
  let group = '未分组'

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line) continue
    if (line.startsWith('#EXTINF')) {
      const comma = line.lastIndexOf(',')
      title = comma >= 0 ? line.slice(comma + 1).trim() : ''
      const g = /group-title="([^"]*)"/i.exec(line)
      group = g?.[1]?.trim() || '未分组'
      continue
    }
    if (line.startsWith('#')) continue
    if (!/^https?:\/\//i.test(line)) continue
    let bucket = groupMap.get(group)
    if (!bucket) {
      bucket = { name: group, channels: [] }
      groupMap.set(group, bucket)
    }
    bucket.channels.push({ name: title || `频道 ${bucket.channels.length + 1}`, url: line })
    title = ''
  }
  return [...groupMap.values()].filter((g) => g.channels.length > 0)
}

export async function loadLive(url: string): Promise<LiveGroup[]> {
  const text = await fetchText(url, undefined, 15000)
  if (/#EXTM3U/i.test(text)) return parseLiveM3u(text)
  return parseLiveTxt(text)
}
