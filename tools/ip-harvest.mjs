/**
 * 生成「离线内置片单」：拿内置规则表去公开采集站搜一遍，
 * 每条规则对上一部真片，就记下 名字 / 年份 / 系列 / 第几部 / 时间线序号，
 * 封面落到 public/ipcovers（文件名就是原图 URL 的 sha1，和 App 内逻辑一致）。
 *
 * 产物：src/renderer/public/ipstatic.json
 *   [ [owner, series, no, line, year, kind, name, picPath], ... ]
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { IP_RULES, ipNorm } from './_ipdb.mjs'
import { PRESET_SITES } from './_preset.mjs'

const ROOT = path.resolve('.')
const COVER_DIR = path.join(ROOT, 'src/renderer/public/ipcovers')
const MANIFEST_PATH = path.join(COVER_DIR, 'manifest.json')
const OUT = path.join(ROOT, 'src/renderer/public/ipstatic.json')

const WORKING = ['ffzy', 'zuid', 'guangsu', 'jyzy', 'huya', 'huohu', 'bdzy']
const SITES = PRESET_SITES.filter((s) => WORKING.includes(s.key))

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'))
const sha1 = (t) => crypto.createHash('sha1').update(t).digest('hex')

async function search(site, wd) {
  const url = new URL(site.api)
  url.searchParams.set('ac', 'detail')
  url.searchParams.set('wd', wd)
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(9000) })
    const txt = await r.text()
    const json = JSON.parse(txt)
    return (json.list ?? [])
      .map((x) => ({
        name: String(x.vod_name ?? '').trim(),
        year: String(x.vod_year ?? '').trim(),
        pic: String(x.vod_pic ?? '').trim(),
        type: String(x.type_name ?? '').trim()
      }))
      .filter((v) => v.name)
  } catch {
    return []
  }
}

/** 简单并发池 */
async function pool(items, limit, fn) {
  const out = []
  let i = 0
  const workers = Array.from({ length: limit }, async () => {
    while (i < items.length) {
      const idx = i++
      out[idx] = await fn(items[idx], idx)
    }
  })
  await Promise.all(workers)
  return out
}

/* ------------------------------------------------ 1. 按关键词搜一圈 */
const kws = [...new Set(IP_RULES.map((r) => r.kw))]
const byKw = new Map()
console.log(`关键词 ${kws.length} 个 × 站点 ${SITES.length} 个`)
let doneKw = 0
await pool(kws, 6, async (kw) => {
  const lists = await Promise.all(SITES.map((s) => search(s, kw)))
  byKw.set(
    kw,
    lists.flat().filter((v) => v.pic)
  )
  doneKw++
  if (doneKw % 10 === 0) console.log(`  搜到 ${doneKw}/${kws.length}`)
})

/* ------------------------------------------------ 2. 每条规则对一部 */
const matched = []
const missed = []
for (const rule of IP_RULES) {
  const pool_ = byKw.get(rule.kw) ?? []
  const norm = (v) => ipNorm(v.name)
  let hit = pool_.filter((v) => rule.re.test(norm(v)))
  if (rule.year) {
    const y = String(rule.year)
    const withYear = hit.filter((v) => v.year === y || v.year.startsWith(y))
    if (withYear.length) hit = withYear
  }
  // 同名多版本里优先带年份、其次名字最短（更像正片而不是「合集」）
  hit.sort((a, b) => (b.year ? 1 : 0) - (a.year ? 1 : 0) || a.name.length - b.name.length)
  const best = hit[0]
  if (best) matched.push({ rule, vod: best })
  else missed.push(rule)
}
console.log(`规则 ${IP_RULES.length} 条：对上 ${matched.length}，没对上 ${missed.length}`)

/* ------------------------------------------------ 3. 封面落地 */
const newCovers = []
async function localPic(url) {
  if (!url) return ''
  if (!/^https?:\/\//i.test(url)) return ''
  const h = sha1(url)
  const ext = manifest[h]
  if (ext) return `/ipcovers/${h}.${ext}`
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(12000) })
    if (!r.ok) return ''
    const buf = Buffer.from(await r.arrayBuffer())
    if (buf.length < 2000) return ''
    const ct = (r.headers.get('content-type') ?? '').toLowerCase()
    const e = ct.includes('png') ? 'png' : ct.includes('webp') ? 'webp' : 'jpg'
    fs.writeFileSync(path.join(COVER_DIR, `${h}.${e}`), buf)
    manifest[h] = e
    newCovers.push(`${h}.${e}`)
    return `/ipcovers/${h}.${e}`
  } catch {
    return ''
  }
}

let n = 0
const rows = await pool(matched, 5, async ({ rule, vod }) => {
  const p = await localPic(vod.pic)
  n++
  if (n % 20 === 0) console.log(`  封面 ${n}/${matched.length}`)
  return [
    rule.owner,
    rule.series,
    rule.no ?? 1,
    rule.line,
    Number(vod.year) || rule.year || 0,
    rule.kind,
    vod.name,
    p
  ]
})

fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest))
fs.writeFileSync(OUT, JSON.stringify(rows))
console.log(`写入 ${OUT}：${rows.length} 条，封面新增 ${newCovers.length} 张`)
console.log(`没有封面的：${rows.filter((r) => !r[7]).length} 条`)

/* ------------------------------------------------ 4. 没对上的留个清单 */
if (missed.length) {
  fs.writeFileSync(
    path.join(ROOT, 'tools/_ip-missed.json'),
    JSON.stringify(missed.map((r) => ({ owner: r.owner, series: r.series, no: r.no, kw: r.kw, re: String(r.re) })), null, 1)
  )
  console.log('没对上清单 → tools/_ip-missed.json')
}
