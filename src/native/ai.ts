import type { AiChatMessage, Vod } from '@shared/types'
import { getSettings } from './stores'
import { httpPostJson } from './http'
import * as svc from './service'

function apiUrl(base: string): string {
  const b = String(base || '').trim().replace(/\/+$/, '')
  if (!b) return 'https://api.deepseek.com/v1/chat/completions'
  if (/\/chat\/completions$/i.test(b)) return b
  return `${b}/chat/completions`
}

export async function aiChat(
  messages: { role: 'system' | 'user' | 'assistant'; content: string }[]
): Promise<{ ok: boolean; content?: string; error?: string }> {
  const s = getSettings()
  if (!s.aiKey?.trim()) return { ok: false, error: '还没有填写 AI API Key（在 AI 找片页右上角设置）' }
  try {
    const data = await httpPostJson<any>(
      apiUrl(s.aiBase || 'https://api.deepseek.com/v1'),
      { model: s.aiModel || 'deepseek-chat', messages, temperature: 0.4, stream: false },
      {
        timeout: 60000,
        headers: { Authorization: `Bearer ${s.aiKey.trim()}` }
      }
    )
    const content = data?.choices?.[0]?.message?.content
    if (typeof content !== 'string') {
      const err = data?.error?.message ? String(data.error.message) : '模型没有返回内容'
      return { ok: false, error: err }
    }
    return { ok: true, content }
  } catch (e) {
    return { ok: false, error: (e as Error)?.message || 'AI 请求失败' }
  }
}

interface AiRec {
  title: string
  year?: string
  reason?: string
}

function parseRecs(content: string): AiRec[] {
  const clean = String(content || '')
    .replace(/```json/gi, '')
    .replace(/```/g, '')
    .trim()
  let arr: unknown = null
  try {
    arr = JSON.parse(clean)
  } catch {
    const a = clean.indexOf('[')
    const b = clean.lastIndexOf(']')
    if (a >= 0 && b > a) {
      try {
        arr = JSON.parse(clean.slice(a, b + 1))
      } catch {
        arr = null
      }
    }
  }
  if (Array.isArray(arr)) {
    return arr
      .map((x: any) => ({
        title: String(x?.title ?? x?.name ?? x?.片名 ?? '').trim(),
        year: String(x?.year ?? x?.年份 ?? '').trim(),
        reason: String(x?.reason ?? x?.理由 ?? '').trim()
      }))
      .filter((x) => x.title)
      .slice(0, 8)
  }
  // 模型没按 JSON 回：退化成「《片名》」或每行 1. 片名 的提取
  const out: AiRec[] = []
  for (const line of clean.split(/\r?\n/)) {
    const m = /《([^》]{1,40})》/.exec(line) || /^\s*(?:\d+[.、)]|[-*])\s*([^\s—\-:：]{1,40})/.exec(line)
    if (m?.[1] && !out.some((x) => x.title === m[1])) out.push({ title: m[1]!.trim(), reason: line.trim() })
    if (out.length >= 6) break
  }
  return out
}

function norm(s: string): string {
  return String(s || '')
    .replace(/[（(][^)）]*[)）]/g, '')
    .replace(/[\s·:：\-—_,，.。!！?？'"“”‘’]/g, '')
    .toLowerCase()
}

function scoreVod(v: Vod, rec: AiRec): number {
  const name = norm(v.name)
  const title = norm(rec.title)
  let sc = 0
  if (name === title) sc += 100
  else if (name.includes(title) || title.includes(name)) sc += 60
  if (rec.year && String(v.year || '').includes(rec.year)) sc += 20
  if (v.pic) sc += 5
  const bad = /枪版|抢先|TS版|TC版|CAM/i.test(`${v.name} ${v.remarks}`)
  if (bad) sc -= 80
  if (/高清|1080|HD/i.test(v.remarks)) sc += 4
  return sc
}

/** 把 AI 回复里的片名拿去找聚合片源，返回可点击的推荐卡片 */
export async function aiResolvePicks(content: string): Promise<AiChatMessage['picks']> {
  const recs = parseRecs(content)
  if (!recs.length) return []
  const all: NonNullable<AiChatMessage['picks']> = []
  const seen = new Set<string>()
  for (const rec of recs.slice(0, 6)) {
    let chosen: Vod | null = null
    try {
      const bundles = await svc.search(rec.title)
      const cands = bundles.flatMap((b) => b.items)
      const ranked = cands
        .map((v) => ({ v, sc: scoreVod(v, rec) }))
        .filter((x) => x.sc >= 40)
        .sort((a, b) => b.sc - a.sc)
      chosen = ranked[0]?.v ?? null
      // 同一部片再给 1-2 个备用站点，详情页里可换源
      const extras: Vod[] = []
      for (const x of ranked.slice(1)) {
        if (extras.length >= 2) break
        if (x.v.name === chosen?.name && x.v.siteId !== chosen?.siteId) extras.push(x.v)
      }
      const head = {
        ...(chosen || {}),
        title: rec.title,
        year: rec.year || chosen?.year || '',
        reason: rec.reason || ''
      }
      const key = `${head.siteId || ''}:${head.vodId || ''}:${rec.title}`
      if (!seen.has(key)) {
        seen.add(key)
        all.push(head)
      }
      for (const e of extras) {
        const k2 = `${e.siteId}:${e.vodId}:${rec.title}`
        if (seen.has(k2)) continue
        seen.add(k2)
        all.push({
          ...e,
          title: rec.title,
          year: rec.year || e.year || '',
          reason: rec.reason || ''
        })
      }
    } catch {
      const key = `none:${rec.title}`
      if (!seen.has(key)) {
        seen.add(key)
        all.push({ title: rec.title, year: rec.year, reason: rec.reason })
      }
    }
  }
  return all
}

export const AI_SYSTEM_PROMPT = `你是 MovieSMX 的找片助手。用户用自然语言描述想看的片子，你只推荐 4-8 部真实存在的电影或剧集。
要求：
1. 优先推荐能通过国内采集站片名搜到的中文译名（不要编造不存在的片名）。
2. 避免枪版/抢先版；可以说明理由，例如“4K修复”“豆瓣高分”“同导演”。
3. 只输出 JSON 数组，不要输出解释或 markdown，格式：
[{"title":"中文片名","year":"2024","reason":"一句话推荐理由"}]
4. 如果用户是在追问或闲聊，可以先简短回答，但末尾仍附上 JSON 数组（可以为空数组 []）。`