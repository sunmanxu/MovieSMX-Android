/**
 * 分类页 4K 过滤与时间排序（默认 / 最新）共用的规则。
 */

/** 分类排序方式：默认混合 / 最新（年份、更新时间从新到旧） */
export const K4_SORTS = ['default', 'newest'] as const
export type K4Sort = (typeof K4_SORTS)[number]

export const K4_SORT_OPTIONS: { key: K4Sort; label: string; title: string }[] = [
  { key: 'default', label: '默认', title: '默认混合排序' },
  { key: 'newest', label: '最新', title: '按年份和更新时间从新到旧' }
]

const K4_SORT_SET = new Set<string>(K4_SORTS)

export function isK4Sort(v: unknown): v is K4Sort {
  return typeof v === 'string' && K4_SORT_SET.has(v)
}

/** 分类名的新鲜度权重（越小越新）：最新/热播类靠前，经典/盘点类靠后 */
export function k4FreshnessOfTypeName(name: string): number {
  const n = String(name ?? '').trim()
  if (!n) return 3
  if (/最新|新片|新剧|新番|新上|首发|^新/.test(n)) return 0
  if (/热播|热门|推荐/.test(n)) return 1
  if (/经典|老片|怀旧|TOP250|冷门|蓝光|原盘|家庭影院|合集|完结/i.test(n)) return 3
  return 2
}

/**
 * 从 Vod 的 year / remarks / name 里提取用于「从新到旧」排序的年份与日期。
 * 没有年份返回 hasYear=false；能识别到完整日期时按日期排得更细。
 */
export function k4RecencyOf(v: {
  name?: string
  remarks?: string
  year?: string
}): { year: number; date: number; hasYear: boolean } {
  const nowY = new Date().getFullYear()
  const maxY = nowY + 1
  const okYear = (n: number): boolean => n >= 1900 && n <= maxY
  let year = 0
  let month = 0
  let day = 0

  const yField = String(v.year ?? '').match(/(?:19|20)\d{2}/)?.[0]
  if (yField && okYear(Number(yField))) year = Number(yField)

  const text = `${String(v.remarks ?? '')} ${String(v.name ?? '')}`
  // 完整日期：2026-12-08 / 2026/12/08 / 2026年12月8日
  let m = /((?:19|20)\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/.exec(text)
  if (m) {
    const y = Number(m[1])
    const mo = Number(m[2])
    const d = Number(m[3])
    if (okYear(y) && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      year = y
      month = mo
      day = d
    }
  }
  if (!month) {
    m = /(?:^|[^\d])((?:19|20)\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:[^\d]|$)/.exec(text)
    if (m) {
      const y = Number(m[1])
      const mo = Number(m[2])
      const d = Number(m[3])
      if (okYear(y)) {
        year = y
        month = mo
        day = d
      }
    }
  }
  if (!year) {
    const re = /(?:19|20)\d{2}/g
    let mm: RegExpExecArray | null
    while ((mm = re.exec(text))) {
      const y = Number(mm[0])
      if (okYear(y)) {
        year = y
        break
      }
    }
  }
  const date = year ? year * 10000 + month * 100 + day : 0
  return { year, date, hasYear: year > 0 }
}