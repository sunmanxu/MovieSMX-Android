import type { FavoriteItem, HistoryItem, PrivacyStatus, Subscription } from '@shared/types'
import { JsonFile } from './store'

interface PrivacyData {
  pinHash: string
  salt: string
  favorites: FavoriteItem[]
  history: HistoryItem[]
  hiddenSubs: string[]
}

const DEFAULT: PrivacyData = { pinHash: '', salt: '', favorites: [], history: [], hiddenSubs: [] }
export const privacyStore = new JsonFile<PrivacyData>('privacy.json', DEFAULT)

let unlocked = false
let privateModeOn = false

export async function bootPrivacy(): Promise<void> {
  await privacyStore.load(DEFAULT)
  privacyStore.set({ ...DEFAULT, ...privacyStore.get() })
  unlocked = false
  privateModeOn = false
}

function hex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

async function hashPin(pin: string, salt: string): Promise<string> {
  const text = `${salt}:${pin}:moviesmx`
  try {
    const data = new TextEncoder().encode(text)
    const digest = await crypto.subtle.digest('SHA-256', data)
    return hex(digest)
  } catch {
    // 极老 WebView 没有 subtle：退化为两遍 FNV-1a（本机私密锁，不是账号密码）
    let h1 = 0x811c9dc5
    let h2 = 0x1000193
    for (let i = 0; i < text.length; i++) {
      h1 ^= text.charCodeAt(i)
      h1 = Math.imul(h1, 0x01000193) >>> 0
      h2 ^= text.charCodeAt(text.length - 1 - i)
      h2 = Math.imul(h2, 0x01000193) >>> 0
    }
    return `f_${h1.toString(16)}${h2.toString(16)}`
  }
}

function randomSalt(): string {
  const a = new Uint8Array(12)
  try {
    crypto.getRandomValues(a)
  } catch {
    for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256)
  }
  return hex(a.buffer)
}

export function privacyStatus(): PrivacyStatus {
  const d = privacyStore.get()
  return {
    configured: Boolean(d.pinHash),
    unlocked: unlocked && Boolean(d.pinHash),
    privateMode: privateModeOn && unlocked,
    privateFavorites: d.favorites.length,
    privateHistory: d.history.length,
    hiddenSubs: d.hiddenSubs.length
  }
}

export function isPrivateModeActive(): boolean {
  return unlocked && privateModeOn
}

export async function setupPrivacy(pin: string): Promise<{ ok: boolean; error?: string }> {
  if (!/^\d{4,8}$/.test(pin)) return { ok: false, error: '密码需要 4-8 位数字' }
  const salt = randomSalt()
  const hash = await hashPin(pin, salt)
  privacyStore.update((d) => ({ ...d, pinHash: hash, salt }))
  await privacyStore.flush()
  unlocked = true
  return { ok: true }
}

export async function unlockPrivacy(pin: string): Promise<{ ok: boolean; error?: string }> {
  const d = privacyStore.get()
  if (!d.pinHash) return { ok: false, error: '尚未设置隐私密码' }
  const hash = await hashPin(pin, d.salt)
  if (hash !== d.pinHash) return { ok: false, error: '密码不对' }
  unlocked = true
  return { ok: true }
}

export function lockPrivacy(): void {
  unlocked = false
  privateModeOn = false
}

export async function changePrivacyPin(oldPin: string, newPin: string): Promise<{ ok: boolean; error?: string }> {
  const d = privacyStore.get()
  const oldHash = await hashPin(oldPin, d.salt)
  if (oldHash !== d.pinHash) return { ok: false, error: '原密码不对' }
  if (!/^\d{4,8}$/.test(newPin)) return { ok: false, error: '新密码需要 4-8 位数字' }
  const salt = randomSalt()
  const hash = await hashPin(newPin, salt)
  privacyStore.update((x) => ({ ...x, pinHash: hash, salt }))
  await privacyStore.flush()
  return { ok: true }
}

export async function resetPrivacyData(pin: string): Promise<{ ok: boolean; error?: string }> {
  const d = privacyStore.get()
  const oldHash = await hashPin(pin, d.salt)
  if (oldHash !== d.pinHash) return { ok: false, error: '密码不对' }
  privacyStore.set({ ...DEFAULT })
  await privacyStore.flush()
  unlocked = false
  privateModeOn = false
  return { ok: true }
}

function requireUnlocked(): void {
  if (!unlocked) throw new Error('请先验证隐私密码')
}

export async function setPrivateMode(on: boolean): Promise<{ ok: boolean; privateMode: boolean; error?: string }> {
  if (!unlocked) return { ok: false, privateMode: false, error: '请先验证隐私密码' }
  privateModeOn = Boolean(on)
  return { ok: true, privateMode: privateModeOn }
}

export function privacyFavorites(): FavoriteItem[] {
  requireUnlocked()
  return [...privacyStore.get().favorites].sort((a, b) => b.addedAt - a.addedAt)
}

export function addPrivateFavorite(item: FavoriteItem): { ok: boolean; count: number } {
  try {
    requireUnlocked()
  } catch (e) {
    return { ok: false, count: 0 }
  }
  privacyStore.update((d) => ({
    ...d,
    favorites: [
      { ...item, addedAt: Date.now() },
      ...d.favorites.filter((f) => !(f.siteId === item.siteId && f.vodId === item.vodId))
    ]
  }))
  void privacyStore.flush()
  return { ok: true, count: privacyStore.get().favorites.length }
}

export function removePrivateFavorite(siteId: string, vodId: string): FavoriteItem[] {
  requireUnlocked()
  privacyStore.update((d) => ({
    ...d,
    favorites: d.favorites.filter((f) => !(f.siteId === siteId && f.vodId === vodId))
  }))
  void privacyStore.flush()
  return privacyFavorites()
}

export function privacyHistory(): HistoryItem[] {
  requireUnlocked()
  return [...privacyStore.get().history].sort((a, b) => b.updatedAt - a.updatedAt)
}

/** 供 service.recordHistory 在私密观看模式下调用的内部写入（不再重复校验解锁） */
export function recordPrivateHistory(item: HistoryItem): void {
  if (!isPrivateModeActive()) return
  privacyStore.update((d) => {
    const rest = d.history.filter(
      (h) =>
        !(
          h.siteId === item.siteId &&
          h.vodId === item.vodId &&
          h.lineIndex === item.lineIndex &&
          h.epIndex === item.epIndex
        )
    )
    return { ...d, history: [{ ...item, updatedAt: Date.now() }, ...rest].slice(0, 300) }
  })
}

export function removePrivateHistory(siteId: string, vodId: string): HistoryItem[] {
  requireUnlocked()
  privacyStore.update((d) => ({
    ...d,
    history: d.history.filter((h) => !(h.siteId === siteId && h.vodId === vodId))
  }))
  void privacyStore.flush()
  return privacyHistory()
}

export function clearPrivateHistory(): void {
  requireUnlocked()
  privacyStore.update((d) => ({ ...d, history: [] }))
  void privacyStore.flush()
}

/** service.listSubs 用：隐藏的订阅不出现在设置列表里 */
export function filterHiddenSubs(subs: Subscription[]): Subscription[] {
  const hidden = privacyStore.get().hiddenSubs
  if (!hidden.length) return subs
  return subs.filter((s) => !hidden.includes(s.id))
}

export function hiddenSubIds(): string[] {
  return privacyStore.get().hiddenSubs.slice()
}

export function isSubHidden(id: string): boolean {
  return privacyStore.get().hiddenSubs.includes(id)
}

export async function setSubHidden(id: string, hidden: boolean): Promise<{ ok: boolean; error?: string }> {
  if (!unlocked) return { ok: false, error: '请先验证隐私密码' }
  privacyStore.update((d) => {
    const set = new Set(d.hiddenSubs)
    if (hidden) set.add(id)
    else set.delete(id)
    return { ...d, hiddenSubs: Array.from(set) }
  })
  await privacyStore.flush()
  return { ok: true }
}

/** 备份导出用 */
export function exportPrivacyData(): PrivacyData {
  return privacyStore.get()
}

/** 备份恢复用；改了 pin 后清掉解锁态 */
export async function importPrivacyData(raw: unknown): Promise<void> {
  const d = raw as Partial<PrivacyData> | null
  if (!d || typeof d !== 'object') return
  privacyStore.set({
    pinHash: String(d.pinHash ?? ''),
    salt: String(d.salt ?? ''),
    favorites: Array.isArray(d.favorites) ? d.favorites : [],
    history: Array.isArray(d.history) ? d.history : [],
    hiddenSubs: Array.isArray(d.hiddenSubs) ? d.hiddenSubs.map(String) : []
  })
  await privacyStore.flush()
  unlocked = false
  privateModeOn = false
}