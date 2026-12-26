import { Capacitor, CapacitorHttp, registerPlugin } from '@capacitor/core'

/**
 * 安卓端网络层：所有抓取都走 CapacitorHttp（原生 OkHttp），
 * 不受 WebView 的 CORS 限制，也能自定义 UA / Referer —— 这是采集站能在平板跑通的前提。
 * 浏览器里（vite dev 调试）自动退回 fetch。
 */

export const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const native = Capacitor.isNativePlatform()

interface NativeHttpApi {
  request(o: {
    url: string
    method: string
    headers?: Record<string, string>
    body?: string
    timeout?: number
  }): Promise<{ status: number; data?: string; headers?: Record<string, string> }>
}

/** 原生 OkHttp 通道：支持 PROPFIND 等 CapacitorHttp 白名单外的自定义方法 */
const NativeHttp = registerPlugin<NativeHttpApi>('NativeHttp')

export interface HttpOpts {
  /** 部分采集站的接口要带来源页 */
  referer?: string
  timeout?: number
  retries?: number
  headers?: Record<string, string>
}

function baseHeaders(o: HttpOpts): Record<string, string> {
  const h: Record<string, string> = {
    'User-Agent': UA,
    Accept: 'application/json,text/html,*/*'
  }
  if (o.referer) h.Referer = o.referer
  return { ...h, ...(o.headers ?? {}) }
}

function toArrayBuffer(data: unknown): ArrayBuffer {
  if (data instanceof ArrayBuffer) return data
  if (ArrayBuffer.isView(data)) {
    const v = data as ArrayBufferView
    return v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) as ArrayBuffer
  }
  if (typeof data === 'string') {
    // 原生层偶尔会把二进制回成 base64
    const bin = atob(data)
    const buf = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i)
    return buf.buffer
  }
  throw new Error('响应不是二进制')
}

async function request(
  url: string,
  responseType: 'text' | 'arraybuffer',
  o: HttpOpts
): Promise<{ status: number; data: unknown }> {
  const timeout = o.timeout ?? 12000
  if (native) {
    const res = await CapacitorHttp.request({
      url,
      method: 'GET',
      headers: baseHeaders(o),
      responseType,
      connectTimeout: timeout,
      readTimeout: timeout
    })
    return { status: res.status, data: res.data }
  }
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeout)
  try {
    const res = await fetch(url, {
      signal: ctl.signal,
      redirect: 'follow',
      headers: baseHeaders(o)
    })
    const data = responseType === 'arraybuffer' ? await res.arrayBuffer() : await res.text()
    return { status: res.status, data }
  } finally {
    clearTimeout(timer)
  }
}

/** 取原始字节（脚本 / 猫源包校验 MD5 必须基于原始字节，避免文本解码改动内容） */
export async function httpBytes(url: string, o: HttpOpts = {}): Promise<Uint8Array> {
  try {
    const res = await request(url, 'arraybuffer', o)
    if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`)
    return new Uint8Array(toArrayBuffer(res.data))
  } catch (err) {
    const msg = String((err as Error)?.message ?? '')
    const left = o.retries ?? 1
    if (left > 0 && /network|timeout|timed out|failed|ECONN|aborted|reset/i.test(msg)) {
      await new Promise((r) => setTimeout(r, 350))
      return httpBytes(url, { ...o, retries: left - 1 })
    }
    throw err
  }
}

/** 取文本。网络层失败重试一次，HTTP 4xx/5xx 不重试 */
export async function httpText(url: string, o: HttpOpts = {}): Promise<string> {
  try {
    const res = await request(url, 'text', o)
    if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`)
    // CapacitorHttp 遇到 application/json 响应会直接回成对象，这里统一转回 JSON 文本
    if (typeof res.data === 'string') return res.data
    if (res.data == null) return ''
    try {
      return JSON.stringify(res.data)
    } catch {
      return String(res.data)
    }
  } catch (err) {
    const msg = String((err as Error)?.message ?? '')
    const left = o.retries ?? 1
    if (left > 0 && /network|timeout|timed out|failed|ECONN|aborted|reset/i.test(msg)) {
      await new Promise((r) => setTimeout(r, 350))
      return httpText(url, { ...o, retries: left - 1 })
    }
    throw err
  }
}

export async function httpJson<T>(url: string, o: HttpOpts = {}): Promise<T> {
  const text = await httpText(url, {
    ...o,
    headers: { Accept: 'application/json,*/*', ...(o.headers ?? {}) }
  })
  return JSON.parse(text) as T
}

/** POST JSON（AI 对话等）：原生走 CapacitorHttp，浏览器退回 fetch */
export async function httpPostJson<T>(
  url: string,
  body: unknown,
  o: HttpOpts = {}
): Promise<T> {
  const timeout = o.timeout ?? 30000
  if (native) {
    const res = await CapacitorHttp.request({
      url,
      method: 'POST',
      headers: { ...baseHeaders(o), 'Content-Type': 'application/json', ...(o.headers ?? {}) },
      data: typeof body === 'string' ? body : JSON.stringify(body),
      responseType: 'text',
      connectTimeout: timeout,
      readTimeout: timeout
    })
    if (res.status < 200 || res.status >= 300) {
      const d = res.data
      const msg = typeof d === 'object' && d ? JSON.stringify(d) : String(d ?? '')
      throw new Error(`HTTP ${res.status}${msg ? `：${msg.slice(0, 180)}` : ''}`)
    }
    if (typeof res.data === 'string') {
      try {
        return JSON.parse(res.data) as T
      } catch {
        return res.data as unknown as T
      }
    }
    return res.data as T
  }
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeout)
  try {
    const res = await fetch(url, {
      method: 'POST',
      signal: ctl.signal,
      headers: { ...baseHeaders(o), 'Content-Type': 'application/json', ...(o.headers ?? {}) },
      body: JSON.stringify(body)
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return (await res.json()) as T
  } finally {
    clearTimeout(timer)
  }
}

/** 任意方法取文本（WebDAV PROPFIND 等） */
export async function httpRequestText(
  url: string,
  method: string,
  o: HttpOpts & { body?: string } = {}
): Promise<{ status: number; text: string; headers: Record<string, string> }> {
  const timeout = o.timeout ?? 15000
  if (native) {
    const headers = baseHeaders(o)
    try {
      const payload: {
        url: string
        method: string
        headers: Record<string, string>
        body?: string
        timeout: number
      } = { url, method, headers, timeout }
      if (o.body !== undefined) payload.body = o.body
      const res = await NativeHttp.request(payload)
      return {
        status: Number(res.status ?? 0),
        text: res.data == null ? '' : String(res.data),
        headers: (res.headers ?? {}) as Record<string, string>
      }
    } catch (err) {
      const msg = String((err as Error)?.message ?? err ?? '')
      const missingPlugin = /not implemented|not available|plugin/i.test(msg)
      const standard = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/i.test(method)
      // 旧原生壳没有 NativeHttp 插件时才退回 CapacitorHttp；PROPFIND 等方法直接抛错
      if (!standard) {
        if (missingPlugin) throw new Error('当前客户端缺少 WebDAV 原生网络组件，请更新到最新版本')
        throw err
      }
      if (!missingPlugin) throw err
    }
    const res = await CapacitorHttp.request({
      url,
      method,
      headers,
      data: o.body,
      responseType: 'text',
      connectTimeout: timeout,
      readTimeout: timeout
    })
    const text = typeof res.data === 'string' ? res.data : res.data == null ? '' : JSON.stringify(res.data)
    return { status: res.status, text, headers: (res.headers ?? {}) as Record<string, string> }
  }
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeout)
  try {
    const res = await fetch(url, {
      method,
      signal: ctl.signal,
      headers: baseHeaders(o),
      body: o.body
    })
    const headers: Record<string, string> = {}
    res.headers.forEach((v, k) => (headers[k] = v))
    return { status: res.status, text: await res.text(), headers }
  } finally {
    clearTimeout(timer)
  }
}

/** 取二进制：封面、m3u8 切片都走这里 */
export async function httpBuffer(url: string, o: HttpOpts = {}): Promise<ArrayBuffer> {
  const res = await request(url, 'arraybuffer', { timeout: 30000, ...o })
  if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`)
  return toArrayBuffer(res.data)
}

/** 取成 Blob（给 objectURL 用） */
export async function httpBlob(url: string, o: HttpOpts = {}): Promise<Blob> {
  const buf = await httpBuffer(url, o)
  return new Blob([buf])
}
