import { useSyncExternalStore } from 'react'

/**
 * 统一的界面布局模式。
 *
 * 自动模式不按设备型号、物理像素或 DPI 判断 —— 高分辨率手机按物理像素看也像平板，
 * 按 CSS 视口短边（WebView 里的 CSS px）判断才准：
 *   - 手机竖屏/横屏短边通常在 360~430 之间 → phone
 *   - 平板（竖屏或横屏）短边通常在 600 以上 → tablet
 * 用户可在设置里手动覆盖为手机/平板模式，方便分屏、折叠屏或个别设备微调。
 */
export type LayoutPreference = 'auto' | 'phone' | 'tablet'
export type LayoutMode = 'phone' | 'tablet'

export const LAYOUT_STORAGE_KEY = 'smx.layout.preference'
export const TABLET_SHORT_SIDE = 600

export interface LayoutSnapshot {
  preference: LayoutPreference
  /** 自动判断得到的结果，不受手动覆盖影响 */
  detected: LayoutMode
  /** 最终生效的布局 */
  effective: LayoutMode
  width: number
  height: number
  shortSide: number
}

function readPreference(): LayoutPreference {
  try {
    const raw = localStorage.getItem(LAYOUT_STORAGE_KEY)
    if (raw === 'phone' || raw === 'tablet' || raw === 'auto') return raw
  } catch {
    /* 隐私模式或首次启动读不到，按自动处理 */
  }
  return 'auto'
}

function readViewport(): { width: number; height: number } {
  if (typeof window === 'undefined') return { width: 0, height: 0 }
  const w = Math.round(window.innerWidth || document.documentElement.clientWidth || 0)
  const h = Math.round(window.innerHeight || document.documentElement.clientHeight || 0)
  return { width: w, height: h }
}

function detectMode(width: number, height: number): LayoutMode {
  if (!width || !height) return 'phone'
  return Math.min(width, height) >= TABLET_SHORT_SIDE ? 'tablet' : 'phone'
}

function buildSnapshot(): LayoutSnapshot {
  const { width, height } = readViewport()
  const preference = readPreference()
  const detected = detectMode(width, height)
  return {
    preference,
    detected,
    effective: preference === 'auto' ? detected : preference,
    width,
    height,
    shortSide: Math.min(width, height)
  }
}

let snapshot: LayoutSnapshot = buildSnapshot()
const listeners = new Set<() => void>()
let installed = false

function applyToDocument(): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.dataset.layout = snapshot.effective
  root.dataset.layoutPref = snapshot.preference
  root.dataset.layoutDetected = snapshot.detected
}

function refresh(): void {
  const next = buildSnapshot()
  const changed =
    next.preference !== snapshot.preference ||
    next.effective !== snapshot.effective ||
    next.detected !== snapshot.detected ||
    next.width !== snapshot.width ||
    next.height !== snapshot.height
  snapshot = next
  applyToDocument()
  if (changed) listeners.forEach((fn) => fn())
}

function install(): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  applyToDocument()
  window.addEventListener('resize', refresh)
  window.addEventListener('orientationchange', () => {
    window.setTimeout(refresh, 120)
  })
  window.addEventListener('storage', (e) => {
    if (e.key === LAYOUT_STORAGE_KEY) refresh()
  })
  if (window.visualViewport) window.visualViewport.addEventListener('resize', refresh)
}

/** 渲染前调用一次，保证首帧就带上正确的 data-layout，不出现手机/平板样式闪一下 */
export function initLayout(): LayoutSnapshot {
  install()
  refresh()
  return snapshot
}

function subscribe(cb: () => void): () => void {
  install()
  listeners.add(cb)
  return () => listeners.delete(cb)
}

function getSnapshot(): LayoutSnapshot {
  return snapshot
}

export function useLayout(): LayoutSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function setLayoutPreference(preference: LayoutPreference): void {
  try {
    if (preference === 'auto') localStorage.removeItem(LAYOUT_STORAGE_KEY)
    else localStorage.setItem(LAYOUT_STORAGE_KEY, preference)
  } catch {
    /* 写不进去也先在本次会话生效 */
  }
  refresh()
  // localStorage 写不进去时也要让内存里的偏好立刻变过来
  if (snapshot.preference !== preference) {
    snapshot = { ...snapshot, preference, effective: preference === 'auto' ? snapshot.detected : preference }
    applyToDocument()
    listeners.forEach((fn) => fn())
  }
}