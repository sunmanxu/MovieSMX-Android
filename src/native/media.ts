import { Capacitor, registerPlugin } from '@capacitor/core'

interface MediaPluginApi {
  setMediaState(o: {
    title: string
    subtitle: string
    playing: boolean
    hasNext: boolean
    hasPrev: boolean
    autoPip: boolean
  }): Promise<void>
  clearMediaState(): Promise<void>
  enterPip(o: { width: number; height: number }): Promise<{ ok: boolean; error?: string; already?: boolean }>
  setBackgroundPlay(o: { enabled: boolean }): Promise<void>
  background(): Promise<{ ok: boolean }>
  getScreenBrightness(): Promise<{ value: number; canWrite?: boolean }>
  setScreenBrightness(o: { value: number }): Promise<{
    ok: boolean
    synced?: boolean
    canWrite?: boolean
    value?: number
  }>
  openWriteSettings(): Promise<{ ok: boolean }>
  resetScreenBrightness(): Promise<{ ok: boolean }>
}

const Media = registerPlugin<MediaPluginApi>('Media')

export async function setMediaState(o: {
  title: string
  subtitle: string
  playing: boolean
  hasNext: boolean
  hasPrev: boolean
  autoPip?: boolean
}): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  try {
    await Media.setMediaState({ ...o, autoPip: o.autoPip !== false })
  } catch {
    /* 通知权限没给时静默失败 */
  }
}

export async function clearMediaState(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  try {
    await Media.clearMediaState()
  } catch {
    /* ignore */
  }
}

export async function enterPip(width = 16, height = 9): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false
  try {
    const r = await Media.enterPip({ width, height })
    return Boolean(r?.ok)
  } catch {
    return false
  }
}

export async function setBackgroundPlay(enabled: boolean): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  try {
    await Media.setBackgroundPlay({ enabled })
  } catch {
    /* ignore */
  }
}

export async function background(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false
  try {
    const r = await Media.background()
    return Boolean(r?.ok)
  } catch {
    return false
  }
}

export async function getScreenBrightness(): Promise<number | null> {
  if (!Capacitor.isNativePlatform()) return null
  try {
    const r = await Media.getScreenBrightness()
    return typeof r?.value === 'number' ? r.value : null
  } catch {
    return null
  }
}

export async function setScreenBrightness(
  value: number
): Promise<{ ok: boolean; synced: boolean; canWrite: boolean; value?: number }> {
  if (!Capacitor.isNativePlatform()) return { ok: false, synced: false, canWrite: false }
  try {
    const r = await Media.setScreenBrightness({ value })
    return {
      ok: Boolean(r?.ok),
      synced: Boolean(r?.synced),
      canWrite: r?.canWrite !== false,
      value: typeof r?.value === 'number' ? r.value : undefined
    }
  } catch {
    return { ok: false, synced: false, canWrite: false }
  }
}

export async function openWriteSettings(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false
  try {
    const r = await Media.openWriteSettings()
    return Boolean(r?.ok)
  } catch {
    return false
  }
}

export async function resetScreenBrightness(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  try {
    await Media.resetScreenBrightness()
  } catch {
    /* ignore */
  }
}