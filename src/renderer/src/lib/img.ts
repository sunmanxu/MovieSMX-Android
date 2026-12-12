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
