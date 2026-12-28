/** 弹幕显示区域：10%~100% 的连续比例，同时兼容旧存档里的 full / half / quarter */
export function dmArea(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return Math.min(1, Math.max(0.1, v))
  const legacy: Record<string, number> = { full: 1, half: 0.5, quarter: 0.25 }
  return legacy[String(v)] ?? 0.25
}

/** 同上，取百分比整数，给面板显示用 */
export function dmAreaPct(v: unknown): number {
  return Math.round(dmArea(v) * 100)
}

/**
 * 弹幕起始高度：距画面顶部的百分比（0~40）。
 * 老版本是写死的 56px，在竖屏里大约就是 8%；横屏画面矮，56px 顶下去就太靠下了，
 * 所以改成百分比 + 可调，横屏自己会跟着等比上移。
 */
export function dmTopPct(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.min(40, Math.max(0, Math.round(v)))
  return 8
}
