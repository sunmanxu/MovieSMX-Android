import { Capacitor, registerPlugin } from '@capacitor/core'

/** 原生壳层（ShellPlugin.java）：目前只提供播放页的沉浸全屏开关 */
interface ShellPluginApi {
  setImmersive(options: { on: boolean }): Promise<void>
}

const Shell = registerPlugin<ShellPluginApi>('Shell')

/** 收起 / 恢复系统栏（状态栏 + 任务栏 / 手势条）。非原生环境直接跳过 */
export async function setImmersive(on: boolean): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  try {
    await Shell.setImmersive({ on })
  } catch (err) {
    console.warn('[shell] setImmersive failed', err)
  }
}
