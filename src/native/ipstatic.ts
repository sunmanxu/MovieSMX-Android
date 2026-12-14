import type { Vod } from '@shared/types'

/**
 * 打进度包里的漫威 / DC 片单。
 *
 * 之前漫威 / DC 只有「去采集站搜」一条路：断网、或者片源站挂了，
 * 打开就是一片空白，连海报墙都没有。这里把规则表里 129 部片子
 * （系列 / 第几部 / 时间线序号 / 年份 / 本地封面）先焊进包，
 * 线上搜不到的时候直接铺出来，点一张卡再去站内找片。
 *
 * 数据由 tools/ip-harvest.mjs 生成：拿规则表逐条去公开采集站对片，
 * 对上了就记下真片名和封面（封面按原图 URL 的 sha1 存进 public/ipcovers）。
 */

/** [owner, series, no, line, year, kind, name, pic] */
type Row = [string, string, number, number, number, string, string, string]

let rows: Row[] | null | undefined

async function load(): Promise<Row[] | null> {
  if (rows !== undefined) return rows
  try {
    const r = await fetch('/ipstatic.json', { cache: 'force-cache' })
    rows = r.ok ? ((await r.json()) as Row[]) : null
  } catch {
    rows = null
  }
  return rows
}

const EMPTY: Omit<Vod, 'siteId' | 'vodId' | 'name' | 'pic' | 'year' | 'ip'> = {
  siteName: '内置片单',
  sub: '',
  remarks: '',
  area: '',
  lang: '',
  actor: '',
  director: '',
  content: '',
  score: '',
  typeName: ''
}

/** 内置片单（按厂牌过滤），封面都是包里的本地文件，断网也能看 */
export async function staticIpPool(owner: 'marvel' | 'dc'): Promise<Vod[]> {
  const list = await load()
  if (!list) return []
  return list
    .filter((r) => r[0] === owner)
    .map((r, i) => ({
      ...EMPTY,
      siteId: 'ipstatic',
      vodId: `st${i}`,
      name: r[6],
      pic: r[7],
      year: r[4] ? String(r[4]) : '',
      ip: {
        owner: owner,
        kind: (r[5] === 'tv' ? 'tv' : 'movie') as 'tv' | 'movie',
        series: r[1],
        no: r[2],
        line: r[3]
      }
    }))
}
