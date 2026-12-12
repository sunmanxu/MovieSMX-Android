/**
 * 临时诊断：遍历全部订阅源，验证「列表 → 详情 → 解析 → m3u8 → 首个分片」整条链路。
 * 只用来判断哪个源在平板当前网络下真能出画面，定稿前删除本文件与 bootstrap 里的调用。
 */
import { httpBuffer, httpText } from './http'
import { listSite, detailSite } from './cms'
import { resolvePlayUrl } from './resolve'
import { activeSites } from './service'

function origin(url: string): string | undefined {
  try {
    return `${new URL(url).origin}/`
  } catch {
    return undefined
  }
}

function abs(base: string, rel: string): string {
  try {
    return new URL(rel, base).toString()
  } catch {
    return rel
  }
}

function firstLine(txt: string, skipComment = true): string | undefined {
  return txt
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && (!skipComment || !l.startsWith('#')))
}

type ProbeSite = { id: string; name: string; api: string }

async function probeOne(site: ProbeSite): Promise<string> {
  const { name, api } = site
  const ref = origin(api)
  const t0 = Date.now()
  try {
    const list = await listSite(site, 1, undefined, 8000)
    const vod = list.find((v) => v.name)
    if (!vod) return `${name}\t空列表`
    const d = await detailSite(site, vod.vodId)
    const ep = d?.lines?.[0]?.episodes?.[0]
    if (!ep) return `${name}\t无播放地址`
    const r = await resolvePlayUrl(ep.url, ref)
    if (!r.ok || !r.url) return `${name}\t解析失败 ${r.error ?? ''}`
    let url = r.url
    let txt = await httpText(url, { timeout: 12000, referer: ref })
    if (txt.includes('#EXT-X-STREAM-INF')) {
      const sub = firstLine(txt)
      if (sub) {
        url = abs(url, sub)
        txt = await httpText(url, { timeout: 12000, referer: ref })
      }
    }
    const seg = firstLine(txt)
    if (!seg) return `${name}\tm3u8无分片 len=${txt.length}`
    const segUrl = abs(url, seg)
    const buf = await httpBuffer(segUrl, { timeout: 15000, referer: ref })
    const sec = ((Date.now() - t0) / 1000).toFixed(1)
    return `${name}\t可播 m3u8=${txt.length}B 分片=${buf.byteLength}B ${sec}s\n\tSEG=${segUrl}`
  } catch (e) {
    const msg = String((e as Error)?.message ?? e)
    return `${name}\t失败 ${msg}`
  }
}

/** 并发 4 跑完全部源，结果一次性打进 console */
export async function runProbe(): Promise<void> {
  const sites = activeSites()
  console.log(`[probe2] 开始，共 ${sites.length} 个源`)
  const results: string[] = []
  const queue = [...sites]
  const workers = Array.from({ length: 4 }, async () => {
    for (;;) {
      const site = queue.shift()
      if (!site) return
      const line = await probeOne(site)
      results.push(line)
      console.log(`[probe2] ${line}`)
    }
  })
  await Promise.all(workers)
  const ok = results.filter((r) => r.includes('可播'))
  console.log(`[probe2] ==== 汇总：可播 ${ok.length}/${sites.length} ====`)
  ok.forEach((r) => console.log(`[probe2] ✔ ${r.split('\n')[0]}`))
}
