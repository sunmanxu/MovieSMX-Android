/**
 * 所有远程封面在桌面版都绕一层 smximg:// —— 主进程把图落到 data\covers，
 * 命中就直接读本地文件，重启后封面秒出。
 *
 * 安卓端没有这个协议，先直连图床原图（WebView 自带 HTTP 缓存）；
 * 磁盘级封面缓存放到 P3 再用 IndexedDB 补。
 */
const IS_ANDROID_APP = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent)

export function imgUrl(src?: string, referer?: string): string {
  if (!src) return ''
  if (!/^https?:\/\//i.test(src)) return src
  if (IS_ANDROID_APP) return src
  const r = referer ? `&r=${encodeURIComponent(referer)}` : ''
  return `smximg://get/?u=${encodeURIComponent(src)}${r}`
}

/** CSS background-image 用，自带 url("...") */
export function imgCss(src?: string, referer?: string): string {
  const u = imgUrl(src, referer)
  return u ? `url("${u.replace(/"/g, '%22')}")` : 'none'
}

// 预取用的 Image 要留引用，不然被 GC 时 Chromium 可能把还没下完的请求掐掉
const KEEP_IMGS: HTMLImageElement[] = []
const warmed = new Set<string>()
const prefetched = new Set<string>()

function preconnect(pic: string): void {
  try {
    const u = new URL(pic)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return
    if (warmed.has(u.origin)) return
    warmed.add(u.origin)
    const link = document.createElement('link')
    link.rel = 'preconnect'
    link.href = u.origin
    document.head.appendChild(link)
  } catch {
    /* 不是合法 URL 就算了 */
  }
}

/**
 * 卡片一出来就按顺序预取前 limit 张封面（先下最靠前的几张）。
 * 不等 React 挂载和 IntersectionObserver 回调，第一排能早一两拍发包；
 * 后面的 <img> 命中同一份 HTTP 缓存，不会再下一遍。
 */
export function prefetchCovers(items: { pic?: string }[], limit = 9): void {
  let n = 0
  for (const v of items) {
    if (n >= limit) break
    const pic = String(v?.pic ?? '')
    if (!pic) continue
    const u = imgUrl(pic)
    if (!u) continue
    if (prefetched.has(u)) {
      n++
      continue
    }
    prefetched.add(u)
    if (n < 3) preconnect(u)
    const im = new Image()
    im.decoding = 'async'
    try {
      ;(im as HTMLImageElement & { fetchPriority?: string }).fetchPriority = n < 6 ? 'high' : 'auto'
    } catch {
      /* 老内核不认这个属性 */
    }
    im.src = u
    KEEP_IMGS.push(im)
    n++
  }
  if (KEEP_IMGS.length > 240) KEEP_IMGS.splice(0, KEEP_IMGS.length - 240)
}
