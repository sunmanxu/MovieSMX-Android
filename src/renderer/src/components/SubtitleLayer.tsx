import { useEffect, useState } from 'react'
import type Artplayer from 'artplayer'
import { findCue } from '@/lib/subtitle'
import type { SubtitleCue } from '@/lib/subtitle'

interface Props {
  art: Artplayer | null
  cues: SubtitleCue[]
  /** 正数 = 字幕往后延（晚出现），负数 = 提前 */
  offsetSec: number
  fontSize: number
}

/** 外挂字幕层：独立渲染在视频上方，支持字号与时间偏移，不受 Artplayer 自带 track 样式限制 */
export function SubtitleLayer({ art, cues, offsetSec, fontSize }: Props): JSX.Element | null {
  const [text, setText] = useState('')

  useEffect(() => {
    if (!art || !cues.length) {
      setText('')
      return
    }
    const tick = (): void => {
      try {
        const t = Number(art.video?.currentTime ?? art.currentTime ?? 0) - (Number(offsetSec) || 0)
        const cue = findCue(cues, t)
        const next = cue ? cue.text : ''
        setText((prev) => (prev === next ? prev : next))
      } catch {
        /* ignore */
      }
    }
    tick()
    const timer = window.setInterval(tick, 120)
    return () => window.clearInterval(timer)
  }, [art, cues, offsetSec])

  if (!text) return null
  return (
    <div
      className="player-sub-layer"
      style={{ fontSize: `${Math.max(12, Math.min(48, Number(fontSize) || 22))}px` }}
      aria-live="off"
    >
      {text.split('\n').map((line, i) => (
        <div className="player-sub-line" key={i}>
          {line}
        </div>
      ))}
    </div>
  )
}