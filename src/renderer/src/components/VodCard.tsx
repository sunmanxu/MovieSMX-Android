import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import type { Vod, VodBundle } from '@shared/types'
import { toast } from '@/store'
import { Poster } from './Poster'
import { useLongPress } from './DoubanMarkMenu'
import { is4kSourceText } from '@shared/quality'
import { specOf } from '@/lib/spec'

const norm = (s: string): string => s.replace(/[\s·・:：\-—()（）.]/g, '').toLowerCase()

function CardBody({ vod }: { vod: Vod }): JSX.Element {
  return (
    <div className="vod-card-body">
      <div className="vod-card-name">{vod.name}</div>
      <div className="vod-card-sub">{[vod.remarks, vod.year].filter(Boolean).join(' · ') || vod.siteName}</div>
    </div>
  )
}

/** 卡片规格角标：和 PC 端一致，来自 4K 片源或片名/备注里的明确规格标注 */
function SpecBadges({ vod }: { vod: Vod }): JSX.Element | null {
  const qualityText = `${vod.name} ${vod.remarks ?? ''} ${vod.sub ?? ''}`
  const k4Source = is4kSourceText(vod.siteName) && !/1080|720|标清/i.test(qualityText)
  const specs = specOf(vod.name, vod.remarks, vod.sub, k4Source ? '4K' : '')
  if (!specs.length) return null
  return (
    <div className="spec-badges" aria-hidden>
      {specs.map((s) => (
        <span key={s.key} className={`spec-badge is-${s.key}`}>
          {s.label}
        </span>
      ))}
    </div>
  )
}

/** 内置卡片按片名去各站搜一个能直接进详情的真条目 */
export async function resolveStaticVod(vod: Vod): Promise<Vod | null> {
  const all = (await window.api.search(vod.name)) as VodBundle[]
  const flat = all.flatMap((b) => b.items ?? [])
  const t = norm(vod.name)
  const sameYear = vod.year ? flat.filter((v) => (v.year || '').startsWith(vod.year)) : []
  return (
    flat.find((v) => norm(v.name) === t) ??
    sameYear.find((v) => norm(v.name) === t) ??
    sameYear[0] ??
    flat.find((v) => {
      const n = norm(v.name)
      return n.length > 2 && (n.includes(t) || t.includes(n))
    }) ??
    null
  )
}

/**
 * 内置片单里的卡（siteId === 'ipstatic'）没有真片源 id，点下去不能直接进详情，
 * 先拿片名去各站搜一遍：搜到就跳真卡片，搜不到就明说。
 */
function StaticCard({ vod }: { vod: Vod }): JSX.Element {
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const press = useLongPress({ name: vod.name, year: vod.year, sub: vod.sub, doubanId: (vod as Vod & { doubanId?: string }).doubanId })

  async function open(): Promise<void> {
    if (busy) return
    setBusy(true)
    toast(`正在站内找《${vod.name}》…`)
    try {
      const hit = await resolveStaticVod(vod)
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
    <a
      className="vod-card vod-card-static"
      role="button"
      tabIndex={0}
      title={vod.name}
      aria-busy={busy}
      {...press}
      onClick={() => void open()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') void open()
      }}
    >
      <Poster
        src={vod.pic}
        name={vod.name}
        year={vod.year}
        sub={vod.sub}
        siteId={vod.siteId}
        vodId={vod.vodId}
      />
      <SpecBadges vod={vod} />
      <CardBody vod={vod} />
    </a>
  )
}

export function VodCard({ vod, eager }: { vod: Vod; eager?: boolean }): JSX.Element {
  const press = useLongPress({ name: vod.name, year: vod.year, sub: vod.sub, doubanId: (vod as Vod & { doubanId?: string }).doubanId })
  if (vod.siteId === 'ipstatic') return <StaticCard vod={vod} />
  const to = `/detail/${encodeURIComponent(vod.siteId)}/${encodeURIComponent(vod.vodId)}`
  // 顺带把这张卡的资料带到详情页，先铺版面再去补简介/选集
  return (
    <Link className="vod-card" to={to} state={vod} title={vod.name} {...press}>
      <Poster
        src={vod.pic}
        name={vod.name}
        year={vod.year}
        sub={vod.sub}
        siteId={vod.siteId}
        vodId={vod.vodId}
        eager={eager}
      />
      <SpecBadges vod={vod} />
      <CardBody vod={vod} />
    </Link>
  )
}
