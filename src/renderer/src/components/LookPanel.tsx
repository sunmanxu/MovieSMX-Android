import { useEffect, useRef, useState } from 'react'
import { useStore, updateSettings, toast } from '@/store'
import { BG_ARTS, applyTheme, readImageAsDataUrl, resolveBgColor, resolveBgPresetId } from '@/lib/theme'
import { Icon } from '@/components/Icon'


const MAX_CUSTOM_COLORS = 5
const BG_BASE = { id: 'black', label: '黑色', color: '#0b0d10' }
const ACCENT_BASE = { id: 'blue', label: '星蓝', color: '#3b82f6' }

function normalizePalette(raw: unknown, base: string): string[] {
  if (!Array.isArray(raw)) return []
  const baseLower = base.toLowerCase()
  const out: string[] = []
  for (const item of raw) {
    const c = String(item || '').trim().toLowerCase()
    if (/^#[0-9a-f]{6}$/.test(c) && c !== baseLower && !out.includes(c)) out.push(c)
    if (out.length >= MAX_CUSTOM_COLORS) break
  }
  return out
}

function isHexColor(s: string): boolean {
  return /^#[0-9a-f]{6}$/i.test(String(s || '').trim())
}

function hexToHsv(hex: string): { h: number; s: number; v: number } {
  const n = parseInt(hex.slice(1), 16)
  const r = ((n >> 16) & 255) / 255
  const g = ((n >> 8) & 255) / 255
  const b = (n & 255) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  let h = 0
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6
    else if (max === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
    h *= 60
    if (h < 0) h += 360
  }
  return { h, s: max === 0 ? 0 : d / max, v: max }
}

function hsvToHex(h: number, s: number, v: number): string {
  const c = v * s
  const x = c * (1 - Math.abs(((h % 360) / 60) % 2 - 1))
  const m = v - c
  let r = 0
  let g = 0
  let b = 0
  if (h < 60) [r, g, b] = [c, x, 0]
  else if (h < 120) [r, g, b] = [x, c, 0]
  else if (h < 180) [r, g, b] = [0, c, x]
  else if (h < 240) [r, g, b] = [0, x, c]
  else if (h < 300) [r, g, b] = [x, 0, c]
  else [r, g, b] = [c, 0, x]
  const to = (n: number): string =>
    Math.max(0, Math.min(255, Math.round((n + m) * 255)))
      .toString(16)
      .padStart(2, '0')
  return `#${to(r)}${to(g)}${to(b)}`
}

function ColorAddPanel({
  title,
  initial,
  onCancel,
  onConfirm,
  onPreview
}: {
  title: string
  initial: string
  onCancel: () => void
  onConfirm: (color: string) => void
  onPreview: (color: string) => void
}): JSX.Element {
  const start = isHexColor(initial) ? initial : '#3b82f6'
  const [hsv, setHsv] = useState(() => hexToHsv(start))
  const rootRef = useRef<HTMLDivElement>(null)
  const areaRef = useRef<HTMLDivElement>(null)
  const color = hsvToHex(hsv.h, hsv.s, hsv.v)

  useEffect(() => {
    const timer = setTimeout(() => rootRef.current?.scrollIntoView({ block: 'nearest' }), 30)
    return () => clearTimeout(timer)
  }, [])

  const pickAt = (clientX: number, clientY: number): void => {
    const el = areaRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    const s = Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width)))
    const v = Math.max(0, Math.min(1, 1 - (clientY - r.top) / Math.max(1, r.height)))
    const next = { ...hsv, s, v }
    setHsv(next)
    onPreview(hsvToHex(next.h, next.s, next.v))
  }

  return (
    <div className="look-cp" role="group" aria-label={title} ref={rootRef}>
      <div className="look-cp-head">
        <span>{title}</span>
        <button type="button" className="look-cp-x" aria-label="取消" title="取消" onClick={onCancel}>
          <Icon name="close" size={12} />
        </button>
      </div>
      <div className="look-cp-body">
        <div
          ref={areaRef}
          className="look-cp-area"
          style={{
            background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${hsv.h} 100% 50%))`
          }}
          onPointerDown={(e) => {
            e.preventDefault()
            e.currentTarget.setPointerCapture(e.pointerId)
            pickAt(e.clientX, e.clientY)
          }}
          onPointerMove={(e) => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
            pickAt(e.clientX, e.clientY)
          }}
        >
          <span
            className="look-cp-dot"
            style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, background: color }}
          />
        </div>
        <div className="look-cp-readout">
          <span className="look-cp-preview" style={{ background: color }} />
          <span className="look-cp-hex">{color.toUpperCase()}</span>
        </div>
      </div>
      <input
        type="range"
        className="look-cp-hue"
        aria-label="色相"
        min={0}
        max={360}
        step={1}
        value={Math.round(hsv.h)}
        onChange={(e) => {
          const h = Number(e.target.value)
          setHsv((prev) => ({ ...prev, h }))
          onPreview(hsvToHex(h, hsv.s, hsv.v))
        }}
      />
      <div className="look-cp-foot">
        <button type="button" className="btn btn-sm" onClick={onCancel}>
          取消
        </button>
        <button type="button" className="btn btn-sm btn-primary" onClick={() => onConfirm(color)}>
          确定
        </button>
      </div>
    </div>
  )
}

function CustomSwatch({
  color,
  active,
  label,
  onPick,
  onDelete
}: {
  color: string
  active: boolean
  label: string
  onPick: () => void
  onDelete: () => void
}): JSX.Element {
  const name = `${label} ${color.toUpperCase()}`
  return (
    <span
      className="look-swatch-wrap"
      onContextMenu={(e) => {
        e.preventDefault()
        onDelete()
      }}
    >
      <button
        type="button"
        className={`look-swatch look-swatch-custom${active ? ' on' : ''}`}
        style={{ background: color }}
        title={`${name}，右键可删除`}
        aria-label={name}
        onClick={onPick}
      />
      <button
        type="button"
        className="look-swatch-del"
        title="删除这个颜色"
        aria-label={`删除${name}`}
        onClick={(e) => {
          e.stopPropagation()
          onDelete()
        }}
      >
        −
      </button>
    </span>
  )
}

function Slider({
  label,
  hint,
  value,
  min,
  max,
  step = 1,
  unit = '',
  onChange,
  onCommit
}: {
  label: string
  hint?: string
  value: number
  min: number
  max: number
  step?: number
  unit?: string
  onChange: (v: number) => void
  onCommit?: () => void
}): JSX.Element {
  const pct = ((value - min) / (max - min)) * 100
  return (
    <div className="look-slider-row">
      <div className="look-slider-head">
        <span>{label}</span>
        <span className="look-slider-val">
          {value}
          {unit}
        </span>
      </div>
      <input
        className="look-range"
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ ['--pct' as string]: `${pct}%` }}
        aria-label={label}
        onChange={(e) => onChange(Number(e.target.value))}
        onPointerUp={onCommit}
        onTouchEnd={onCommit}
      />
      {hint ? <div className="look-slider-hint">{hint}</div> : null}
    </div>
  )
}

export function LookPanel(): JSX.Element {
  const settings = useStore((s) => s.settings)
  const settingsRef = useRef(settings)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const [busy, setBusy] = useState(false)
  const [adding, setAdding] = useState<'bg' | 'accent' | null>(null)
  const bgColor = resolveBgColor(settings)
  const bgPresetId = resolveBgPresetId(settings)
  const accentNow = (settings.accent || '#3b82f6').toLowerCase()
  const bgColors = normalizePalette(settings.customBgColors, BG_BASE.color)
  const accentColors = normalizePalette(settings.customAccentColors, ACCENT_BASE.color)

  const patch = (p: Parameters<typeof updateSettings>[0]): void => {
    void updateSettings(p)
  }

  const previewColor = (kind: 'bg' | 'accent', color: string): void => {
    if (!isHexColor(color)) return
    const c = color.toLowerCase()
    applyTheme(
      kind === 'bg'
        ? { ...settings, bgPreset: 'custom', bgColor: c, pureBlack: false }
        : { ...settings, accent: c }
    )
  }

  useEffect(() => {
    settingsRef.current = settings
  }, [settings])

  useEffect(() => {
    return () => {
      // 调色面板未确认就离开页面时，还原临时预览
      applyTheme(settingsRef.current)
    }
  }, [])

  const addBgColor = (raw: string): boolean => {
    const c = raw.toLowerCase()
    if (!/^#[0-9a-f]{6}$/.test(c)) return false
    if (c === BG_BASE.color.toLowerCase()) {
      patch({ bgPreset: BG_BASE.id, pureBlack: false })
      return true
    }
    if (!bgColors.includes(c) && bgColors.length >= MAX_CUSTOM_COLORS) {
      toast('背景色最多添加 5 个')
      return false
    }
    patch({
      customBgColors: bgColors.includes(c) ? bgColors : [...bgColors, c],
      bgColor: c,
      bgPreset: 'custom',
      pureBlack: false
    })
    return true
  }

  const removeBgColor = (c: string): void => {
    const active = bgPresetId === 'custom' && bgColor.toLowerCase() === c
    patch({
      customBgColors: bgColors.filter((x) => x !== c),
      ...(active ? { bgPreset: BG_BASE.id, bgColor: BG_BASE.color, pureBlack: false } : {})
    })
  }

  const addAccentColor = (raw: string): boolean => {
    const c = raw.toLowerCase()
    if (!/^#[0-9a-f]{6}$/.test(c)) return false
    if (c === ACCENT_BASE.color.toLowerCase()) {
      patch({ accent: ACCENT_BASE.color })
      return true
    }
    if (!accentColors.includes(c) && accentColors.length >= MAX_CUSTOM_COLORS) {
      toast('主题色最多添加 5 个')
      return false
    }
    patch({
      customAccentColors: accentColors.includes(c) ? accentColors : [...accentColors, c],
      accent: c
    })
    return true
  }

  const removeAccentColor = (c: string): void => {
    const active = accentNow === c
    patch({
      customAccentColors: accentColors.filter((x) => x !== c),
      ...(active ? { accent: ACCENT_BASE.color } : {})
    })
  }

  const confirmAdd = (color: string): void => {
    const ok = adding === 'bg' ? addBgColor(color) : adding === 'accent' ? addAccentColor(color) : false
    setAdding(null)
    if (!ok) applyTheme(settings)
  }

  const cancelAdd = (): void => {
    setAdding(null)
    applyTheme(settings)
  }

  const pickerInitial =
    adding === 'bg'
      ? bgColor.toLowerCase() !== BG_BASE.color.toLowerCase()
        ? bgColor
        : '#1e3a8a'
      : accentNow !== ACCENT_BASE.color.toLowerCase()
        ? accentNow
        : '#8b5cf6'

  const onPickBg = async (file: File | null | undefined): Promise<void> => {
    if (!file) return
    setBusy(true)
    try {
      const data = await readImageAsDataUrl(file)
      patch({ customBg: data, customBgOn: true, bgImage: '' })
      toast('自定义底图已应用')
    } catch (e) {
      toast((e as Error)?.message || '图片读取失败')
    } finally {
      setBusy(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  return (
    <div className="look-panel">
      <section className="look-section">
        <div className="look-section-title">颜色</div>
        <div className="look-color-line">
          <div className="look-color-group">
            <div className="look-label">背景色</div>
            <div className="look-swatches">
              <button
                type="button"
                className={`look-swatch${bgPresetId === BG_BASE.id ? ' on' : ''}`}
                title={BG_BASE.label}
                aria-label={BG_BASE.label}
                style={{ background: BG_BASE.color }}
                onClick={() => patch({ bgPreset: BG_BASE.id, pureBlack: false })}
              />
              {bgColors.map((c) => (
                <CustomSwatch
                  key={c}
                  color={c}
                  active={bgPresetId === 'custom' && bgColor.toLowerCase() === c}
                  label="背景色"
                  onPick={() => patch({ bgColor: c, bgPreset: 'custom', pureBlack: false })}
                  onDelete={() => removeBgColor(c)}
                />
              ))}
              <button
                type="button"
                className={`look-swatch look-swatch-add${bgColors.length >= MAX_CUSTOM_COLORS ? ' is-disabled' : ''}`}
                title={bgColors.length >= MAX_CUSTOM_COLORS ? '背景色最多添加 5 个' : '添加背景色'}
                aria-label="添加背景色"
                disabled={bgColors.length >= MAX_CUSTOM_COLORS}
                onClick={() => setAdding((cur) => (cur === 'bg' ? null : 'bg'))}
              >
                <span aria-hidden="true">＋</span>
              </button>
            </div>
          </div>

          <div className="look-color-group">
            <div className="look-label">主题色</div>
            <div className="look-swatches">
              <button
                type="button"
                className={`look-swatch${accentNow === ACCENT_BASE.color ? ' on' : ''}`}
                title={ACCENT_BASE.label}
                aria-label={ACCENT_BASE.label}
                style={{ background: ACCENT_BASE.color }}
                onClick={() => patch({ accent: ACCENT_BASE.color })}
              />
              {accentColors.map((c) => (
                <CustomSwatch
                  key={c}
                  color={c}
                  active={accentNow === c}
                  label="主题色"
                  onPick={() => patch({ accent: c })}
                  onDelete={() => removeAccentColor(c)}
                />
              ))}
              <button
                type="button"
                className={`look-swatch look-swatch-add${accentColors.length >= MAX_CUSTOM_COLORS ? ' is-disabled' : ''}`}
                title={accentColors.length >= MAX_CUSTOM_COLORS ? '主题色最多添加 5 个' : '添加主题色'}
                aria-label="添加主题色"
                disabled={accentColors.length >= MAX_CUSTOM_COLORS}
                onClick={() => setAdding((cur) => (cur === 'accent' ? null : 'accent'))}
              >
                <span aria-hidden="true">＋</span>
              </button>
            </div>
          </div>
        </div>

        {adding ? (
          <ColorAddPanel
            key={adding}
            title={adding === 'bg' ? '添加背景色' : '添加主题色'}
            initial={pickerInitial}
            onCancel={cancelAdd}
            onConfirm={confirmAdd}
            onPreview={(color) => previewColor(adding === 'accent' ? 'accent' : 'bg', color)}
          />
        ) : null}
      </section>

      <section className="look-section">
        <div className="look-section-title">背景底图</div>
        <div className="look-arts">
          {BG_ARTS.map((art) => (
            <button
              key={art.id || 'none'}
              type="button"
              className={`look-art${(settings.bgImage || '') === art.id && !(settings.customBgOn && settings.customBg) ? ' on' : ''}${
                art.id ? '' : ' is-none'
              }`}
              onClick={() =>
                patch({ bgImage: art.id, customBgOn: false, pureBlack: false })
              }
            >
              <span className="look-art-thumb" style={{ backgroundImage: art.css }} />
              <span>{art.label}</span>
            </button>
          ))}
        </div>
        {settings.liteMode || settings.ultraLite ? (
          <div className="look-lite-tip">精简模式已开启：底图可正常预览和选择，但需关闭精简模式后才会实际显示在界面上。</div>
        ) : null}
        <div className="look-custom-bg">
          <button
            type="button"
            className="btn btn-sm look-bg-pick"
            disabled={busy}
            onClick={() => fileRef.current?.click()}
          >
            {busy ? <span className="spin" /> : null} 选择自定义底图
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => void onPickBg(e.target.files?.[0])}
          />
          {settings.customBg ? (
            <div className="look-custom-state">
              <button
                type="button"
                role="switch"
                aria-checked={settings.customBgOn !== false}
                className={`switch${settings.customBgOn !== false ? ' on' : ''}`}
                title={settings.customBgOn !== false ? '关闭自定义底图（保留图片）' : '启用自定义底图'}
                onClick={() => patch({ customBgOn: !settings.customBgOn })}
              >
                <span />
              </button>
              <span className="muted">{settings.customBgOn !== false ? '自定义底图使用中' : '自定义底图已关闭'}</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => patch({ customBg: '', customBgOn: false })}
              >
                清除
              </button>
            </div>
          ) : (
            <span className="muted look-custom-hint">可选一张本地图片，自动压缩后保存</span>
          )}
        </div>
      </section>

      <section className="look-section">
        <div className="look-section-title">底图效果</div>
        <div className="look-sliders">
          <Slider
            label="底图强度"
            value={settings.bgStrength ?? 35}
            min={0}
            max={100}
            unit="%"
            onChange={(v) => patch({ bgStrength: v })}
          />
          <Slider
            label="背景模糊"
            value={settings.bgBlur ?? 10}
            min={0}
            max={30}
            unit="px"
            onChange={(v) => patch({ bgBlur: v })}
          />
        </div>
      </section>

      <div className="look-foot">
        <button
          type="button"
          className="btn btn-sm"
          onClick={() =>
            patch({
              bgPreset: 'black',
              bgColor: '#0b0d10',
              bgImage: '',
              customBgOn: false,
              bgStrength: 35,
              bgBlur: 10,
              pureBlack: false,
              accent: '#3b82f6'
            })
          }
        >
          恢复默认外观
        </button>
        <span className="muted">修改立即生效，并作为后续版本默认值保存</span>
      </div>
    </div>
  )
}

