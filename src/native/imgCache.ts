import { Capacitor } from '@capacitor/core'
import { httpBlob } from './http'

/**
 * 封面走原生网络层取回，再交给页面用 blob 渲染。
 *
 * 为什么要有这一层：安卓 / 鸿蒙的 WebView 对第三方图床的限制不一样——
 * 华为 ArkWeb 会拦明文 http 图、对某些 CDN 的 UA / Referer 校验更严，
 * 表现就是「有片名、没海报，只剩首字占位」。列表数据本身走的是 CapacitorHttp
 * （原生 OkHttp），所以数据能出来、图出不来。这里把图也搬到同一条通道上，
 * 由 OkHttp 去处理 UA、Referer、http/https、证书，WebView 只管画本地 blob。
 *
 * 只在「直连失败过一次」之后才全局切换，正常设备行为不变。
 */

const KEY = 'smx.img.native'
const MAX = 180

const mem = new Map<string, string>()
const pending = new Map<string, Promise<string>>()
const failed = new Set<string>()

/** 是否已经切到「原生取图」模式（失败一次后自动打开，后面重启也记得） */
export function nativeImgMode(): boolean {
  try {
    return localStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}

export function setNativeImgMode(on: boolean): void {
  try {
    localStorage.setItem(KEY, on ? '1' : '0')
  } catch {
    /* 隐私模式下写不进去就算了 */
  }
}

/** 同一个地址只下一次；成功返回 blob URL，失败返回空串 */
export async function nativeImage(url: string): Promise<string> {
  if (!Capacitor.isNativePlatform()) return ''
  if (!/^https?:\/\//i.test(url)) return ''
  if (failed.has(url)) return ''

  const hit = mem.get(url)
  if (hit) return hit

  const running = pending.get(url)
  if (running) return running

  const job = (async (): Promise<string> => {
    try {
      const blob = await httpBlob(url, { timeout: 12000, retries: 1 })
      if (!blob || !blob.size) throw new Error('空图')
      const obj = URL.createObjectURL(blob)
      mem.set(url, obj)
      if (mem.size > MAX) {
        const oldest = mem.keys().next().value
        if (oldest) {
          const old = mem.get(oldest)
          if (old) URL.revokeObjectURL(old)
          mem.delete(oldest)
        }
      }
      return obj
    } catch {
      failed.add(url)
      return ''
    } finally {
      pending.delete(url)
    }
  })()

  pending.set(url, job)
  return job
}

/** 清空内存封面 blob 缓存（维护诊断里的「清理封面缓存」） */
export function clearImageMem(): number {
  let n = 0
  for (const [, url] of mem) {
    try {
      URL.revokeObjectURL(url)
    } catch {
      /* ignore */
    }
    n++
  }
  mem.clear()
  failed.clear()
  pending.clear()
  return n
}

/** 手动重试某张图（给「全链认输」后的自愈用） */
export function forgetNativeFail(url: string): void {
  failed.delete(url)
}
