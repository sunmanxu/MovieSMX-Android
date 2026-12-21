import { Capacitor, registerPlugin } from '@capacitor/core'

/** 原生壳层（ShellPlugin.java）：播放页沉浸全屏开关 + 系统剪贴板 + 豆瓣登录窗口 */
export interface DeviceInfo {
  osVersion: string
  sdk: string
  model: string
  manufacturer: string
  arch: string
}

export type LaunchIntentInfo =
  | { type: 'none' }
  | { type: 'deeplink'; uri: string }
  | { type: 'url'; url: string }
  | { type: 'text'; text: string; subject?: string }
  | { type: 'video'; path: string; name?: string }

interface ShellPluginApi {
  setImmersive(options: { on: boolean }): Promise<void>
  copyText(options: { text: string }): Promise<{ ok: boolean; error?: string }>
  doubanLogin(): Promise<{ ok: boolean; cookie?: string; error?: string }>
  doubanRefreshCookie(): Promise<{ ok: boolean; cookie?: string; error?: string }>
  doubanSyncCookie(options: { cookie: string }): Promise<void>
  deviceInfo(): Promise<DeviceInfo>
  consumeLaunch(): Promise<LaunchIntentInfo>
  networkStatus(): Promise<{ online: boolean; wifi: boolean }>
  notifyDownload(options: { id: string; title: string; text: string; progress?: number; done?: boolean }): Promise<void>
  clearDownloadNotify(options: { id: string }): Promise<void>
  setWidgetData(options: { has: boolean; title: string; sub: string; progress: number }): Promise<void>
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

/**
 * 静默刷新豆瓣 Cookie：用 App 内 WebView 现有登录态打开电影页，让豆瓣 JS 补上 ck。
 * 不弹账号密码页，登录还有效时几百毫秒～几秒内自动关闭。
 */
export async function doubanCookieRefresh(): Promise<{ ok: boolean; cookie?: string; error?: string }> {
  if (!Capacitor.isNativePlatform()) {
    return { ok: false, error: '这里只有 App 内能刷新豆瓣登录状态' }
  }
  try {
    const r = await Shell.doubanRefreshCookie()
    return r ?? { ok: false, error: '没有拿到豆瓣登录信息' }
  } catch (err) {
    return { ok: false, error: (err as Error)?.message ?? '同步豆瓣登录失败' }
  }
}

/**
 * 把设置里的豆瓣 Cookie 同步进 WebView CookieStore。
 * 安卓上 CapacitorHttp 的 CookieHandler 会用 WebView 的 Cookie 覆盖手动 Cookie 头，
 * 不同步的话保存的有效 Cookie 在 WebView 登录态过期后就不生效。
 */
export async function doubanCookieSync(cookie: string): Promise<void> {
  if (!Capacitor.isNativePlatform() || !cookie) return
  try {
    await Shell.doubanSyncCookie({ cookie })
  } catch (err) {
    console.warn('[douban] syncCookie failed:', (err as Error)?.message ?? err)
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

/** 取走 App 冷启动/热启动时带进来的外部 intent（分享文字、视频、moviesmx:// 深链） */
export async function consumeLaunchIntent(): Promise<LaunchIntentInfo> {
  if (!Capacitor.isNativePlatform()) return { type: 'none' }
  try {
    const r = await Shell.consumeLaunch()
    return (r as LaunchIntentInfo) || { type: 'none' }
  } catch {
    return { type: 'none' }
  }
}

/** 当前网络是否 Wi-Fi/有线（仅 Wi-Fi 下载用） */
export async function networkStatus(): Promise<{ online: boolean; wifi: boolean }> {
  if (!Capacitor.isNativePlatform()) {
    const online = typeof navigator === 'undefined' ? true : navigator.onLine !== false
    return { online, wifi: online }
  }
  try {
    return await Shell.networkStatus()
  } catch {
    return { online: true, wifi: true }
  }
}

export async function notifyDownload(o: {
  id: string
  title: string
  text: string
  progress?: number
  done?: boolean
}): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  try {
    await Shell.notifyDownload(o)
  } catch {
    /* ignore */
  }
}

export async function clearDownloadNotify(id: string): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  try {
    await Shell.clearDownloadNotify({ id })
  } catch {
    /* ignore */
  }
}

export async function setWidgetData(o: {
  has: boolean
  title: string
  sub: string
  progress: number
}): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  try {
    await Shell.setWidgetData(o)
  } catch {
    /* ignore */
  }
}
