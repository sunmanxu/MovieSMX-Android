import { Capacitor, registerPlugin } from '@capacitor/core'

interface HapticApi {
  tick(o: { ms?: number; amplitude?: number }): Promise<{ ok: boolean; error?: string }>
}

const Haptic = registerPlugin<HapticApi>('Haptic')

let lastAt = 0

/** 极短轻震一次；原生可用时走系统 Vibrator，保证 WebView 下也能震 */
export function lightHaptic(ms = 10): void {
  const now = Date.now()
  if (now - lastAt < 60) return
  lastAt = now
  if (Capacitor.isNativePlatform()) {
    void Haptic.tick({ ms }).catch(() => {
      try {
        navigator.vibrate?.(ms)
      } catch {
        /* ignore */
      }
    })
    return
  }
  try {
    navigator.vibrate?.(ms)
  } catch {
    /* ignore */
  }
}