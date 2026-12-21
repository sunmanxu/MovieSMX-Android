export interface SubtitleCue {
  start: number
  end: number
  text: string
}

function parseTime(raw: string): number {
  const m = raw.trim().match(/(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?/)
  if (!m) return NaN
  const h = Number(m[1] || 0)
  const min = Number(m[2] || 0)
  const sec = Number(m[3] || 0)
  const ms = Number((m[4] || '0').padEnd(3, '0').slice(0, 3))
  return h * 3600 + min * 60 + sec + ms / 1000
}

function cleanCueText(lines: string[]): string {
  return lines
    .join('\n')
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/[ \t]+\n/g, '\n')
    .trim()
}

/** 解析 SRT / WebVTT 字幕为 cue 列表；解析不了的块直接跳过 */
export function parseSubtitle(input: string): SubtitleCue[] {
  const text = String(input || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (!text.trim()) return []
  const lines = text.split('\n')
  const cues: SubtitleCue[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!.trim()
    if (!line) {
      i++
      continue
    }
    if (/^WEBVTT/i.test(line) || /^NOTE\b/i.test(line) || /^STYLE\b/i.test(line)) {
      while (i < lines.length && lines[i]!.trim()) i++
      continue
    }
    // cue 时间行，允许前面带一个序号/id
    let j = i
    if (!line.includes('-->') && i + 1 < lines.length && lines[i + 1]!.includes('-->')) {
      j = i + 1
    }
    const timing = lines[j] || ''
    const arrow = timing.indexOf('-->')
    if (arrow < 0) {
      i++
      continue
    }
    const start = parseTime(timing.slice(0, arrow))
    const endPart = timing.slice(arrow + 3).trim().split(/\s+/)[0] || ''
    const end = parseTime(endPart)
    const body: string[] = []
    let k = j + 1
    while (k < lines.length && lines[k]!.trim()) {
      body.push(lines[k]!)
      k++
    }
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
      const txt = cleanCueText(body)
      if (txt) cues.push({ start, end, text: txt })
    }
    i = Math.max(k, i + 1)
  }
  cues.sort((a, b) => a.start - b.start)
  return cues
}

/** 弹出一个隐藏 file input 让用户选 .srt/.vtt，读取成文本 */
export function pickSubtitleFile(): Promise<{ name: string; text: string } | null> {
  return new Promise((resolve) => {
    let input: HTMLInputElement | null = null
    const done = (v: { name: string; text: string } | null): void => {
      try {
        input?.remove()
      } catch {
        /* ignore */
      }
      resolve(v)
    }
    try {
      input = document.createElement('input')
      input.type = 'file'
      input.accept = '.srt,.vtt,text/vtt,application/x-subrip,text/plain'
      input.style.position = 'fixed'
      input.style.left = '-9999px'
      input.style.opacity = '0'
      input.onchange = (): void => {
        const file = input?.files?.[0]
        if (!file) {
          done(null)
          return
        }
        const reader = new FileReader()
        reader.onload = () => done({ name: file.name, text: String(reader.result || '') })
        reader.onerror = () => done(null)
        reader.readAsText(file, 'utf-8')
      }
      document.body.appendChild(input)
      input.click()
    } catch {
      done(null)
    }
  })
}

export function findCue(cues: SubtitleCue[], time: number): SubtitleCue | null {
  if (!cues.length || !Number.isFinite(time)) return null
  let lo = 0
  let hi = cues.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const c = cues[mid]!
    if (time < c.start) hi = mid - 1
    else if (time > c.end) lo = mid + 1
    else return c
  }
  return null
}