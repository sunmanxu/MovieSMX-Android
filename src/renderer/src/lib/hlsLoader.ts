import Hls from 'hls.js'
import { Capacitor } from '@capacitor/core'
import { httpBuffer } from '@native/http'

/**
 * hls.js 的默认加载器走 XHR，受 WebView 的 CORS 和防盗链限制。
 * 平板端把它换成 CapacitorHttp（原生 OkHttp）：
 * m3u8、key、ts/mp4 切片全部由原生层取回来，再喂给 hls.js 解析。
 *
 * 注意：hls.js 的 xhrSetup 只对自带 XHR 加载器生效，所以 Referer 必须由这里显式补上。
 */

const isNative = Capacitor.isNativePlatform()

type LoaderContextLike = {
  url: string
  headers?: Record<string, string>
  /** hls.js 用它区分 playlist（文本）和切片（二进制） */
  responseType?: string
}

type LoaderCallbacksLike = {
  onSuccess: (
    response: { url: string; data: ArrayBuffer | string },
    stats: unknown,
    context: unknown
  ) => void
  onError: (error: unknown, context: unknown, networkDetails: unknown, stats: unknown) => void
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const BaseLoader = (Hls.DefaultConfig?.loader ?? class {}) as unknown as new (...args: any[]) => any

function createLoader(referer?: string, extraHeaders?: Record<string, string>): unknown {
  return class NativeHttpLoader extends BaseLoader {
    load(context: LoaderContextLike, config: unknown, callbacks: LoaderCallbacksLike): void {
      const headers: Record<string, string> = {}
      if (context.headers && typeof context.headers === 'object') {
        for (const [k, v] of Object.entries(context.headers)) headers[k] = String(v)
      }
      if (referer) headers.Referer = referer
      if (extraHeaders) {
        for (const [k, v] of Object.entries(extraHeaders)) headers[k] = v
      }
      const timeout = (config as { timeout?: number })?.timeout ?? 30000

      httpBuffer(context.url, { headers, timeout })
        .then((buf) => {
          const now = performance.now()
          // m3u8 / key 这类请求 hls.js 要字符串，切片才要 ArrayBuffer
          const wantsBinary = context.responseType === 'arraybuffer'
          const data = wantsBinary ? buf : new TextDecoder('utf-8').decode(buf)
          callbacks.onSuccess(
            { url: context.url, data },
            {
              aborted: false,
              loaded: buf.byteLength,
              retry: 0,
              total: buf.byteLength,
              chunkCount: 1,
              bwEstimate: buf.byteLength * 8,
              loading: { start: now, first: now, end: now },
              parsing: { start: now, end: now },
              buffering: { start: now, first: now, end: now }
            },
            context
          )
        })
        .catch((err) => {
          console.error('[hlsLoader] 请求失败', context.url, err)
          callbacks.onError(
            { code: 0, text: String((err as Error)?.message ?? err) },
            context,
            null,
            null
          )
        })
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
