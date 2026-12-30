/**
 * 4K 相关判断：卡片角标、线路识别、分类 4K 过滤共用。
 * 只认片源名、备注/片名/副标题和实际分辨率这类明确信号，不靠猜测。
 */

/** 片源名 / 订阅路径里明确带 4K / 2160P / UHD，或者是 4K 盘搜源 */
export function is4kSourceText(...texts: (string | null | undefined)[]): boolean {
  const text = texts.filter(Boolean).join(' ')
  return /4k|2160p?|uhd|盘搜/i.test(text)
}

/** 线路名里明确写 4K / 2160P / UHD / REMUX；4K 源里的线路也按 4K 算，除非自己标了 1080/高清 */
export function is4kLineText(name?: string | null, siteName?: string | null): boolean {
  const text = String(name ?? '')
  if (/4k|2160p?|uhd|remux|原盘/i.test(text)) return true
  if (/1080|720|标清|高清|超清|\bhd\b/i.test(text)) return false
  return is4kSourceText(siteName)
}

/** 视频实际解码宽度/高度是不是 4K（按长边 >= 3800 判断，覆盖 3840×… 与 4096×…） */
export function is4kResolution(width?: number, height?: number): boolean {
  return Math.max(width ?? 0, height ?? 0) >= 3800
}

/**
 * 一条影片条目是不是 4K：自带 4K/2160P/UHD 标注，或来自 4K 片源；
 * 片名/备注/副标题里明确标了 1080P / 720P / 标清的一律排除。
 */
export function is4kVod(v: {
  name?: string
  remarks?: string
  sub?: string
  siteName?: string
}): boolean {
  const quality = `${v.name ?? ''} ${v.remarks ?? ''} ${v.sub ?? ''}`
  if (/1080|720|标清/i.test(quality)) return false
  return is4kSourceText(quality) || is4kSourceText(v.siteName)
}