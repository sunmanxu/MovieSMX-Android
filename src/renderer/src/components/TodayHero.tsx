import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { Vod } from '@shared/types'
import { Icon } from '@/components/Icon'
import { imgCss } from '@/lib/img'

/** 首页「今日精选」Hero：每天从精选好片里轮换一部，TMDB 配有横图时优先用横图 */
export function TodayHero({ list }: { list: Vod[] }): JSX.Element | null {
  const navigate = useNavigate()
  const day = Math.floor(Date.now() / 86400000)
  const vod = useMemo(() => {
    if (!list.length) return null
    const pool = list.slice(0, Math.min(list.length, 12)).filter((v) => v.siteId && v.vodId && v.pic)
    if (!pool.length) return null
    return pool[day % pool.length] || null
  }, [list, day])

  const [backdrop, setBackdrop] = useState('')
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    setBackdrop('')
    setLoaded(false)
    if (!vod?.name) return
    let alive = true
    const api = (window.api.meta as unknown as { backdrop?: (n: string, y: string) => Promise<{ url: string } | null> }).backdrop
    if (!api) return
    void api(vod.name, vod.year ?? '')
      .then((r) => {
        if (!alive || !r?.url) return
        const img = new Image()
        img.onload = () => {
          if (alive) {
            setBackdrop(r.url)
            setLoaded(true)
          }
        }
        img.src = r.url
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [vod?.name, vod?.year])

  if (!vod) return null

  const open = (): void => {
    navigate(`/detail/${encodeURIComponent(vod.siteId)}/${encodeURIComponent(vod.vodId)}`, { state: vod })
  }

  const meta = [vod.year, vod.typeName, vod.remarks].filter(Boolean).join(' · ')

  return (
    <section className={`today-hero${loaded ? ' has-backdrop' : ''}`} aria-label="今日精选">
      <div className="today-hero-art" style={{ backgroundImage: imgCss(backdrop || vod.pic) }} />
      <div className="today-hero-shade" />
      <div className="today-hero-copy">
        <span className="today-hero-tag">
          <Icon name="sparkle" size={13} /> 今日精选
        </span>
        <h2 className="today-hero-title">{vod.name}</h2>
        {meta ? <div className="today-hero-meta">{meta}</div> : null}
        <div className="today-hero-actions">
          <button type="button" className="btn btn-primary btn-sm" onClick={open}>
            <Icon name="play" size={14} /> 立即观看
          </button>
          <button type="button" className="btn btn-sm today-hero-detail" onClick={open}>
            查看详情
          </button>
        </div>
      </div>
    </section>
  )
}