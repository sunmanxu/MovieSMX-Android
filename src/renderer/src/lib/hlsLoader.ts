import Hls from 'hls.js'
import { Capacitor } from '@capacitor/core'
import { httpBuffer } from '@native/http'

/**
 * hls.js 加载器：
 * - 优先让 WebView 原生 XHR 直连（支持 CORS 的 CDN）：分片边下边交给 hls.js，
 *   有真实加载进度、真实耗时，seek/切集时 abort() 能立刻掐断旧请求，不再占着带宽；
 * - 遇到不给 CORS 头或校验 Referer 的站点，按域名记住并回退到 CapacitorHttp
 *   （原生 OkHttp，绕开 WebView 限制）。回退时按真实耗时计算带宽，不再把
 *   分片大小直接当成 bps 上报，避免 ABR 误判网速一直顶最高码率。
 */

const isNative = Capacitor.isNativePlatform()
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const BaseLoader = (Hls.DefaultConfig?.loader ?? class {}) as unknown as new (...args: any[]) => any

type LoaderContextLike = {
  url: string
  headers?: Record<string, string>
  /** hls.js 用它区分 playlist（文本）和切片（二进制） */
  responseType?: string
  rangeStart?: number
  rangeEnd?: number
}

type LoadStatsLike = {
  aborted: boolean
  loaded: number
  retry: number
  total: number
  chunkCount: number
  bwEstimate: number
  loading: { start: number; first: number; end: number }
  parsing: { start: number; end: number }
  buffering: { start: number; first: number; end: number }
}

type LoaderCallbacksLike = {
  onSuccess: (
    response: { url: string; data: ArrayBuffer | string },
    stats: LoadStatsLike,
    context: LoaderContextLike
  ) => void
  onError: (
    error: { code: number; text: string },
    context: LoaderContextLike,
    networkDetails: unknown,
    stats: LoadStatsLike
  ) => void
  onTimeout?: (stats: LoadStatsLike, context: LoaderContextLike, networkDetails: unknown) => void
  onAbort?: (stats: LoadStatsLike, context: LoaderContextLike, networkDetails: unknown) => void
}

/** 这些域名 XHR 已验证可用，后续分片直接走原生 XHR 流式下载 */
const xhrHosts = new Set<string>()
/** 这些域名 XHR 走不通（无 CORS / 要 Referer），直接走原生桥 */
const bridgeHosts = new Set<string>()

function originOf(url: string): string {
  try {
    return new URL(url).origin
  } catch {
    return ''
  }
}

function makeStats(loaded: number, started: number, ended: number, bytesPerSecond: number, aborted = false): LoadStatsLike {
  return {
    aborted,
    loaded,
    retry: 0,
    total: loaded,
    chunkCount: loaded > 0 ? 1 : 0,
    bwEstimate: bytesPerSecond * 8,
    loading: { start: started, first: ended, end: ended },
    parsing: { start: ended, end: ended },
    buffering: { start: started, first: started, end: ended }
  }
}

function createLoader(referer?: string, extraHeaders?: Record<string, string>): unknown {
  return class HybridHlsLoader extends BaseLoader {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private inner: any = null
    private aborted = false
    private triedBridge = false
    private contextRef: LoaderContextLike | null = null
    private callbacksRef: LoaderCallbacksLike | null = null

    load(context: LoaderContextLike, config: unknown, callbacks: LoaderCallbacksLike): void {
      this.contextRef = context
      this.callbacksRef = callbacks
      this.aborted = false
      this.triedBridge = false

      const host = originOf(context.url)
      if (!host || !BaseLoader || bridgeHosts.has(host)) {
        this.loadViaBridge(context, config, callbacks)
        return
      }

      try {
        const inner = new BaseLoader(config)
        this.inner = inner
        const wrapped: LoaderCallbacksLike = {
          onSuccess: (response, stats, ctx) => {
            if (this.aborted) return
            xhrHosts.add(host)
            this.inner = null
            callbacks.onSuccess(response, stats, ctx)
          },
          onError: (error, ctx, networkDetails, stats) => {
            if (this.aborted) return
            this.inner = null
            const code = Number(error?.code ?? 0)
            const canFallback =
              !this.triedBridge && (!xhrHosts.has(host) || code === 0 || code === 401 || code === 403)
            if (canFallback) {
              bridgeHosts.add(host)
              this.loadViaBridge(context, config, callbacks)
              return
            }
            callbacks.onError(error, ctx, networkDetails, stats)
          },
          onTimeout: (stats, ctx, networkDetails) => {
            if (this.aborted) return
            this.inner = null
            if (!this.triedBridge) {
              bridgeHosts.add(host)
              this.loadViaBridge(context, config, callbacks)
              return
            }
            if (callbacks.onTimeout) callbacks.onTimeout(stats, ctx, networkDetails)
            else callbacks.onError({ code: 0, text: '请求超时' }, ctx, networkDetails, stats)
          },
          onAbort: (stats, ctx, networkDetails) => {
            if (this.aborted) return
            callbacks.onAbort?.(stats, ctx, networkDetails)
          }
        }
        inner.load(context, config, wrapped)
      } catch {
        this.inner = null
        bridgeHosts.add(host)
        this.loadViaBridge(context, config, callbacks)
      }
    }

    private loadViaBridge(
      context: LoaderContextLike,
      config: unknown,
      callbacks: LoaderCallbacksLike
    ): void {
      this.triedBridge = true
      const headers: Record<string, string> = {}
      if (context.headers && typeof context.headers === 'object') {
        for (const [k, v] of Object.entries(context.headers)) headers[k] = String(v)
      }
      if (referer) headers.Referer = referer
      if (extraHeaders) {
        for (const [k, v] of Object.entries(extraHeaders)) headers[k] = v
      }
      // fMP4 / 分段 HLS 会用 EXT-X-BYTERANGE 只取需要的字节；
      // 原生桥必须补上 Range，否则会整段下载 main.mp4（几十 MB），起播直接超时。
      const hasRange = Object.keys(headers).some((k) => k.toLowerCase() === 'range')
      if (
        !hasRange &&
        typeof context.rangeStart === 'number' &&
        typeof context.rangeEnd === 'number' &&
        context.rangeEnd > context.rangeStart
      ) {
        headers.Range = `bytes=${context.rangeStart}-${context.rangeEnd - 1}`
      }
      const timeout = (config as { timeout?: number })?.timeout ?? 30000
      const started = performance.now()

      httpBuffer(context.url, { headers, timeout })
        .then((buf) => {
          if (this.aborted) return
          const ended = performance.now()
          const elapsed = Math.max(1, ended - started)
          const stats = makeStats(buf.byteLength, started, ended, buf.byteLength / (elapsed / 1000))
          // m3u8 / key 这类请求 hls.js 要字符串，切片才要 ArrayBuffer
          const wantsBinary = context.responseType === 'arraybuffer'
          const data = wantsBinary ? buf : new TextDecoder('utf-8').decode(buf)
          callbacks.onSuccess({ url: context.url, data }, stats, context)
        })
        .catch((err) => {
          if (this.aborted) return
          const ended = performance.now()
          // 桥接失败交给 hls.js 按 loadPolicy 重试；带宽按 0 上报，避免误判网络很快
          const stats = makeStats(0, started, ended, 0)
          console.error('[hlsLoader] 请求失败', context.url, err)
          callbacks.onError(
            { code: 0, text: String((err as Error)?.message ?? err) },
            context,
            null,
            stats
          )
        })
    }

    abort(): void {
      if (this.aborted) return
      this.aborted = true
      const inner = this.inner
      this.inner = null
      if (inner) {
        try {
          inner.abort()
        } catch {
          /* ignore */
        }
      }
      try {
        this.callbacksRef?.onAbort?.(
          makeStats(0, performance.now(), performance.now(), 0, true),
          this.contextRef ?? { url: '' },
          null
        )
      } catch {
        /* ignore */
      }
    }

    destroy(): void {
      this.aborted = true
      const inner = this.inner
      this.inner = null
      if (inner) {
        try {
          inner.destroy()
        } catch {
          /* ignore */
        }
      }
      this.callbacksRef = null
      this.contextRef = null
    }
  }
}

/** 只有在安卓 App 里才替换；桌面/浏览器返回 undefined，用 hls.js 默认加载器 */
export function makeNativeLoader(
  referer?: string,
  extraHeaders?: Record<string, string>
): typeof Hls.DefaultConfig.loader | undefined {
  if (!isNative) return undefined
  return createLoader(referer, extraHeaders) as unknown as typeof Hls.DefaultConfig.loader
}