import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { imgUrl, isCoverLoaded, markCoverLoaded } from '@/lib/img'
import { metaKeyOf } from '@/lib/rating'
import { altPics } from '@/lib/picFix'
import { touchRating, useStore } from '@/store'
import { acquireImageSlot } from '@/lib/imgQueue'
import {
  forgetNativeFail,
  isNativeHostDown,
  nativeImage,
  nativeImgMode,
  peekNativeImage,
  setNativeImgMode
} from '@native/imgCache'

interface Props {
  src?: string
  name: string
  /** 有年份时匹配更准（同名不同年的片很多） */
  year?: string
  /** 别名：英文原名藏在里面，烂番茄靠它搜 */
  sub?: string
  /** 补图要用的定位（同一部片别的站通常还有图） */
  siteId?: string
  vodId?: string
  className?: string
  /** 关掉就不显示豆瓣/烂番茄角标（播放页里的小图不需要） */
  noBadge?: boolean
  /** 首屏优先卡：不等观察器，挂载即排队下载 */
  eager?: boolean
}

const isHttp = (u: string): boolean => /^https?:\/\//i.test(u)

/**
 * 海报：图挂了就退化成首字占位，不留一片空白。
 *
 * 这里不用原生 loading="lazy"（它只在快进屏幕时才开始下载，一滚就得等），
 * 改成自己提前 1000px 预取封面 + 评分：滚动到的时候图已经在磁盘缓存里了。
 *
 * 取图是一条链：本地缓存 → 原图直连 → 同片别站的海报 → 原生通道兜底 → 首字占位。
 * 原生通道来自平板版：部分安卓/鸿蒙 WebView 会拦图床或校验 UA/Referer，
 * WebView 直连失败一次后整屏切到 CapacitorHttp 原生取图转 blob，避免满屏只有首字。
 * 手机版新增的 6 并发顺序队列保留，靠前的卡片先排队、先出图。
 */
export function Poster({ src, name, year, sub, siteId, vodId, className, noBadge, eager }: Props): JSX.Element {
  const nativeDefault = nativeImgMode()
  const initialHttp = Boolean(src && isHttp(src))
  const initialBlob = nativeDefault && initialHttp ? peekNativeImage(src as string) : ''
  const initialDirectLoaded =
    Boolean(src) && (!nativeDefault || !initialHttp) && isCoverLoaded(src)
  const [broken, setBroken] = useState(false)
  // 首屏 eager 卡片首轮渲染就直接参与下载，不等 layout effect 后再 setNear 触发二次渲染
  const [near, setNear] = useState(Boolean(eager))
  // 本次会话已经显示过 / 内存里已经有 blob：挂载即出图，不闪灰色骨架
  const [loaded, setLoaded] = useState(Boolean(initialBlob) || initialDirectLoaded)
  /** 同片别站的海报，原图彻底废了才用 */
  const [alts, setAlts] = useState<string[]>([])
  /** 当前试到链路第几级 */
  const [idx, setIdx] = useState(0)
  /** 第几次原地重试：只是给 URL 换个小尾巴，绕开浏览器对 404 的临时缓存 */
  const [retry, setRetry] = useState(0)
  const retryRef = useRef(0)
  const askedAlt = useRef(false)
  /** 原生通道取回来的 blob 地址：WebView 直连失败后用它顶上 */
  const [blobSrc, setBlobSrc] = useState(initialBlob)
  const nativeTried = useRef(false)
  /** 全局模式：安卓端都走原生通道（带磁盘缓存）；其他环境直连失败后也会切过来 */
  const [nativeOn, setNativeOn] = useState(nativeDefault)
  const box = useRef<HTMLDivElement>(null)
  /** 是否拿到了全局下载队列的名额（按卡片顺序排队，靠前的先下） */
  const [gate, setGate] = useState(false)
  const releaseRef = useRef<(() => void) | null>(null)
  const releaseSlot = useCallback((): void => {
    const rel = releaseRef.current
    releaseRef.current = null
    if (rel) rel()
    setGate(false)
  }, [])
  const key = year !== undefined ? metaKeyOf(name, year) : ''
  // noBadge 卡片不订阅评分状态，避免评分更新引起无关重渲染
  const rating = useStore((s) => (noBadge || !key ? undefined : s.ratings[key]))

  /*
   * 首屏这几排不等 IntersectionObserver 回调（它在布局之后才派发，白白晚一两拍）：
   * 挂载时同步量一次位置，在预取范围内就当场点亮；屏幕外的才交给观察器。
   */
  useLayoutEffect(() => {
    const el = box.current
    if (eager) return
    if (!el || near) return
    const r = el.getBoundingClientRect()
    const hasBox = r.width > 0 || r.height > 0
    const vh = window.innerHeight || 800
    const vw = window.innerWidth || 400
    const margin = 700
    const mx = 240
    // display:none 的卡片（比如手机端隐藏的预览行）不提前下载；等真正显示时观察器再触发
    if (
      hasBox &&
      r.bottom > -margin &&
      r.top < vh + margin &&
      r.right > -mx &&
      r.left < vw + mx
    ) {
      setNear(true)
      return
    }
    // 老环境没有 IntersectionObserver 就直接加载，不至于白屏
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
      { rootMargin: `${margin}px 0px` }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [near, eager])

  // 滚进预取范围再去问评分，别一上来就把几百个片名砸给豆瓣
  useEffect(() => {
    if (!near || noBadge) return
    void touchRating(name, year ?? '', sub ?? '')
  }, [near, noBadge, name, year, sub])

  // 链路：缓存版原图 → 直连原图 → 别站海报（走缓存）
  const chain: string[] = []
  const pushChain = (u: string): void => {
    if (u && !chain.includes(u)) chain.push(u)
  }
  if (src) {
    pushChain(imgUrl(src))
    if (isHttp(src)) pushChain(src)
  }
  for (const a of alts) pushChain(imgUrl(a))
  const finalSrc = chain[idx] ?? ''
  const useNative = nativeOn && isHttp(finalSrc)

  /** 全链都走不通：最后试一次原生通道取图；连它也失败才认输给首字占位 */
  const giveUp = useCallback((): void => {
    if (!nativeTried.current && src && isHttp(src)) {
      nativeTried.current = true
      if (isNativeHostDown(src)) {
        releaseSlot()
        setBroken(true)
        return
      }
      void nativeImage(src).then((u) => {
        if (u) {
          setBlobSrc(u)
          setBroken(false)
          // 这张能救活，说明这台设备的 WebView 走不通图床，整屏都切原生
          setNativeImgMode(true)
          setNativeOn(true)
        } else {
          releaseSlot()
          setBroken(true)
        }
      })
      return
    }
    releaseSlot()
    setBroken(true)
  }, [src, releaseSlot])

  /** 往下退一级：链走完了再去捞别站海报，最后才认输显示首字 */
  const stepDown = useCallback((): void => {
    setLoaded(false)
    retryRef.current = 0
    if (idx + 1 < chain.length) {
      setIdx(idx + 1)
      return
    }
    if (!askedAlt.current && siteId && vodId) {
      askedAlt.current = true
      const baseLen = chain.length
      void altPics(name, siteId, vodId).then((list) => {
        if (list.length) {
          setAlts(list)
          setIdx(baseLen)
        } else {
          giveUp()
        }
      })
      return
    }
    giveUp()
  }, [idx, chain.length, name, siteId, vodId, giveUp])

  /**
   * 图挂了先原地重试两次再说。
   * 主进程那边封面是「同一张图只下一次」，切分类那一瞬间一批图同时进场时偶尔会超时，
   * 几秒后重试基本就出来了——直接判死反而会让整屏封面缺一块。
   */
  const retryLater = (): boolean => {
    const n = retryRef.current
    if (n >= 2) return false
    retryRef.current = n + 1
    setLoaded(false)
    window.setTimeout(
      () => setRetry((v) => v + 1),
      n === 0 ? 1400 : 3800
    )
    return true
  }

  // 走原生通道时拿到下载队列名额后直接取图（先查内存/磁盘缓存），不再先等 WebView 失败一轮
  useEffect(() => {
    if (!near || !useNative || !gate || blobSrc || loaded || broken || !finalSrc) return
    nativeTried.current = true
    let alive = true
    void nativeImage(finalSrc).then((u) => {
      if (!alive) return
      if (u) {
        setBlobSrc(u)
        setBroken(false)
      } else {
        releaseSlot()
        forgetNativeFail(finalSrc)
        // 图床已经熔断：不再排队重试，直接退下一级/首字占位，别拖住后面的封面
        if (isNativeHostDown(finalSrc) || !retryLater()) stepDown()
      }
    })
    return () => {
      alive = false
    }
  }, [near, useNative, gate, finalSrc, blobSrc, loaded, broken, releaseSlot, stepDown, retry])

  // 地址有时候既不 load 也不 error（图床把请求挂住），光靠 onError 会留一块空白。
  // 给 8 秒再不出图就先原地重试，重试用完才往下退一级。
  useEffect(() => {
    if (!near || loaded || broken || blobSrc || useNative || !finalSrc) return
    const t = window.setTimeout(() => {
      releaseSlot()
      if (!retryLater()) stepDown()
    }, 8000)
    return () => window.clearTimeout(t)
  }, [near, loaded, broken, blobSrc, useNative, finalSrc, retry, stepDown, releaseSlot])

  /**
   * 认输之后别钉死。开机那一瞬间几百张图一起进场，图床稍微慢半拍就会有一批判死，
   * 而漫威 / DC 现在两块常驻不卸载，判死的卡再也不会重新挂载——就永久钉在首字占位上。
   * 所以全链失败后再给三轮机会：20 秒冷却一次，窗口重新可见也立刻试一次。
   */
  const heals = useRef(0)
  useEffect(() => {
    if (!broken || heals.current >= 3) return
    const revive = (): void => {
      if (heals.current >= 3) return
      heals.current += 1
      askedAlt.current = false
      retryRef.current = 0
      nativeTried.current = false
      if (src) forgetNativeFail(src)
      setBlobSrc('')
      setAlts([])
      setIdx(0)
      setRetry(0)
      setBroken(false)
    }
    const t = window.setTimeout(revive, 20_000)
    const onShow = (): void => {
      if (document.visibilityState === 'visible') revive()
    }
    document.addEventListener('visibilitychange', onShow)
    return () => {
      window.clearTimeout(t)
      document.removeEventListener('visibilitychange', onShow)
    }
  }, [broken, src])

  // 重试时给 URL 挂个小尾巴：换一次浏览器缓存键，免得又拿到刚才那个 404
  const imgSrc = retry > 0 ? `${finalSrc}${finalSrc.includes('?') ? '&' : '?'}rt=${retry}` : finalSrc
  /** 原生通道取回的 blob 优先；切到原生模式后直连地址不再渲染，等 blob 回来 */
  const shownSrc = blobSrc || (useNative ? '' : imgSrc)
  const show = !broken && Boolean(blobSrc || imgSrc) && Boolean(shownSrc)
  // 图还没到位时别把大字首字亮出来（一屏大字母看着像"封面挂了"），换成微光骨架
  const loading = near && !loaded && !broken && Boolean(blobSrc || imgSrc)

  // 要下载时才去排队拿名额；拿到才开始渲染 <img> 或发原生取图请求
  const wantImg = near && !broken && !loaded && Boolean(blobSrc || imgSrc)
  useEffect(() => {
    if (!wantImg) return
    let live = true
    const ticket = acquireImageSlot()
    ticket.promise.then((release) => {
      if (!live) {
        release()
        return
      }
      releaseRef.current = release
      setGate(true)
    })
    return () => {
      live = false
      ticket.cancel()
      const rel = releaseRef.current
      releaseRef.current = null
      if (rel) rel()
      setGate(false)
    }
  }, [wantImg, imgSrc])

  return (
    <div className={`poster${loading ? ' is-loading' : ''}${className ? ` ${className}` : ''}`} ref={box}>
      {/* 占位常驻在最底层：加载中是微光骨架，真失败才退成首字 */}
      <span className="poster-ph">{name.slice(0, 1)}</span>
      {show && near && (blobSrc || gate || loaded) ? (
        <img
          key={blobSrc || retry}
          className={loaded ? 'in' : ''}
          src={shownSrc}
          alt={name}
          draggable={false}
          onDragStart={(e) => e.preventDefault()}
          decoding="async"
          referrerPolicy="no-referrer"
          ref={(el) => {
            if (!el) return
            try {
              ;(el as HTMLImageElement & { fetchPriority?: string }).fetchPriority = eager ? 'high' : 'auto'
            } catch {
              /* 老内核不认这个属性 */
            }
          }}
          onLoad={() => {
            retryRef.current = 0
            markCoverLoaded(src)
            releaseSlot()
            setLoaded(true)
          }}
          onError={() => {
            releaseSlot()
            // 已经在画原生取回的 blob：这时报错说明 blob 本身废了，直接认输
            if (blobSrc) {
              setBroken(true)
              return
            }
            // 已切到原生模式：直连失败是预期内的，等原生那边结果
            if (useNative) {
              giveUp()
              return
            }
            if (!retryLater()) stepDown()
          }}
        />
      ) : null}
      {!noBadge && rating?.douban ? (
        <span className="badge-douban" title={`豆瓣 ${rating.douban} 分`}>
          <span className="bd-num">{rating.douban.toFixed(1)}</span>
          <span className="bd-tag">豆瓣</span>
        </span>
      ) : null}
      {!noBadge && rating?.tomato ? (
        <span className="badge-tomato" title={`烂番茄新鲜度 ${rating.tomato}%`}>
          🍅 {rating.tomato}%
        </span>
      ) : null}
    </div>
  )
}