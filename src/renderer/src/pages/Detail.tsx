import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import type { ActorInfo, Credit, DoubanComment, FilmMeta, PlayPayload, Vod, VodBundle, VodDetail } from '@shared/types'
import { Poster } from '@/components/Poster'
import { DoubanImage } from '@/components/DoubanImage'
import { Icon } from '@/components/Icon'
import { lineLabel, metaLine, tidyText } from '@/lib/format'
import { imgCss } from '@/lib/img'
import { toast, toggleFavorite, toggleFollow, useStore } from '@/store'

function starsOf(rating: number): string {
  const full = Math.round(rating / 2)
  return '★★★★★'.slice(0, full) + '☆☆☆☆☆'.slice(0, 5 - full)
}

function countText(n: number): string {
  if (!n) return ''
  if (n >= 10000) return `${(n / 10000).toFixed(1)} 万人评价`
  return `${n} 人评价`
}

type OtherProbe = { status: 'checking' | 'ok' | 'fail'; reason?: string }

function otherProbeKey(o: { siteId: string; vodId: string }): string {
  return `${o.siteId}|${o.vodId}`
}

/** 其它片源只硬测前这么多个，后面的不探、显示灰点未检测 */
const OTHER_PROBE_MAX = 12
const OTHER_PROBE_LANES = 3

export function Detail(): JSX.Element {
  const { siteId = '', vodId = '' } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const [payload, setPayload] = useState<PlayPayload | null>(null)
  const [others, setOthers] = useState<Vod[]>([])
  const [othersLoading, setOthersLoading] = useState(false)
  /** 其它片源实时可播性：key = siteId|vodId，没出现在表里 = 未检测 */
  const [otherProbes, setOtherProbes] = useState<Record<string, OtherProbe>>({})
  const [loading, setLoading] = useState(true)
  const [reload, setReload] = useState(0)
  const [lineIndex, setLineIndex] = useState(0)
  const [showFull, setShowFull] = useState(false)
  const [crewMore, setCrewMore] = useState(false)
  const [meta, setMeta] = useState<FilmMeta | null>(null)
  const [metaLoading, setMetaLoading] = useState(false)
  const [cmtOpen, setCmtOpen] = useState(true)
  const [comments, setComments] = useState<DoubanComment[]>([])
  const [cmtLoading, setCmtLoading] = useState(false)
  const [cmtSource, setCmtSource] = useState('全部')
  const [credits, setCredits] = useState<{ directors: Credit[]; actors: Credit[] } | null>(null)
  const [creditsLoading, setCreditsLoading] = useState(false)
  const [actorOpen, setActorOpen] = useState(false)
  const [actorInfo, setActorInfo] = useState<ActorInfo | null>(null)
  const [actorQuery, setActorQuery] = useState('')
  const [actorLoading, setActorLoading] = useState(false)
  const [workBusy, setWorkBusy] = useState('')
  const [backdrop, setBackdrop] = useState('')
  const [dlOpen, setDlOpen] = useState(false)
  const [dlLineIdx, setDlLineIdx] = useState(0)
  const [dlSel, setDlSel] = useState<Set<number>>(new Set())
  const [dlBusy, setDlBusy] = useState(false)
  const [scrolled, setScrolled] = useState(false)
  const actorReq = useRef(0)
  const favorites = useStore((s) => s.favorites)
  const follows = useStore((s) => s.follows)
  const history = useStore((s) => s.history)

  /* 安卓返回键/侧滑：先关演职员、下载弹层，再让 App 退页面 */
  useEffect(() => {
    if (!actorOpen && !dlOpen) return
    const onBack = (e: Event): void => {
      if (actorOpen) {
        e.preventDefault()
        setActorOpen(false)
        return
      }
      if (dlOpen) {
        e.preventDefault()
        if (!dlBusy) setDlOpen(false)
      }
    }
    window.addEventListener('mx:back', onBack)
    return () => window.removeEventListener('mx:back', onBack)
  }, [actorOpen, dlOpen, dlBusy])

  useEffect(() => {
    let alive = true
    setLoading(true)
    setPayload(null)
    setOthers([])
    setOtherProbes({})
    setLineIndex(0)
    setShowFull(false)
    setMeta(null)
    setCmtOpen(true)
    setComments([])
    setCmtLoading(false)
    setCmtSource('全部')
    setCredits(null)
    setCreditsLoading(false)
    setActorOpen(false)
    setActorInfo(null)
    setActorQuery('')
    setActorLoading(false)
    setWorkBusy('')
    setBackdrop('')
    setDlOpen(false)
    setDlLineIdx(0)
    setDlSel(new Set())
    setDlBusy(false)
    actorReq.current += 1
    const hintName = (location.state as Vod | null)?.name || ''
    window.api
      .play(siteId, vodId, hintName)
      .then((p) => {
        if (!alive) return
        setPayload(p)
        if (p.detail?.name) {
          const srcSite = p.detail.siteId || siteId
          const srcVod = p.detail.vodId || vodId
          // 豆瓣/烂番茄资料单独拉，慢也不挡播放
          setMetaLoading(true)
          void window.api
            .meta
            .detail(p.detail.name, p.detail.year ?? '')
            .then((m) => {
              if (alive) setMeta(m)
            })
            .catch(() => undefined)
            .finally(() => {
              if (alive) setMetaLoading(false)
            })

          setOthersLoading(true)
          void window.api
            .others(srcSite, srcVod, p.detail.name)
            .then((list) => {
              if (alive) setOthers(list)
            })
            .finally(() => {
              if (alive) setOthersLoading(false)
            })
        }
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [siteId, vodId, reload])

  // 吸顶返回键滚下去以后补一条实底条，别让正文从按钮底下透出来
  useEffect(() => {
    const sc = document.querySelector<HTMLElement>('.app-content')
    if (!sc) return
    const onScroll = (): void => setScrolled(sc.scrollTop > 48)
    onScroll()
    sc.addEventListener('scroll', onScroll, { passive: true })
    return () => sc.removeEventListener('scroll', onScroll)
  }, [siteId, vodId])

  // 其它片源实时可播性探测：只探前 12 个（去重、并发 3），路由切换清空并重新探测
  useEffect(() => {
    const probe = typeof window.api.probeLine === 'function' ? window.api.probeLine.bind(window.api) : null
    if (!others.length || !probe) {
      setOtherProbes({})
      return
    }
    const targets: { key: string; siteId: string; vodId: string }[] = []
    const seen = new Set<string>()
    for (const o of others.slice(0, OTHER_PROBE_MAX)) {
      const key = otherProbeKey(o)
      if (seen.has(key)) continue
      seen.add(key)
      targets.push({ key, siteId: o.siteId, vodId: o.vodId })
    }
    const initial: Record<string, OtherProbe> = {}
    for (const t of targets) initial[t.key] = { status: 'checking' }
    setOtherProbes(initial)
    let alive = true
    let cursor = 0
    const worker = async (): Promise<void> => {
      for (;;) {
        if (!alive) return
        const t = targets[cursor]
        cursor += 1
        if (!t) return
        let res: { ok: boolean; reason?: string }
        try {
          res = await probe(t.siteId, t.vodId, 0)
        } catch (e) {
          res = { ok: false, reason: String((e as Error)?.message ?? e) }
        }
        if (!alive) return
        const info: OtherProbe = res.ok
          ? { status: 'ok' }
          : { status: 'fail', reason: res.reason || '不可播' }
        setOtherProbes((prev) => ({ ...prev, [t.key]: info }))
      }
    }
    void Promise.all(
      Array.from({ length: Math.min(OTHER_PROBE_LANES, targets.length) }, () => worker())
    )
    return () => {
      alive = false
    }
  }, [others, siteId, vodId])

  // 排序：可播 → 检测中/未检测 → 不可播，同档保持原来的顺序
  const orderedOthers = useMemo(() => {
    const rankOf = (o: Vod): number => {
      const p = otherProbes[otherProbeKey(o)]
      if (p?.status === 'ok') return 0
      if (p?.status === 'fail') return 2
      return 1
    }
    return others
      .map((o, i) => ({ o, i, rank: rankOf(o) }))
      .sort((a, b) => a.rank - b.rank || a.i - b.i)
  }, [others, otherProbes])

  const db = meta?.douban
  // 当前源没选集时服务端可能已兜底到另一个站点，播放/收藏/续播都以实际返回的源为准
  const resSiteId = payload?.detail?.siteId || siteId
  const resVodId = payload?.detail?.vodId || vodId

  const saved = useMemo(() => {
    for (const group of history) {
      const hit = group.items.find((i) => i.siteId === resSiteId && i.vodId === resVodId)
      if (hit) return hit
    }
    return null
  }, [history, resSiteId, resVodId])

  const faved = favorites.some((f) => f.siteId === resSiteId && f.vodId === resVodId)

  /**
   * 列表卡片点进来时把整个 vod 塞在路由 state 里：标题、海报、年份、类型都有了，
   * 先按详情页的版式把它铺开，接口回来再把简介、选集、评分补上。
   * 这样点开一部片不用先看一整页「正在读取」，也不会闪一下换版面。
   */
  const prefill = useMemo<Vod | null>(() => {
    const s = location.state as Vod | null
    if (!s || !s.siteId || !s.vodId) return null
    return String(s.siteId) === siteId && String(s.vodId) === vodId ? s : null
  }, [location.state, siteId, vodId])

  // 接口回来之前，卡片带来的那几个字段先当详情用（lines 之类补上默认值）
  const detail: VodDetail | null = payload?.detail ?? (prefill ? { ...prefill, lines: [] } : null)
  const lines = detail?.lines ?? []
  const line = lines[Math.min(lineIndex, Math.max(0, lines.length - 1))]
  const maxEpCount = useMemo(() => {
    let n = 0
    for (const l of lines) {
      if (l.episodes?.length > n) n = l.episodes.length
    }
    const m = /(?:更新至|全)\s*第?\s*(\d+)|第\s*(\d+)\s*集/.exec(detail?.remarks || '')
    if (m) n = Math.max(n, Number(m[1] || m[2] || 0) || 0)
    return n
  }, [lines, detail?.remarks])
  const myFollow = useMemo(() => {
    const n = (detail?.name || '').trim().toLowerCase().replace(/\s+/g, '')
    return follows.find(
      (f) =>
        (f.siteId === resSiteId && f.vodId === resVodId) ||
        (!!n && f.name.trim().toLowerCase().replace(/\s+/g, '') === n)
    )
  }, [follows, resSiteId, resVodId, detail?.name])
  const followUnread = !!myFollow && !myFollow.muted && myFollow.latestCount > (myFollow.readCount ?? 0)

  // 豆瓣演员表（带头像、角色名和影人 ID）：不用等完整豆瓣详情，按片名+年份直接取
  useEffect(() => {
    if (!detail?.name) return
    let alive = true
    setCreditsLoading(true)
    void window.api.meta
      .credits(meta?.douban?.id ?? '', detail.name, detail.year ?? '')
      .then((c) => {
        if (alive && c && (c.actors.length || c.directors.length)) setCredits(c)
      })
      .catch(() => undefined)
      .finally(() => {
        if (alive) setCreditsLoading(false)
      })
    return () => {
      alive = false
    }
  }, [detail?.name, detail?.year, meta?.douban?.id])

  // TMDB 横图（填了 TMDB Key 才会返回）：详情页背景优先用横图，没有再用竖版海报
  useEffect(() => {
    if (!detail?.name) return
    let alive = true
    const api = (window.api.meta as unknown as { backdrop?: (n: string, y: string) => Promise<{ url: string } | null> }).backdrop
    if (!api) return
    void api(detail.name, detail.year ?? '')
      .then((r) => {
        if (alive && r?.url) setBackdrop(r.url)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [detail?.name, detail?.year])

  // 短评多源：豆瓣 + 猫眼，按片名年份匹配后各拉一批，电影和剧集都走这条路
  useEffect(() => {
    if (!detail?.name) return
    let alive = true
    setCmtLoading(true)
    setComments([])
    setCmtSource('全部')
    void window.api.meta
      .comments(detail.name, detail.year ?? '')
      .then((list) => {
        if (alive) setComments(Array.isArray(list) ? list : [])
      })
      .catch(() => {
        if (alive) setComments([])
      })
      .finally(() => {
        if (alive) setCmtLoading(false)
      })
    return () => {
      alive = false
    }
  }, [detail?.name, detail?.year])

  // 什么都没有（直接敲地址 / 刷新页面）才用整页占位，其余一律先出骨架
  if (loading && !detail) {
    return (
      <div className="page detail-standby">
        <div className="notice">正在读取影片信息…</div>
      </div>
    )
  }

  if (!detail) {
    return (
      <div className="page detail-standby">
        <div className="empty">
          <Icon name="folder" size={24} />
          <p>{payload?.error ?? '没拿到这部影片的信息，可能站点暂时挂了。'}</p>
          <div className="empty-actions">
            <button type="button" className="btn" onClick={() => setReload((n) => n + 1)}>
              重试
            </button>
            <button type="button" className="btn" onClick={() => navigate(-1)}>
              返回
            </button>
          </div>
        </div>
      </div>
    )
  }

  const playFrom = (li: number, ep: number): void => {
    // 带上片名：万一这个源进详情就挂了，播放页还能拿它去别的站找回这部片
    const q = detail?.name ? `?n=${encodeURIComponent(detail.name)}` : ''
    navigate(`/play/${encodeURIComponent(resSiteId)}/${encodeURIComponent(resVodId)}/${li}/${ep}${q}`)
  }

  const openDl = (): void => {
    const li = line?.episodes?.length
      ? Math.min(lineIndex, Math.max(0, lines.length - 1))
      : lines.findIndex((l) => l.episodes?.length)
    if (li < 0 || !lines[li]?.episodes?.length) {
      toast('选集还没加载出来，稍等一下再试')
      return
    }
    const eps = lines[li].episodes
    const startEp = saved && saved.lineIndex === li ? Math.min(saved.epIndex, eps.length - 1) : 0
    const next = new Set<number>()
    for (let i = Math.max(0, startEp); i < eps.length; i++) next.add(i)
    setDlLineIdx(li)
    setDlSel(next)
    setDlOpen(true)
  }

  const toggleDlEp = (i: number): void => {
    setDlSel((prev) => {
      const next = new Set(prev)
      if (next.has(i)) next.delete(i)
      else next.add(i)
      return next
    })
  }

  const submitDl = async (): Promise<void> => {
    if (dlBusy) return
    const eps = lines[dlLineIdx]?.episodes ?? []
    const idxs = Array.from(dlSel).filter((i) => i >= 0 && i < eps.length).sort((a, b) => a - b)
    if (!idxs.length) {
      toast('先勾选要下载的集数')
      return
    }
    setDlBusy(true)
    try {
      const r = await window.api.downloads.enqueue({
        siteId: resSiteId,
        siteName: detail.siteName || '',
        vodId: resVodId,
        name: detail.name,
        pic: detail.pic || db?.pic || '',
        lineIndex: dlLineIdx,
        epIndexes: idxs,
        epNames: eps.map((e) => e.name)
      })
      if (!r.ok) {
        toast(r.error || '加入下载失败')
        return
      }
      toast(r.added > 0 ? `已加入下载队列：${r.added} 集` : '这些集已经在下载队列里了')
      setDlOpen(false)
    } catch (e) {
      toast((e as Error)?.message || '加入下载失败')
    } finally {
      setDlBusy(false)
    }
  }

  const splitNames = (raw?: string): string[] =>
    String(raw ?? '')
      .split(/[\/,，、|]+/)
      .map((x) => x.trim())
      .filter((x) => x && x !== '未知' && x !== '佚名')

  // 演员表优先用豆瓣（带头像 + 影人 ID + 角色名）；豆瓣没回来之前先用站点给的主演名单兜底
  const castDirectors: Credit[] = credits?.directors?.length
    ? credits.directors
    : db?.directors?.length
      ? db.directors
      : splitNames(detail.director).slice(0, 6).map((name) => ({ name, role: '导演' }))
  const castActors: Credit[] = credits?.actors?.length
    ? credits.actors
    : db?.actors?.length
      ? db.actors
      : splitNames(detail.actor).slice(0, 24).map((name) => ({ name, role: '演员' }))
  const castList: Credit[] = [
    ...castActors.map((a) => ({ ...a, role: a.role || '演员' })),
    ...castDirectors.map((d) => ({ ...d, role: d.role || '导演' }))
  ]

  const closeActor = (): void => {
    actorReq.current += 1
    setActorOpen(false)
  }

  async function openActor(person: Credit): Promise<void> {
    if (!person.name) return
    const seq = ++actorReq.current
    setActorOpen(true)
    setActorQuery(person.name)
    setActorInfo(null)
    setActorLoading(true)
    try {
      let id = person.id
      if (!id) {
        const c = credits ?? (await window.api.meta.credits('', detail?.name || '', detail?.year || ''))
        id = [...(c.directors ?? []), ...(c.actors ?? [])].find((x) => x.name === person.name)?.id
      }
      if (!id) return
      const info = await window.api.meta.actor(id)
      if (seq === actorReq.current && info) setActorInfo(info)
    } catch {
      /* 拿不到就显示空态 */
    } finally {
      if (seq === actorReq.current) setActorLoading(false)
    }
  }

  async function openWork(title: string, workYear: string): Promise<void> {
    if (!title || workBusy) return
    setWorkBusy(title)
    const streamId = `actor-work-${Date.now()}-${Math.random().toString(36).slice(2)}`
    const norm = (x: string): string =>
      String(x || '').toLowerCase().replace(/[\s:：·\-—.。!！?？,，'"“”（）()]/g, '')
    const nt = norm(title)
    const pick = (bundles: VodBundle[] | null | undefined): Vod | null => {
      let best: Vod | null = null
      let bestScore = -1
      for (const b of bundles ?? []) {
        const nb = norm(b.name)
        if (nb !== nt && !nb.includes(nt) && !nt.includes(nb)) continue
        for (const it of b.items ?? []) {
          let sc = nb === nt ? 10 : 4
          if (workYear && String(it.year || '') === String(workYear)) sc += 5
          if (it.pic) sc += 1
          if (sc > bestScore) {
            bestScore = sc
            best = it
          }
        }
      }
      return best
    }
    try {
      // 站点是陆续返回的：哪个先出现同名结果就直接进详情，最多等 6 秒，慢站点不拖住整次点击
      const found = await new Promise<Vod | null>((resolve) => {
        let done = false
        let off: () => void = () => undefined
        let timer = 0
        const finish = (v: Vod | null): void => {
          if (done) return
          done = true
          window.clearTimeout(timer)
          off()
          resolve(v)
        }
        timer = window.setTimeout(() => finish(null), 6000)
        off = window.api.onSearchChunk((sid, bundles) => {
          if (sid !== streamId) return
          const b = pick(bundles)
          if (b) finish(b)
        })
        void window.api
          .search(title, streamId)
          .then((bundles) => finish(pick(bundles)))
          .catch(() => finish(null))
      })
      closeActor()
      if (found) {
        const target = found
        navigate(`/detail/${encodeURIComponent(target.siteId)}/${encodeURIComponent(target.vodId)}`, {
          state: target
        })
      } else {
        navigate(`/search?wd=${encodeURIComponent(title)}`)
      }
    } catch {
      toast('搜索这部片失败了，换个片名试试')
    } finally {
      setWorkBusy('')
    }
  }

  const intro = tidyText(db?.intro ?? '') || tidyText(detail.content)
  const bg = backdrop || detail.pic || db?.pic
  const year = db?.year || detail.year
  const countries = db?.countries?.length ? db.countries.join(' / ') : detail.area
  const genres = db?.genres?.length ? db.genres.join(' / ') : detail.typeName
  const runtime = db?.durations?.[0] || ''
  const hasRating = Boolean(db?.rating) || Boolean(meta?.tomato?.critics)
  const cmtSources = Array.from(new Set(comments.map((c) => c.source || '豆瓣')))
  const shownComments =
    cmtSource === '全部' ? comments : comments.filter((c) => (c.source || '豆瓣') === cmtSource)

  return (
    <div className="page detail-page">
      <div className="detail-bg" style={{ backgroundImage: imgCss(bg) }} />
      <div className={`detail-topbar${scrolled ? ' show' : ''}`} aria-hidden />

      <button type="button" className="back-link" onClick={() => navigate(-1)} aria-label="返回">
        <Icon name="left" size={18} />
      </button>

      <div className="detail-hero">
        <Poster
          src={detail.pic || db?.pic}
          name={detail.name}
          siteId={resSiteId}
          vodId={resVodId}
          className="poster-detail"
          noBadge
        />
        <div className="detail-copy">
          <h1 className="detail-title">{detail.name}</h1>
          {db?.originalTitle && db.originalTitle !== detail.name ? (
            <div className="detail-en">{db.originalTitle}</div>
          ) : null}

          {/* 一行副信息：年份 · 地区 · 类型 · 片长，放不下的省略，不再堆一排标签 */}
          <div className="detail-sub">
            {[year, countries, genres, runtime].filter(Boolean).join(' · ') || '信息读取中…'}
            {detail.remarks ? <span className="detail-remarks">{detail.remarks}</span> : null}
          </div>

          {hasRating ? (
            <div className="rating-bar">
              {db?.rating ? (
                <a
                  className="rt-item db"
                  href={db.url}
                  onClick={(e) => {
                    e.preventDefault()
                    void window.api.openExternal(db.url)
                  }}
                  title="在豆瓣打开"
                >
                  <span className="rt-score">{db.rating.toFixed(1)}</span>
                  <span className="rt-body">
                    <span className="rt-stars">{starsOf(db.rating)}</span>
                    <span className="rt-sub">豆瓣 · {countText(db.ratingCount)}</span>
                  </span>
                </a>
              ) : null}
              {meta?.tomato ? (
                <a
                  className="rt-item tomato"
                  href={meta.tomato.url}
                  onClick={(e) => {
                    e.preventDefault()
                    void window.api.openExternal(meta.tomato!.url)
                  }}
                  title="在烂番茄打开"
                >
                  <span className="rt-score">
                    {meta.tomato.critics}
                    <span className="rt-pct">%</span>
                  </span>
                  <span className="rt-body">
                    <span className="rt-stars">🍅 新鲜度</span>
                    <span className="rt-sub">烂番茄 · 影评人</span>
                  </span>
                </a>
              ) : null}
            </div>
          ) : loading || metaLoading ? (
            <div className="rating-bar loading">
              <span className="dl-spin" />
              <span className="muted fs-12">{loading ? '豆瓣评分稍后补上' : '正在匹配豆瓣评分…'}</span>
            </div>
          ) : !db && detail.score && Number(detail.score) > 0 ? (
            <div className="rating-bar">
              <span className="rt-item db">
                <span className="rt-score">{Number(detail.score).toFixed(1)}</span>
                <span className="rt-body">
                  <span className="rt-sub">站点评分</span>
                </span>
              </span>
            </div>
          ) : null}

          {loading ? (
            <span className="detail-loading">
              <span className="dl-spin" />
              正在读取影片信息
            </span>
          ) : null}
        </div>
      </div>

      <div className="detail-body">
        {db?.directors?.length || detail.director ? (
          <div className={`detail-crew${crewMore ? ' expanded' : ''}`}>
            <span className="crew-key">导演</span>
            {db?.directors?.length
              ? db.directors.map((d) => d.name).join(' / ')
              : detail.director?.split(',').join(' / ')}
          </div>
        ) : null}
        {db?.actors?.length || detail.actor ? (
          <div className={`detail-crew${crewMore ? ' expanded' : ''}`}>
            <span className="crew-key">主演</span>
            {db?.actors?.length
              ? db.actors.map((a) => a.name).join(' / ')
              : detail.actor?.split(',').join(' / ')}
          </div>
        ) : null}
        {(db?.actors?.length ?? 0) + (db?.directors?.length ?? 0) > 6 ||
        (detail.actor?.length ?? 0) > 40 ? (
          <button type="button" className="link-btn crew-more" onClick={() => setCrewMore((v) => !v)}>
            {crewMore ? '收起' : '全部演职员'}
          </button>
        ) : null}

        {loading && !intro ? (
          <div className="desc-skel" aria-hidden>
            <span />
            <span />
            <span />
          </div>
        ) : (
          <p className={`detail-desc${showFull ? ' full' : ''}`}>{intro || '这个站点没给简介。'}</p>
        )}
        {!loading && intro.length > 60 ? (
          <button type="button" className="link-btn desc-more" onClick={() => setShowFull((v) => !v)}>
            {showFull ? '收起' : '展开全部'}
          </button>
        ) : null}
      </div>

      {/* 手机上的主操作放底部常驻条：拇指够得着，滚到哪都在 */}
      <div className="detail-bar">
        <button
          type="button"
          className="detail-play"
          disabled={!line}
          onClick={() => {
            if (saved && saved.lineIndex < lines.length) {
              playFrom(saved.lineIndex, saved.epIndex)
            } else {
              playFrom(0, 0)
            }
          }}
        >
          <Icon name="play" size={16} />
          {saved ? '继续播放' : '立即播放'}
        </button>
        <button
          type="button"
          className={`detail-ico${faved ? ' on' : ''}`}
          aria-label={faved ? '取消收藏' : '收藏'}
          onClick={() =>
            void toggleFavorite({
              siteId: resSiteId,
              siteName: detail.siteName,
              vodId: resVodId,
              name: detail.name,
              pic: detail.pic,
              remarks: detail.remarks,
              score: detail.score
            })
          }
        >
          <Icon name="star" size={19} />
          <span>{faved ? '已收藏' : '收藏'}</span>
        </button>
        <button
          type="button"
          className={`detail-ico${myFollow ? ' on follow-on' : ''}`}
          aria-label={
            myFollow
              ? followUnread
                ? `已追剧，更新至第 ${myFollow.latestCount} 集，点击取消追剧`
                : '已追剧，点击取消追剧'
              : '追剧'
          }
          title={myFollow ? '已加入追剧，点一下取消' : '有新集数时在通知栏提醒我'}
          onClick={() => {
            if (!detail || !lines.length) {
              toast('选集还没加载出来，稍等一下再试')
              return
            }
            void toggleFollow({
              siteId: resSiteId,
              siteName: detail.siteName,
              vodId: resVodId,
              name: detail.name,
              pic: detail.pic,
              remarks: detail.remarks || '',
              typeName: detail.typeName || '',
              api: payload?.siteApi,
              latestCount: maxEpCount
            })
          }}
        >
          <Icon name="bell" size={19} />
          <span>{myFollow ? (followUnread ? '更新' : '已追') : '追剧'}</span>
        </button>
        <button
          type="button"
          className="detail-ico"
          aria-label="下载"
          title="下载到手机离线观看"
          onClick={openDl}
        >
          <Icon name="download" size={19} />
          <span>下载</span>
        </button>
        <button
          type="button"
          className="detail-ico"
          aria-label="短评"
          onClick={() => {
            setCmtOpen(true)
            window.setTimeout(() => {
              document.querySelector('.detail-comments')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
            }, 60)
          }}
        >
          <Icon name="chat" size={19} />
          <span>短评{comments.length ? ` ${comments.length}` : ''}</span>
        </button>
      </div>

      <section className="section">
        <div className="section-head">
          <h3 className="section-title">选集</h3>
          <span className="section-more muted">
            {line
              ? metaLine([lineLabel(line.name, lineIndex), `${line.episodes.length} 集`, detail.siteName])
              : ''}
          </span>
        </div>

        <div className="chip-row">
          {lines.length
            ? lines.map((l, i) => (
                <button
                  type="button"
                  key={`${l.name}-${i}`}
                  className={`chip${i === lineIndex ? ' active' : ''}`}
                  onClick={() => setLineIndex(i)}
                >
                  {lineLabel(l.name, i)}
                  {l.episodes.length > 1 ? <span className="chip-count">{l.episodes.length}</span> : null}
                </button>
              ))
            : loading
              ? Array.from({ length: 4 }).map((_, i) => <span className="sk-chip" key={i} />)
              : null}
        </div>

        <div className="episode-grid">
          {line?.episodes.length
            ? line.episodes.map((ep, i) => {
                const isSaved = saved && saved.lineIndex === lineIndex && saved.epIndex === i
                return (
                  <button
                    type="button"
                    key={`${ep.url}-${i}`}
                    className={`episode${isSaved ? ' saved' : ''}`}
                    title={ep.name}
                    onClick={() => playFrom(lineIndex, i)}
                  >
                    {ep.name}
                  </button>
                )
              })
            : loading
              ? Array.from({ length: 12 }).map((_, i) => <span className="sk-ep" key={i} />)
              : null}
        </div>
        {!loading && !line?.episodes.length ? (
          <div className="ep-empty">
            <span>{payload?.error ? `选集没读出来：${payload.error}` : '片源暂时没返回选集'}</span>
            <button type="button" className="link-btn" onClick={() => setReload((n) => n + 1)}>
              重新读取
            </button>
          </div>
        ) : null}
      </section>

      {others.length || othersLoading ? (
        <section className="section">
          <div className="section-head">
            <h3 className="section-title">其它片源</h3>
            <span className="section-more muted">
              {othersLoading && !others.length
                ? '正在别的站点搜同名…'
                : `同一部片在 ${others.length + 1} 个站点都有`}
            </span>
          </div>
          <div className="source-row">
            <div className="source-chip active">
              <span className="source-name">{detail.siteName}</span>
              <span className="source-sub">当前</span>
            </div>
            {orderedOthers.map(({ o: other, i: idx }) => {
              const probe = otherProbes[otherProbeKey(other)]
              const status = probe?.status ?? 'idle'
              const baseSub = other.remarks || '换这个源'
              const sub =
                status === 'fail'
                  ? `不可播${probe?.reason ? ` · ${probe.reason}` : ''}`
                  : baseSub
              const tip =
                status === 'ok'
                  ? '当前可播'
                  : status === 'fail'
                    ? `不可播：${probe?.reason || '线路不可用'}`
                    : status === 'checking'
                      ? '正在检测这条线路能否播放'
                      : '未检测，点击直接换源'
              return (
                <button
                  type="button"
                  className={`source-chip${status === 'fail' ? ' is-fail' : ''}`}
                  key={`${other.siteId}-${other.vodId}-${idx}`}
                  title={`${other.siteName} · ${tip}`}
                  onClick={() => {
                    const q = detail?.name ? `?n=${encodeURIComponent(detail.name)}` : ''
                    navigate(
                      `/play/${encodeURIComponent(other.siteId)}/${encodeURIComponent(other.vodId)}/0/0${q}`
                    )
                  }}
                >
                  <span className="source-title">
                    <i className={`source-dot is-${status}`} aria-hidden="true" />
                    <span className="source-name">{other.siteName}</span>
                  </span>
                  <span className="source-sub">{sub}</span>
                </button>
              )
            })}
          </div>
        </section>
      ) : null}

      {castList.length || creditsLoading ? (
        <section className="section cast-section">
          <div className="section-head">
            <h3 className="section-title">演员表</h3>
            <span className="section-more muted">
              {credits
                ? '资料来自豆瓣 · 点人看出演作品'
                : creditsLoading
                  ? '正在读取演员表…'
                  : '点人看出演作品'}
            </span>
          </div>
          {castList.length ? (
            <div className="cast-row">
              {castList.slice(0, 30).map((p, i) => (
                <button
                  type="button"
                  className="cast-item"
                  key={`${p.name}-${p.role ?? ''}-${i}`}
                  title={`查看 ${p.name} 的出演作品`}
                  onClick={() => void openActor(p)}
                >
                  <div className="cast-avatar">
                    {p.avatar ? <DoubanImage pic={p.avatar} alt={p.name} /> : <span>{p.name.slice(0, 1)}</span>}
                  </div>
                  <div className="cast-name" title={p.name}>
                    {p.name}
                  </div>
                  <div className="cast-role" title={p.role || '演员'}>
                    {p.role || '演员'}
                  </div>
                </button>
              ))}
            </div>
          ) : (
            <div className="cast-row" aria-hidden>
              {Array.from({ length: 7 }).map((_, i) => (
                <div className="cast-item cast-skel" key={i}>
                  <span className="cast-sk-avatar" />
                  <span className="cast-sk-line" />
                  <span className="cast-sk-line short" />
                </div>
              ))}
            </div>
          )}
        </section>
      ) : null}

      {<section className="section detail-comments">
        <div className="section-head">
          <h3 className="section-title">短评</h3>
          <div className="section-actions">
            <button type="button" className="link-btn" onClick={() => setCmtOpen((v) => !v)}>
              {cmtOpen ? '收起短评' : '展开短评'}
            </button>
            {db?.url ? (
              <button
                type="button"
                className="link-btn"
                onClick={() => void window.api.openExternal(`${db.url}comments?status=P`)}
              >
                到豆瓣看全部 →
              </button>
            ) : null}
          </div>
        </div>

        {cmtOpen ? (
          <>
            <div className="comment-sources">
              <button
                type="button"
                className={`chip ${cmtSource === '全部' ? 'active' : ''}`}
                onClick={() => setCmtSource('全部')}
              >
                全部 {comments.length}
              </button>
              {cmtSources.map((s) => (
                <button
                  type="button"
                  key={s}
                  className={`chip ${cmtSource === s ? 'active' : ''}`}
                  onClick={() => setCmtSource(s)}
                >
                  {s} {comments.filter((c) => (c.source || '豆瓣') === s).length}
                </button>
              ))}
              {cmtLoading ? <span className="comment-loading muted fs-12">正在加载短评…</span> : null}
            </div>
            {shownComments.length ? (
              <div className="comment-list">
                {shownComments.map((c, i) => (
                  <div className="comment-item" key={`${c.source || '豆瓣'}-${c.user}-${i}`}>
                    <div className="comment-avatar">
                      {c.avatar ? (
                        <img
                          src={c.avatar}
                          alt={c.user}
                          loading="lazy"
                          decoding="async"
                          referrerPolicy="no-referrer"
                          onError={(e) => {
                            // 猫眼/豆瓣等头像有防盗链，破图时藏掉 img，露出下面的昵称首字占位
                            e.currentTarget.style.display = 'none'
                          }}
                        />
                      ) : null}
                      <span>{c.user.slice(0, 1)}</span>
                    </div>
                    <div className="comment-body">
                      <div className="comment-head">
                        <span className="comment-source" data-source={c.source || '豆瓣'}>
                          {c.source || '豆瓣'}
                        </span>
                        <span className="comment-user">{c.user}</span>
                        {c.rating ? (
                          <span className="comment-stars">
                            {starsOf(c.rating <= 5 ? c.rating * 2 : c.rating)}
                          </span>
                        ) : null}
                        {c.votes ? <span className="comment-votes">👍 {c.votes}</span> : null}
                      </div>
                      <p className="comment-text">{c.text}</p>
                    </div>
                  </div>
                ))}
              </div>
            ) : cmtLoading ? (
              <p className="muted fs-13">正在从豆瓣、猫眼抓取短评…</p>
            ) : (
              <p className="muted fs-13">暂时还没有从豆瓣、猫眼抓到这部片的短评。</p>
            )}
          </>
        ) : (
          <p className="muted fs-13">
            汇总豆瓣、猫眼等平台的热门短评，点「展开短评」查看。
          </p>
        )}
      </section>}

      {actorOpen ? (
        <div className="actor-mask" onClick={closeActor}>
          <div
            className="actor-modal"
            role="dialog"
            aria-modal="true"
            aria-label="演员详情与出演作品"
            onClick={(e) => e.stopPropagation()}
          >
            <button type="button" className="actor-close" aria-label="关闭演员详情" onClick={closeActor}>
              <Icon name="close" size={18} />
            </button>
            <div className="actor-head">
              <div className="actor-avatar-big">
                {actorInfo?.avatar ? (
                  <DoubanImage pic={actorInfo.avatar} alt={actorInfo.name || actorQuery} eager />
                ) : (
                  <span>{(actorInfo?.name || actorQuery || '?').slice(0, 1)}</span>
                )}
              </div>
              <div className="actor-head-copy">
                <h2 className="actor-name">
                  {actorInfo?.name || actorQuery}
                  {actorInfo?.latin ? <span className="actor-latin">{actorInfo.latin}</span> : null}
                </h2>
                {actorInfo?.info?.length ? (
                  <div className="actor-facts">
                    {actorInfo.info.slice(0, 4).map(([k, v]) => (
                      <span className="actor-tag" key={`${k}-${v}`}>
                        {k}：{v}
                      </span>
                    ))}
                  </div>
                ) : null}
                <p className="actor-sub muted">
                  {actorLoading
                    ? '正在读取影人资料与出演作品…'
                    : actorInfo
                      ? `作品按知名度排序（豆瓣评价人数），共 ${actorInfo.works.length} 部`
                      : '暂时没匹配到这位影人的豆瓣资料，可以关掉重试一次。'}
                </p>
              </div>
            </div>
            <div className="actor-body">
              {actorLoading ? (
                <div className="actor-works">
                  {Array.from({ length: 9 }).map((_, i) => (
                    <span className="actor-work-sk" key={i} />
                  ))}
                </div>
              ) : actorInfo?.works?.length ? (
                <div className="actor-works">
                  {actorInfo.works.map((w) => {
                    const r0 = w.roles?.length
                      ? String(w.roles[0]).replace(/^演员\s*/, '').replace(/^[－\-—·\s]+/, '')
                      : ''
                    return (
                      <button
                        type="button"
                        className="actor-work"
                        key={w.id}
                        title={`${w.title}${w.year ? `（${w.year}）` : ''} · 点开看片`}
                        disabled={Boolean(workBusy)}
                        onClick={() => void openWork(w.title, w.year)}
                      >
                        <span className="actor-work-poster">
                          {w.pic ? (
                            <DoubanImage pic={w.pic} alt={w.title} />
                          ) : (
                            <span className="actor-work-noimg">{w.title.slice(0, 1)}</span>
                          )}
                          {w.rating > 0 ? <span className="actor-work-score">{w.rating.toFixed(1)}</span> : null}
                          {workBusy === w.title ? <span className="actor-work-busy">查找中…</span> : null}
                        </span>
                        <span className="actor-work-name">{w.title}</span>
                        <span className="actor-work-sub muted">
                          {w.year || '—'}
                          {r0 ? ` · ${r0}` : ''}
                          {w.count ? ` · ${countText(w.count)}` : ''}
                        </span>
                      </button>
                    )
                  })}
                </div>
              ) : (
                <p className="muted fs-13">豆瓣暂时没有给出这位影人的作品列表。</p>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {dlOpen ? (
        <div
          className="dl-mask"
          onClick={() => {
            if (!dlBusy) setDlOpen(false)
          }}
        >
          <div
            className="dl-modal"
            role="dialog"
            aria-modal="true"
            aria-label="选择下载集数"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="dl-modal-head">
              <div>
                <div className="dl-modal-title">下载 · {detail.name}</div>
                <div className="dl-modal-sub">
                  {metaLine([lineLabel(lines[dlLineIdx]?.name, dlLineIdx), `${lines[dlLineIdx]?.episodes?.length ?? 0} 集`, '离线保存到手机'])}
                </div>
              </div>
              <button type="button" className="dl-modal-close" aria-label="关闭" disabled={dlBusy} onClick={() => setDlOpen(false)}>
                <Icon name="close" size={18} />
              </button>
            </div>

            {lines.length > 1 ? (
              <div className="chip-row dl-line-row">
                {lines.map((l, i) =>
                  l.episodes?.length ? (
                    <button
                      type="button"
                      key={`${l.name}-${i}`}
                      className={`chip${i === dlLineIdx ? ' active' : ''}`}
                      disabled={dlBusy}
                      onClick={() => {
                        setDlLineIdx(i)
                        setDlSel(new Set(l.episodes.map((_e, k) => k)))
                      }}
                    >
                      {lineLabel(l.name, i)}
                      {l.episodes.length > 1 ? <span className="chip-count">{l.episodes.length}</span> : null}
                    </button>
                  ) : null
                )}
              </div>
            ) : null}

            <div className="dl-tools">
              <span className="muted">已选 {dlSel.size} 集</span>
              <div className="dl-tools-actions">
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => setDlSel(new Set((lines[dlLineIdx]?.episodes ?? []).map((_e, i) => i)))}
                >
                  全选
                </button>
                <button type="button" className="link-btn" onClick={() => setDlSel(new Set())}>
                  清空
                </button>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => {
                    const eps = lines[dlLineIdx]?.episodes ?? []
                    const start = saved && saved.lineIndex === dlLineIdx ? saved.epIndex : 0
                    setDlSel(new Set(eps.map((_e, i) => i).filter((i) => i >= start)))
                  }}
                >
                  当前及后续
                </button>
              </div>
            </div>

            <div className="dl-ep-grid">
              {(lines[dlLineIdx]?.episodes ?? []).map((ep, i) => {
                const on = dlSel.has(i)
                return (
                  <button
                    type="button"
                    key={`${ep.url}-${i}`}
                    className={`dl-ep${on ? ' on' : ''}`}
                    title={ep.name}
                    onClick={() => toggleDlEp(i)}
                  >
                    <span className="dl-ep-check">{on ? <Icon name="check" size={12} /> : null}</span>
                    <span className="dl-ep-name">{ep.name}</span>
                  </button>
                )
              })}
            </div>

            <div className="dl-modal-foot">
              <span className="muted">下载后可到「我的下载」离线播放</span>
              <div className="dl-modal-actions">
                <button type="button" className="btn" disabled={dlBusy} onClick={() => setDlOpen(false)}>
                  取消
                </button>
                <button type="button" className="btn btn-primary" disabled={dlBusy || !dlSel.size} onClick={() => void submitDl()}>
                  {dlBusy ? <span className="spin" /> : <Icon name="download" size={15} />} 开始下载（{dlSel.size}）
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
