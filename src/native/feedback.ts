import { Capacitor, CapacitorHttp } from '@capacitor/core'

export type FeedbackKind = 'bug' | 'feature' | 'other'

export interface FeedbackPayload {
  kind: FeedbackKind
  content: string
  contact?: string
  app: string
  version: string
  platform: string
  arch: string
}

export interface FeedbackResult {
  ok: boolean
  id?: string
  time?: string
  error?: string
}

const ENDPOINT = 'https://sunmanxu.cn/api/feedback'
const TIMEOUT = 15000

function parseBody(data: unknown): Record<string, unknown> | null {
  if (data && typeof data === 'object') return data as Record<string, unknown>
  if (typeof data === 'string' && data.trim()) {
    try {
      const parsed = JSON.parse(data) as unknown
      if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>
    } catch {
      /* 非 JSON 响应，下面按状态码兜底 */
    }
  }
  return null
}

function failByStatus(status: number, body: Record<string, unknown> | null): FeedbackResult {
  const serverError = typeof body?.error === 'string' ? body.error.trim() : ''
  if (status === 429) {
    return { ok: false, error: '提交太频繁，同一网络 10 分钟内最多提交 5 条，请稍后再试' }
  }
  if (status === 400) {
    return { ok: false, error: serverError || '提交内容不符合要求，请检查后再试' }
  }
  if (status >= 500) {
    return { ok: false, error: serverError || '服务器暂时不可用，请稍后再试' }
  }
  return { ok: false, error: serverError || `提交失败（HTTP ${status}）` }
}

/** 提交意见反馈：安卓走原生 HTTP，不受 WebView CORS 限制；浏览器退回 fetch */
export async function submitFeedback(payload: FeedbackPayload): Promise<FeedbackResult> {
  try {
    let status = 0
    let data: unknown = null
    if (Capacitor.isNativePlatform()) {
      const res = await CapacitorHttp.request({
        url: ENDPOINT,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        data: JSON.stringify(payload),
        responseType: 'text',
        connectTimeout: TIMEOUT,
        readTimeout: TIMEOUT
      })
      status = res.status
      data = res.data
    } else {
      const ctl = new AbortController()
      const timer = window.setTimeout(() => ctl.abort(), TIMEOUT)
      try {
        const res = await fetch(ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(payload),
          signal: ctl.signal
        })
        status = res.status
        data = await res.text()
      } finally {
        window.clearTimeout(timer)
      }
    }

    const body = parseBody(data)
    if (status >= 200 && status < 300 && body?.ok === true) {
      return {
        ok: true,
        id: body.id == null ? '' : String(body.id),
        time: body.time == null ? '' : String(body.time)
      }
    }
    return failByStatus(status, body)
  } catch (err) {
    const msg = String((err as Error)?.message ?? '')
    const timedOut = /timeout|timed out|aborted|abort/i.test(msg)
    return { ok: false, error: timedOut ? '请求超时，请检查网络后重试' : '网络连接失败，请检查网络后重试' }
  }
}