import { Capacitor, registerPlugin } from '@capacitor/core'

/** 原生壳层（ShellPlugin.java）：播放页沉浸全屏开关 + 系统剪贴板 + 豆瓣登录窗口 */
export interface DeviceInfo {
  osVersion: string
  sdk: string
  model: string
  manufacturer: string
  arch: string
}

interface ShellPluginApi {
  setImmersive(options: { on: boolean }): Promise<void>
  copyText(options: { text: string }): Promise<{ ok: boolean; error?: string }>
  doubanLogin(): Promise<{ ok: boolean; cookie?: string; error?: string }>
  deviceInfo(): Promise<DeviceInfo>
}

const Shell = registerPlugin<ShellPluginApi>('Shell')

/** 读取反馈要附带的基础系统信息；非原生环境从 UA 里解析 */
export async function getDeviceInfo(): Promise<DeviceInfo> {
  if (Capacitor.isNativePlatform()) {
    try {
      const r = await Shell.deviceInfo()
      if (r) {
        return {
          osVersion: r.osVersion ?? '',
          sdk: r.sdk ?? '',
          model: r.model ?? '',
          manufacturer: r.manufacturer ?? '',
          arch: r.arch ?? ''
        }
      }
    } catch (err) {
      console.warn('[shell] deviceInfo failed', err)
    }
  }
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent
  const ver = ua.match(/Android\s+([\d.]+)/i)?.[1] ?? ''
  const model = ua.match(/Android[^;)]*;\s*([^;)]+?)(?:\s+Build\/|\))/i)?.[1]?.trim() ?? ''
  return {
    osVersion: ver,
    sdk: '',
    model: model && model !== 'K' ? model : '',
    manufacturer: '',
    arch: /Android/i.test(ua) ? 'arm64-v8a' : ''
  }
}

/**
 * 一键登录豆瓣：开 App 内的登录窗口，登录成功回传整条 Cookie。
 * 只有同一个进程的 WebView 才读得到浏览器的 Cookie，所以必须走原生这层。
 */
export async function doubanWebLogin(): Promise<{ ok: boolean; cookie?: string; error?: string }> {
  if (!Capacitor.isNativePlatform()) {
    return { ok: false, error: '这里只有 App 内能打开豆瓣登录窗口，网页版请手动粘贴 Cookie' }
  }
  try {
    const r = await Shell.doubanLogin()
    return r ?? { ok: false, error: '没有拿到登录结果' }
  } catch (err) {
    return { ok: false, error: (err as Error)?.message ?? '登录窗口没能打开' }
  }
}

/** 收起 / 恢复系统栏（状态栏 + 任务栏 / 手势条）。非原生环境直接跳过 */
export async function setImmersive(on: boolean): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  try {
    await Shell.setImmersive({ on })
  } catch (err) {
    console.warn('[shell] setImmersive failed', err)
  }
}

/** 复制文字到系统剪贴板：先走原生，失败再退回 WebView 的两种写法 */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (Capacitor.isNativePlatform()) {
    try {
      const r = await Shell.copyText({ text })
      if (r?.ok) return true
    } catch (err) {
      console.warn('[shell] copyText failed', err)
    }
  }
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    try {
      const el = document.createElement('textarea')
      el.value = text
      el.style.position = 'fixed'
      el.style.opacity = '0'
      document.body.appendChild(el)
      el.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(el)
      return ok
    } catch {
      return false
    }
  }
}
