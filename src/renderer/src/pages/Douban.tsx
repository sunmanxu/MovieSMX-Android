import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon } from '@/components/Icon'
import { httpBuffer } from '@native/http'
import { acquireImageSlot } from '@/lib/imgQueue'
import { toast, useStore } from '@/store'
import { DoubanLoginPanel } from '@/components/DoubanLoginPanel'
import { useLongPress } from '@/components/DoubanMarkMenu'
import type { DoubanInterest, DoubanStatus, Vod, VodBundle } from '@shared/types'

/* ------------------------------------------------------------------ 豆瓣封面加载 */

const DOUBAN_REFERER = 'https://movie.douban.com/'

/**
 * 豆瓣图床有防盗链：不带 Referer 直接 418，WebView 里 <img> 改不了请求头。
 * 所以封面统一走 CapacitorHttp 原生下载（带 Referer）→ 转 dataURL 给 img 显示。
 * 内存里留一份 LRU 缓存，滚回来不用重新下。
 */
const coverCache = new Map<string, string>()
const MAX_COVER_CACHE = 300

function sniffMime(bytes: Uint8Array): string {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return 'image/png'
  if (bytes[0] === 0x47 && bytes[1] === 0x49) return 'image/gif'
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57) return 'image/webp'
  if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) return 'image/avif'
  return 'image/jpeg'
}

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  let bin = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const end = Math.min(i + CHUNK, bytes.length)
    let part = ''
    for (let j = i; j < end; j++) part += String.fromCharCode(bytes[j] as number)
    bin += part
  }
  return btoa(bin)
}

async function fetchDoubanCover(url: string): Promise<string> {
  const hit = coverCache.get(url)
  if (hit) {
    coverCache.delete(url)
    coverCache.set(url, hit)
    return hit
  }
  const buf = await httpBuffer(url, {
    referer: DOUBAN_REFERER,
    timeout: 15000,
    retries: 0,
    headers: { Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8' }
  })
  if (buf.byteLength < 200) throw new Error('封面内容为空')
  const dataUrl = `data:${sniffMime(new Uint8Array(buf, 0, 12))};base64,${toBase64(buf)}`
  coverCache.set(url, dataUrl)
  if (coverCache.size > MAX_COVER_CACHE) {
    const first = coverCache.keys().next().value
    if (first) coverCache.delete(first)
  }
  return dataUrl
}

interface DoubanCoverProps {
  pic: string
  title: string
  children?: ReactNode
}

/** 一张豆瓣海报：滚到附近才去下，进出共用 6 个下载位，靠前的卡片先出图 */
function DoubanCover({ pic, title, children }: DoubanCoverProps): JSX.Element {
  const boxRef = useRef<HTMLSpanElement>(null)
  const [near, setNear] = useState(false)
  const [src, setSrc] = useState('')
  const [failed, setFailed] = useState(false)

  useLayoutEffect(() => {
    if (near) return
    const el = boxRef.current
    if (!el) return
    if (typeof IntersectionObserver === 'undefined') {
      setNear(true)
      return
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNear(true)
          io.disconnect()
        }
      },
      { rootMargin: '600px 0px' }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [near])

  useEffect(() => {
    if (!near || !pic || src || failed) return
    let alive = true
    const ticket = acquireImageSlot()
    ticket.promise.then(async (release) => {
      if (!alive) {
        release()
        return
      }
      try {
        const data = await fetchDoubanCover(pic)
        if (alive) setSrc(data)
      } catch {
        if (alive) setFailed(true)
      } finally {
        release()
      }
    })
    return () => {
      alive = false
      ticket.cancel()
    }
  }, [near, pic, src, failed])

  return (
    <span className="db-poster" ref={boxRef}>
      <span className="db-noimg">{title.slice(0, 1)}</span>
      {src ? <img src={src} alt={title} decoding="async" draggable={false} /> : null}
      {children}
    </span>
  )
}

type Status = 'done' | 'wish'

const TABS: { key: Status; label: string; hint: string }[] = [
  { key: 'done', label: '看过', hint: '点一张卡，直接去站内搜同名片' },
  { key: 'wish', label: '想看', hint: '想看的先攒着，点开就是站内同名片' }
]

interface State {
  items: DoubanInterest[]
  total: number
  loading: boolean
  error?: string
}

const EMPTY: State = { items: [], total: 0, loading: true }

function DoubanInterestCard({
  it,
  busy,
  onOpen,
  onChanged
}: {
  it: DoubanInterest
  busy: boolean
  onOpen: () => void
  onChanged: (status: DoubanStatus | 'none', id?: string) => void
}): JSX.Element {
  const press = useLongPress({ name: it.title, year: it.year, doubanId: it.id, onChanged })
  return (
    <button
      type="button"
      className="db-card"
      title={`${it.title}${it.year ? ` (${it.year})` : ''}`}
      {...press}
      onClick={onOpen}
    >
      <DoubanCover pic={it.pic} title={it.title}>
        {it.rating > 0 ? <span className="db-rate">{it.rating.toFixed(1)}</span> : null}
        {it.myRating > 0 ? <span className="db-mine">★{it.myRating}</span> : null}
        {busy ? (
          <span className="db-busy">
            <span className="db-spin" />
          </span>
        ) : null}
      </DoubanCover>
      <span className="db-title">{it.title}</span>
      <span className="db-year">{it.year || '—'}</span>
    </button>
  )
}

export function Douban(): JSX.Element {
  const navigate = useNavigate()
  const [tab, setTab] = useState<Status>('done')
  const [data, setData] = useState<Record<Status, State>>({
    done: EMPTY,
    wish: { ...EMPTY }
  })
  const [busy, setBusy] = useState('')
  /** 豆瓣账号与评分登录面板（从设置页移到这里） */
  const [acctOpen, setAcctOpen] = useState(false)
  const hasCookie = useStore((s) => Boolean((s.settings.doubanCookie ?? '').trim()))

  const load = useCallback(async (status: Status, force = false): Promise<void> => {
    setData((d) => ({ ...d, [status]: { ...d[status], loading: true, error: undefined } }))
    try {
      const r = await window.api.doubanInterests(status, force)
      setData((d) => ({
        ...d,
        [status]: { items: r.items, total: r.total, loading: false, error: r.ok ? undefined : r.error }
      }))
    } catch (err) {
      // 接口抛错也必须把 loading 收掉，不然界面会一直卡在骨架屏
      setData((d) => ({
        ...d,
        [status]: {
          ...d[status],
          loading: false,
          error: (err as Error)?.message || '拉取片单出错了，稍后再试'
        }
      }))
    }
  }, [])

  // 两栏串行拉：第一次真去豆瓣敲一次门，第二次是内存里分桶，几毫秒就回来
  useEffect(() => {
    let alive = true
    void (async () => {
      await load('done')
      if (alive) await load('wish')
    })()
    return () => {
      alive = false
    }
  }, [load])

  const cur = data[tab]

  /** 切栏：列表整块重挂（带淡入），顺手回到顶部，别让人以为没变 */
  const pickTab = (k: Status): void => {
    setTab(k)
    document.querySelector('.app-content')?.scrollTo({ top: 0 })
  }

  /** 从一堆同名候选里挑最像的那部：先同年同名，再同名；loose 时才允许兜底取第一个 */
  const pick = (list: VodBundle[], it: DoubanInterest, loose: boolean): Vod | null => {
    const ok = list.filter((b) => b.items.length)
    if (!ok.length) return null
    const norm = (s: string): string => s.replace(/[\s·・:：\-—()（）.]/g, '').toLowerCase()
    const t = norm(it.title)
    const sameYear = it.year ? ok.filter((b) => (b.year || '').startsWith(it.year)) : []
    const find = (arr: VodBundle[]): VodBundle | undefined =>
      arr.find((b) => norm(b.name) === t) ??
      arr.find((b) => {
        const n = norm(b.name)
        return n.length > 2 && (n.includes(t) || t.includes(n))
      })
    const best = find(sameYear) ?? find(ok) ?? (loose ? sameYear[0] ?? ok[0] : undefined)
    return best ? best.items[0] : null
  }

  /*
   * 点一张卡就搜片：搜索是流式的，哪个站点先回来先算，
   * 一般一两秒就能跳详情，不用干等所有站点都查完。
   */
  const open = async (it: DoubanInterest): Promise<void> => {
    if (busy) return
    setBusy(it.id)
    toast(`正在站内找《${it.title}》…`)
    const streamId = `${Date.now()}-${Math.random()}`
    let done = false
    let off = (): void => undefined
    const go = (vod: Vod): void => {
      if (done) return
      done = true
      off()
      navigate(`/detail/${encodeURIComponent(vod.siteId)}/${encodeURIComponent(vod.vodId)}`, {
        state: vod
      })
    }
    off = window.api.onSearchChunk((sid, list) => {
      if (sid !== streamId) return
      const hit = pick(list as VodBundle[], it, false)
      if (hit) go(hit)
    })
    try {
      const all = (await window.api.search(it.title, streamId)) as VodBundle[]
      if (!done) {
        const hit = pick(all, it, true)
        if (hit) go(hit)
        else toast(`站内没搜到《${it.title}》`)
      }
    } catch {
      if (!done) toast('搜索出错了，稍后再试')
    } finally {
      off()
      setBusy('')
    }
  }

  const reloadAfterLogin = (): void => {
    toast('豆瓣已登录，正在拉取片单…')
    // 串行拉：看过 拉全量并写缓存，想看 直接用刚写好的缓存分桶，避免并发重复请求豆瓣
    void (async () => {
      await load('done', true)
      await load('wish')
    })()
  }

  return (
    <div className="page db-page">
      <div className="cat-bar">
        <h2 className="page-title">豆瓣</h2>
        <div className="cat-tools">
          <span className="cat-count">
            看过 {data.done.total || data.done.items.length} · 想看 {data.wish.total || data.wish.items.length}
          </span>
          <div className="seg seg-sm" role="group" aria-label="片单">
            {TABS.map((t) => {
              const n = data[t.key].total || data[t.key].items.length
              return (
                <button
                  type="button"
                  key={t.key}
                  className={tab === t.key ? 'on' : ''}
                  onClick={() => pickTab(t.key)}
                >
                  {t.label}
                  {n > 0 ? <span className="seg-n">{n}</span> : null}
                </button>
              )
            })}
          </div>
          <button
            type="button"
            className={`btn btn-sm db-tool-btn${acctOpen ? ' is-on' : ''}`}
            title="豆瓣账号与评分登录"
            aria-expanded={acctOpen}
            onClick={() => setAcctOpen((v) => !v)}
          >
            <Icon name="douban" size={13} /> {hasCookie ? '已登录豆瓣' : '登录豆瓣'}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            title="重新从豆瓣拉一次"
            disabled={cur.loading}
            onClick={() => void load(tab, true)}
          >
            <Icon name="refresh" size={13} /> 刷新
          </button>
        </div>
      </div>

      {acctOpen ? (
        <div className="db-acct-fold">
          <DoubanLoginPanel
            onLoggedIn={() => {
              setAcctOpen(false)
              reloadAfterLogin()
            }}
          />
        </div>
      ) : null}

      <p className="db-hint">{TABS.find((t) => t.key === tab)?.hint}</p>

      {cur.loading && !cur.items.length ? (
        <div className="db-grid">
          {Array.from({ length: 18 }).map((_, i) => (
            <div className="db-card db-skel" key={i}>
              <span className="sk-poster skeleton" />
              <span className="db-title"> </span>
            </div>
          ))}
        </div>
      ) : null}

      {!cur.loading && cur.error ? (
        <div className="empty">
          <Icon name="star" size={24} />
          <p>{cur.error}</p>
          {cur.error.includes('登录') ? (
            <button type="button" className="btn btn-primary" onClick={() => setAcctOpen(true)}>
              登录豆瓣
            </button>
          ) : null}
        </div>
      ) : null}

      {!cur.loading && !cur.error && !cur.items.length ? (
        <div className="empty">
          <Icon name="star" size={24} />
          <p>豆瓣里这一栏还是空的。</p>
        </div>
      ) : null}

      {cur.items.length ? (
        <div className="db-grid" key={tab}>
          {cur.items.map((it) => (
            <DoubanInterestCard
              key={`${it.id}-${it.createTime ?? ''}`}
              it={it}
              busy={busy === it.id}
              onOpen={() => void open(it)}
              onChanged={(status) => {
                const keep: DoubanStatus | 'none' = tab === 'done' ? 'done' : 'mark'
                if (status === keep) return
                setData((d) => ({
                  ...d,
                  [tab]: {
                    ...d[tab],
                    items: d[tab].items.filter((x) => x.id !== it.id),
                    total: Math.max(0, d[tab].total - 1)
                  }
                }))
                // 另一栏的缓存已在写回时更新，顺手刷新，切过去就能看到
                void load(tab === 'done' ? 'wish' : 'done')
              }}
            />
          ))}
        </div>
      ) : null}

      {cur.items.length ? (
        <p className="db-foot">
          共 {cur.total || cur.items.length} 部，来自你自己的豆瓣账号；点卡片会在站内自动找同名片。
        </p>
      ) : null}
    </div>
  )
}
