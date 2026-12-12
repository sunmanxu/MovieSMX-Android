/**
 * 封面补图：站点把老片的图删了、或者图床换了地址，卡片上就只剩一个字。
 * 同一部片别的站往往还留着图，所以这里失败时去同名片源里捞几张备用。
 *
 * 一部件只试一次：同一张坏图反复搜会让每个分类页都变慢。
 * 返回的是「候选列表」而不是单张——候选自己的图床也常挂，得能一张一张往下退。
 */
const tried = new Set<string>()
const cache = new Map<string, string[]>()

export async function altPics(name: string, siteId: string, vodId: string): Promise<string[]> {
  const key = name.trim()
  if (!key) return []
  const hit = cache.get(key)
  if (hit) return hit
  if (tried.has(key)) return []
  tried.add(key)
  try {
    const list = await window.api.others(siteId, vodId, key)
    const out: string[] = []
    for (const v of list) {
      const p = (v.pic ?? '').trim()
      if (p && !out.includes(p)) out.push(p)
      if (out.length >= 3) break
    }
    cache.set(key, out)
    return out
  } catch {
    /* 搜不到就算了，还有首字占位 */
    return []
  }
}
