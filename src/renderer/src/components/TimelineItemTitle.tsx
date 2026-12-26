import { useState, type JSX } from 'react'
import { useNavigate } from 'react-router-dom'
import type { Vod } from '@shared/types'
import { matchTimelineVod, timelineSearchWord, type TimelineItemLike } from '@/lib/timelineMatch'
import { resolveStaticVod } from '@/components/VodCard'
import { toast } from '@/store'

interface Props {
  item: TimelineItemLike
  vods: Vod[]
  ready: boolean
}

/** 时间线里的片名：有片源时跳详情，没片源时给搜索入口 */
export function TimelineItemTitle({ item, vods, ready }: Props): JSX.Element {
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const vod = ready ? matchTimelineVod(vods, item) : null
  const searchWord = timelineSearchWord(item.zh)

  async function openVod(v: Vod): Promise<void> {
    if (busy) return
    if (v.siteId !== 'ipstatic') {
      navigate(`/detail/${encodeURIComponent(v.siteId)}/${encodeURIComponent(v.vodId)}`, { state: v })
      return
    }
    setBusy(true)
    toast(`正在站内找《${v.name}》…`)
    try {
      const hit = await resolveStaticVod(v)
      if (!hit) {
        toast('站里暂时没搜到这部，等片源更新再点一次')
        return
      }
      navigate(`/detail/${encodeURIComponent(hit.siteId)}/${encodeURIComponent(hit.vodId)}`, {
        state: hit
      })
    } catch {
      toast('搜索出错了，稍后再试')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mcu-tl-zh">
      {vod ? (
        <button
          type="button"
          className="mcu-tl-title-link"
          title={`查看《${vod.name}》详情`}
          aria-busy={busy}
          disabled={busy}
          onClick={() => void openVod(vod)}
        >
          {item.zh}
        </button>
      ) : (
        <span>{item.zh}</span>
      )}
      {ready && !vod ? (
        <button
          type="button"
          className="mcu-tl-search-link"
          title={`去搜索页搜「${searchWord}」`}
          onClick={() => navigate(`/search?wd=${encodeURIComponent(searchWord)}`)}
        >
          未找到片源，搜索一下？
        </button>
      ) : null}
      {item.note ? <span className="mcu-tl-tag">{item.note}</span> : null}
    </div>
  )
}