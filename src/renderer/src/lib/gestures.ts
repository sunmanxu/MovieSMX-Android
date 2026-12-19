/**
 * 系统手势热区统一配置。
 *
 * Android 手势导航下，从屏幕左右边缘侧滑是「返回」，从最底端上滑是「回桌面」。
 * 应用自己的横滑切分类 / 长按调速 / 抽屉拖动都要避开这些区域，
 * 否则会在边缘把系统手势吃掉，表现成「上滑回不了桌面」「侧滑返回失效」。
 */
export const SYSTEM_EDGE = {
  side: 24,
  top: 12,
  bottom: 72
} as const

export function inSystemGestureZone(
  x: number,
  y: number,
  width: number = typeof window === 'undefined' ? 0 : window.innerWidth,
  height: number = typeof window === 'undefined' ? 0 : window.innerHeight
): boolean {
  if (!width || !height) return false
  return (
    x <= SYSTEM_EDGE.side ||
    x >= width - SYSTEM_EDGE.side ||
    y <= SYSTEM_EDGE.top ||
    y >= height - SYSTEM_EDGE.bottom
  )
}