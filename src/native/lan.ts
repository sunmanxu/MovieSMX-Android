import { Capacitor, registerPlugin } from '@capacitor/core'

interface LanShareApi {
  start(o: { port?: number; items: { name: string; path: string }[] }): Promise<{
    ok: boolean
    ip?: string
    port?: number
    code?: string
    url?: string
    count?: number
    error?: string
  }>
  stop(): Promise<{ ok: boolean }>
  status(): Promise<{
    ok: boolean
    ip?: string
    port?: number
    code?: string
    url?: string
    count?: number
  }>
}

const LanShare = registerPlugin<LanShareApi>('LanShare')

export async function lanStart(items: { name: string; path: string }[]): Promise<{
  ok: boolean
  ip?: string
  port?: number
  code?: string
  url?: string
  count?: number
  error?: string
}> {
  if (!Capacitor.isNativePlatform()) return { ok: false, error: '网页版不支持局域网互传' }
  try {
    return await LanShare.start({ port: 8765, items })
  } catch (e) {
    return { ok: false, error: (e as Error)?.message || '启动失败' }
  }
}

export async function lanStop(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  try {
    await LanShare.stop()
  } catch {
    /* ignore */
  }
}

export async function lanStatus(): Promise<{
  ok: boolean
  ip?: string
  port?: number
  code?: string
  url?: string
  count?: number
}> {
  if (!Capacitor.isNativePlatform()) return { ok: false }
  try {
    return await LanShare.status()
  } catch {
    return { ok: false }
  }
}