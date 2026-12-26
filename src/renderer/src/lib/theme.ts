import type { AppSettings } from '@shared/types'

export const BG_PRESETS: { id: string; label: string; color: string }[] = [
  { id: 'black', label: '黑色', color: '#0b0d10' },
  { id: 'white', label: '白色', color: '#f3f4f6' },
  { id: 'navy', label: '深蓝', color: '#0b1224' },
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
  /** 内置 2K 底图文件名（位于 public/backgrounds 下）；空串为无底图 */
  image?: string
  css: string
}

/** 内置底图：2K（2048×1152）主题壁纸，七种颜色各一张 */
const bgArt = (id: string, label: string): BgArt => ({
  id,
  label,
  image: `${id}.jpg`,
  css: `url("/backgrounds/${id}.jpg")`
})

export const BG_ARTS: BgArt[] = [
  { id: '', label: '无底图', css: 'none' },
  bgArt('red', '红霞'),
  bgArt('orange', '橙焰'),
  bgArt('yellow', '鎏金'),
  bgArt('green', '翠林'),
  bgArt('cyan', '青澜'),
  bgArt('blue', '蔚蓝'),
  bgArt('purple', '紫夜')
]

function parseHex(hex: string): [number, number, number] {
  const h = String(hex || '').trim().replace('#', '')
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.padEnd(6, '0').slice(0, 6)
  const n = parseInt(full || '000000', 16)
  if (!Number.isFinite(n)) return [11, 13, 16]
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

function scaleText(base: string, level: number, light = false): string {
  const t = Math.max(0, Math.min(100, Number(level) || 50)) / 100
  if (t === 0.5) return base
  if (light) {
    // 浅色背景下「文字亮度」反向：数值越高文字越深、对比越强，避免调高后白字糊在白底上
    return t > 0.5
      ? mixHex(base, '#000000', (t - 0.5) * 1.6)
      : mixHex(base, '#ffffff', (0.5 - t) * 1.2)
  }
  if (t < 0.5) return mixHex(base, '#1b1d22', (0.5 - t) * 1.5)
  return mixHex(base, '#ffffff', (t - 0.5) * 1.2)
}

/** 把旧版或已移除的背景色预设统一归到当前可选的黑 / 白 / 深蓝 / 自定义 */
export function resolveBgPresetId(s: AppSettings): string {
  if (s.pureBlack) return 'black'
  const id = s.bgPreset || 'black'
  return BG_PRESETS.some((p) => p.id === id) ? id : 'black'
}

export function resolveBgColor(s: AppSettings): string {
  if (s.pureBlack) return '#000000'
  const id = resolveBgPresetId(s)
  if (id === 'custom') {
    const custom = String(s.bgColor || '').trim()
    return /^#[0-9a-f]{3,8}$/i.test(custom) ? custom : '#0b0d10'
  }
  const preset = BG_PRESETS.find((p) => p.id === id)
  return preset?.color || '#0b0d10'
}

export function resolveBgImage(s: AppSettings): string {
  if (s.pureBlack || s.liteMode || s.ultraLite) return 'none'
  if (s.customBgOn && s.customBg) return `url(${JSON.stringify(s.customBg)})`
  const art = BG_ARTS.find((a) => a.id === (s.bgImage || ''))
  return art && art.id ? art.css : 'none'
}

export function applyTheme(s: AppSettings): void {
  const root = document.documentElement
  const app = document.querySelector('.app') as HTMLElement | null
  const bg = resolveBgColor(s)
  const light = luminance(bg) > 0.55
  const lite = Boolean(s.liteMode || s.ultraLite)
  const bgImage = lite ? 'none' : resolveBgImage(s)
  const hasBgImage = bgImage !== 'none'
  const bg2 = light ? mixHex(bg, '#000000', 0.05) : mixHex(bg, '#ffffff', 0.07)
  const bg3 = light ? mixHex(bg, '#000000', 0.09) : mixHex(bg, '#ffffff', 0.12)
  const accent = /^#[0-9a-f]{3,8}$/i.test(s.accent || '') ? s.accent : '#3b82f6'
  const textBase = light ? '#12151b' : '#f2f4f7'
  const text2Base = light ? '#3c4350' : '#a7afbb'
  const text3Base = light ? '#5d6573' : '#7b8492'
  const text4Base = light ? '#7c8491' : '#58606c'
  // 全局亮度 / 对比度 / 文字亮度已取消并锁定为默认值：避免误触导致视频、卡片整体泛白
  const tb = 50

  const vars: Record<string, string> = {
    '--bg': bg,
    '--bg-2': bg2,
    '--bg-3': bg3,
    '--line': light ? 'rgba(0,0,0,0.10)' : 'rgba(255,255,255,0.075)',
    '--line-2': light ? 'rgba(0,0,0,0.18)' : 'rgba(255,255,255,0.15)',
    '--text': scaleText(textBase, tb, light),
    '--text-2': scaleText(text2Base, tb, light),
    '--text-3': scaleText(text3Base, tb, light),
    '--text-4': scaleText(text4Base, tb, light),
    '--accent': accent,
    '--accent-dim': rgba(accent, light ? 0.14 : 0.2),
    '--accent-line': rgba(accent, 0.52),
    '--mx-bg-image': bgImage,
    '--mx-bg-opacity': String(Math.max(0, Math.min(100, s.bgStrength ?? 35)) / 100),
    '--mx-bg-blur': `${Math.max(0, Math.min(30, s.bgBlur ?? 10))}px`,
    '--mx-bg-size': 'cover',
    // 分类栏/设置导航吸顶磨砂底色：有底图时更通透，没底图时贴近纯色兜底
    '--sticky-bg': rgba(bg, hasBgImage ? 0.42 : 0.9),
    // 顶栏 / 侧栏 / 首页磨砂带共用一套玻璃底，避免出现单独一块更黑的区域
    '--mx-side-bg': light ? 'rgba(255,255,255,0.32)' : rgba(bg, 0.2),
    '--mx-side-panel-bg': light ? 'rgba(255,255,255,0.32)' : rgba(bg, 0.2),
    // 手机抽屉会盖在内容上，略提高一点不透明度避免底下文字透出来
    '--mx-side-phone-bg': light ? 'rgba(255,255,255,0.55)' : rgba(bg, 0.34),
    '--mx-frost-bg': `linear-gradient(180deg, ${rgba(bg, light ? 0.08 : 0.16)} 0%, ${rgba(bg, light ? 0.04 : 0.08)} 55%, ${rgba(bg, 0)} 100%)`
  }
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v)

  // 不再对内容区套全局滤镜；旧存档里的亮度/对比度值一律忽略
  root.style.setProperty('--mx-filter', 'none')
  // 主题类挂到 <html> 上：首帧 effect 可能比 .app 挂载更早，挂在根节点最稳，样式用后代选择器同样生效
  root.classList.toggle('theme-light', light)
  root.classList.toggle('theme-pure-black', Boolean(s.pureBlack))
  root.classList.toggle('lite-mode', lite)
  root.classList.toggle('ultra-lite', Boolean(s.ultraLite))
  if (app) {
    app.classList.toggle('theme-light', light)
    app.classList.toggle('theme-pure-black', Boolean(s.pureBlack))
    app.classList.toggle('lite-mode', lite)
    app.classList.toggle('ultra-lite', Boolean(s.ultraLite))
  }
  let bgEl = document.getElementById('mx-bg-layer')
  if (!bgEl) {
    bgEl = document.createElement('div')
    bgEl.id = 'mx-bg-layer'
    bgEl.className = 'mx-bg-layer'
    document.body.insertBefore(bgEl, document.body.firstChild)
  }
  bgEl.style.backgroundImage = bgImage
  bgEl.style.backgroundSize = 'cover'
  bgEl.style.backgroundPosition = 'center'
  bgEl.style.backgroundRepeat = 'no-repeat'
  bgEl.style.opacity = String(Math.max(0, Math.min(100, s.bgStrength ?? 35)) / 100)
  bgEl.style.filter = lite ? 'none' : `blur(${Math.max(0, Math.min(30, s.bgBlur ?? 10))}px)`
  bgEl.style.display = lite ? 'none' : ''
  // 模糊会让边缘露底：放大一点铺满
  const blur = Math.max(0, Math.min(30, s.bgBlur ?? 10))
  bgEl.style.inset = `${-blur * 2}px`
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
