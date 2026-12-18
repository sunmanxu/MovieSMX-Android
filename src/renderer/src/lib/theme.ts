import type { AppSettings } from '@shared/types'

export const BG_PRESETS: { id: string; label: string; color: string }[] = [
  { id: 'midnight', label: '午夜黑', color: '#0b0d10' },
  { id: 'black', label: '纯黑', color: '#000000' },
  { id: 'slate', label: '深灰', color: '#181b20' },
  { id: 'navy', label: '深蓝', color: '#0b1224' },
  { id: 'warm', label: '暖棕', color: '#171310' },
  { id: 'white', label: '白色', color: '#f3f4f6' },
  { id: 'custom', label: '自定义', color: '' }
]

export const ACCENT_PRESETS: { id: string; label: string; color: string }[] = [
  { id: 'blue', label: '星蓝', color: '#3b82f6' },
  { id: 'cyan', label: '青蓝', color: '#06b6d4' },
  { id: 'violet', label: '紫罗兰', color: '#8b5cf6' },
  { id: 'rose', label: '玫红', color: '#ec4899' },
  { id: 'amber', label: '琥珀', color: '#f59e0b' },
  { id: 'emerald', label: '翡翠', color: '#10b981' },
  { id: 'custom', label: '自定义', color: '' }
]

export interface BgArt {
  id: string
  label: string
  css: string
}

/** 内置底图：纯 CSS 渐变/纹理，不额外占包体 */
export const BG_ARTS: BgArt[] = [
  { id: '', label: '无底图', css: 'none' },
  {
    id: 'aurora',
    label: '极光',
    css: 'radial-gradient(900px 520px at 12% 8%, rgba(56,189,248,0.5), transparent 62%), radial-gradient(1000px 620px at 88% 22%, rgba(139,92,246,0.42), transparent 60%), radial-gradient(900px 560px at 42% 92%, rgba(16,185,129,0.35), transparent 64%), linear-gradient(160deg, #07101a 0%, #101127 52%, #0b0d14 100%)'
  },
  {
    id: 'ocean',
    label: '深海',
    css: 'radial-gradient(1000px 620px at 18% 0%, rgba(14,116,144,0.55), transparent 64%), radial-gradient(800px 560px at 86% 68%, rgba(6,182,212,0.26), transparent 62%), linear-gradient(165deg, #041018 0%, #071a26 52%, #08131d 100%)'
  },
  {
    id: 'sunset',
    label: '落日',
    css: 'radial-gradient(900px 560px at 78% 8%, rgba(251,146,60,0.42), transparent 62%), radial-gradient(900px 680px at 12% 82%, rgba(190,24,93,0.34), transparent 62%), linear-gradient(165deg, #1b0f12 0%, #27151a 48%, #120d12 100%)'
  },
  {
    id: 'forest',
    label: '森野',
    css: 'radial-gradient(900px 600px at 10% 10%, rgba(5,150,105,0.42), transparent 62%), radial-gradient(900px 620px at 92% 80%, rgba(101,163,13,0.25), transparent 64%), linear-gradient(160deg, #07120f 0%, #0d1a17 52%, #0a1110 100%)'
  },
  {
    id: 'nebula',
    label: '星云',
    css: 'radial-gradient(2px 2px at 12% 18%, rgba(255,255,255,0.7), transparent 60%), radial-gradient(1.5px 1.5px at 72% 12%, rgba(255,255,255,0.55), transparent 60%), radial-gradient(1.5px 1.5px at 32% 64%, rgba(255,255,255,0.45), transparent 60%), radial-gradient(2px 2px at 86% 72%, rgba(255,255,255,0.5), transparent 60%), radial-gradient(920px 620px at 28% 34%, rgba(124,58,237,0.42), transparent 60%), radial-gradient(940px 620px at 78% 70%, rgba(14,165,233,0.32), transparent 62%), linear-gradient(160deg, #060711 0%, #11122a 52%, #070811 100%)'
  },
  {
    id: 'ember',
    label: '余烬',
    css: 'radial-gradient(880px 560px at 82% 84%, rgba(220,38,38,0.35), transparent 62%), radial-gradient(900px 560px at 14% 12%, rgba(245,158,11,0.24), transparent 62%), linear-gradient(160deg, #160a0a 0%, #1f100d 50%, #0e0908 100%)'
  },
  {
    id: 'grid',
    label: '网格',
    css: 'linear-gradient(rgba(255,255,255,0.045) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.045) 1px, transparent 1px), radial-gradient(1000px 640px at 50% 0%, rgba(59,130,246,0.28), transparent 64%), linear-gradient(160deg, #090c12 0%, #111827 100%)'
  }
]

function parseHex(hex: string): [number, number, number] {
  const h = String(hex || '').trim().replace('#', '')
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.padEnd(6, '0').slice(0, 6)
  const n = parseInt(full || '000000', 16)
  if (!Number.isFinite(n)) return [14, 15, 18]
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function toHex(r: number, g: number, b: number): string {
  const c = (v: number): string => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')
  return `#${c(r)}${c(g)}${c(b)}`
}

export function mixHex(a: string, b: string, t: number): string {
  const A = parseHex(a)
  const B = parseHex(b)
  return toHex(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t)
}

function rgba(hex: string, alpha: number): string {
  const [r, g, b] = parseHex(hex)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

function luminance(hex: string): number {
  const [r, g, b] = parseHex(hex)
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
}

function scaleText(base: string, level: number): string {
  const t = Math.max(0, Math.min(100, Number(level) || 50)) / 100
  if (t === 0.5) return base
  if (t < 0.5) return mixHex(base, '#1b1d22', (0.5 - t) * 1.5)
  return mixHex(base, '#ffffff', (t - 0.5) * 1.2)
}

export function resolveBgColor(s: AppSettings): string {
  if (s.pureBlack) return '#000000'
  const preset = BG_PRESETS.find((p) => p.id === (s.bgPreset || 'midnight'))
  if (preset && preset.id !== 'custom' && preset.color) return preset.color
  const custom = String(s.bgColor || '').trim()
  return /^#[0-9a-f]{3,8}$/i.test(custom) ? custom : '#0b0d10'
}

export function resolveBgImage(s: AppSettings): string {
  if (s.pureBlack) return 'none'
  if (s.customBgOn && s.customBg) return `url(${JSON.stringify(s.customBg)})`
  const art = BG_ARTS.find((a) => a.id === (s.bgImage || ''))
  return art && art.id ? art.css : 'none'
}

export function applyTheme(s: AppSettings): void {
  const root = document.documentElement
  const app = document.querySelector('.app') as HTMLElement | null
  const bg = resolveBgColor(s)
  const light = luminance(bg) > 0.55
  const bgImage = resolveBgImage(s)
  const hasBgImage = bgImage !== 'none'
  const bg2 = light ? mixHex(bg, '#000000', 0.05) : mixHex(bg, '#ffffff', 0.07)
  const bg3 = light ? mixHex(bg, '#000000', 0.09) : mixHex(bg, '#ffffff', 0.12)
  const accent = /^#[0-9a-f]{3,8}$/i.test(s.accent || '') ? s.accent : '#3b82f6'
  const textBase = light ? '#12151b' : '#f2f4f7'
  const text2Base = light ? '#3c4350' : '#a7afbb'
  const text3Base = light ? '#5d6573' : '#7b8492'
  const text4Base = light ? '#7c8491' : '#58606c'
  const tb = s.textBrightness ?? 50

  const vars: Record<string, string> = {
    '--bg': bg,
    '--bg-2': bg2,
    '--bg-3': bg3,
    '--line': light ? 'rgba(0,0,0,0.10)' : 'rgba(255,255,255,0.075)',
    '--line-2': light ? 'rgba(0,0,0,0.18)' : 'rgba(255,255,255,0.15)',
    '--text': scaleText(textBase, tb),
    '--text-2': scaleText(text2Base, tb),
    '--text-3': scaleText(text3Base, tb),
    '--text-4': scaleText(text4Base, tb),
    '--accent': accent,
    '--accent-dim': rgba(accent, light ? 0.14 : 0.2),
    '--accent-line': rgba(accent, 0.52),
    '--mx-bg-image': bgImage,
    '--mx-bg-opacity': String(Math.max(0, Math.min(100, s.bgStrength ?? 35)) / 100),
    '--mx-bg-blur': `${Math.max(0, Math.min(30, s.bgBlur ?? 10))}px`,
    '--mx-bg-size': s.customBg ? 'cover' : '100% 100%',
    // 分类栏/设置导航吸顶磨砂底色：有底图时更通透，没底图时贴近纯色兜底
    '--sticky-bg': rgba(bg, hasBgImage ? 0.42 : 0.9),
    '--mx-side-bg': light ? 'rgba(255,255,255,0.42)' : 'rgba(9,11,15,0.42)',
    '--mx-side-panel-bg': light ? 'rgba(248,250,252,0.82)' : 'rgba(9,11,15,0.78)'
  }
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v)

  const b = Math.max(0, Math.min(100, s.brightness ?? 50))
  const bright = b <= 50 ? b / 50 : 1 + ((b - 50) / 50) * 0.8
  const c = Math.max(-100, Math.min(100, s.contrast ?? 0))
  const contrast = 1 + (c / 100) * 0.6
  root.style.setProperty('--mx-filter', `brightness(${bright.toFixed(3)}) contrast(${contrast.toFixed(3)})`)
  // 主题类挂到 <html> 上：首帧 effect 可能比 .app 挂载更早，挂在根节点最稳，样式用后代选择器同样生效
  root.classList.toggle('theme-light', light)
  root.classList.toggle('theme-pure-black', Boolean(s.pureBlack))
  if (app) {
    app.classList.toggle('theme-light', light)
    app.classList.toggle('theme-pure-black', Boolean(s.pureBlack))
  }
  let bgEl = document.getElementById('mx-bg-layer')
  if (!bgEl) {
    bgEl = document.createElement('div')
    bgEl.id = 'mx-bg-layer'
    bgEl.className = 'mx-bg-layer'
    document.body.insertBefore(bgEl, document.body.firstChild)
  }
  bgEl.style.backgroundImage = bgImage
  bgEl.style.opacity = String(Math.max(0, Math.min(100, s.bgStrength ?? 35)) / 100)
  bgEl.style.filter = `blur(${Math.max(0, Math.min(30, s.bgBlur ?? 10))}px)`
  // 模糊会让边缘露底：放大一点铺满
  const blur = Math.max(0, Math.min(30, s.bgBlur ?? 10))
  bgEl.style.inset = `${-blur * 2}px`
  bgEl.style.backgroundSize = s.customBg && !s.bgImage ? 'cover' : 'cover'
}

/** 把用户选的图片压缩成 1280px 以内的 JPEG data URL，避免 settings.json 无限膨胀 */
export async function readImageAsDataUrl(file: File): Promise<string> {
  const raw = await new Promise<string>((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => resolve(String(fr.result || ''))
    fr.onerror = () => reject(new Error('读取图片失败'))
    fr.readAsDataURL(file)
  })
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const im = new Image()
      im.onload = () => resolve(im)
      im.onerror = () => reject(new Error('图片解析失败'))
      im.src = raw
    })
    const max = 1280
    const scale = Math.min(1, max / Math.max(img.width, img.height))
    const w = Math.max(1, Math.round(img.width * scale))
    const h = Math.max(1, Math.round(img.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) return raw
    ctx.drawImage(img, 0, 0, w, h)
    return canvas.toDataURL('image/jpeg', 0.8)
  } catch {
    return raw
  }
}