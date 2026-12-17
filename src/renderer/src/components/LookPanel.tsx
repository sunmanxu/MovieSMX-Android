import { useRef, useState } from 'react'
import { useStore, updateSettings, toast } from '@/store'
import { ACCENT_PRESETS, BG_ARTS, BG_PRESETS, readImageAsDataUrl, resolveBgColor } from '@/lib/theme'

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
  const fileRef = useRef<HTMLInputElement | null>(null)
  const [busy, setBusy] = useState(false)
  const bgColor = resolveBgColor(settings)

  const patch = (p: Parameters<typeof updateSettings>[0]): void => updateSettings(p)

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
      <div className="look-row">
        <div className="look-label">背景色</div>
        <div className="look-values">
          <div className="look-swatches">
            {BG_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`look-swatch${p.id === 'custom' ? ' is-custom' : ''}${
                  (settings.bgPreset || 'midnight') === p.id && !settings.pureBlack ? ' on' : ''
                }`}
                title={p.label}
                aria-label={p.label}
                style={p.id === 'custom' ? { background: bgColor } : { background: p.color }}
                onClick={() => {
                  if (p.id === 'custom') patch({ bgPreset: 'custom', bgColor: bgColor, pureBlack: false })
                  else patch({ bgPreset: p.id, pureBlack: p.id === 'black' })
                }}
              >
                {p.id === 'custom' ? <span className="look-custom-plus">＋</span> : null}
              </button>
            ))}
            {(settings.bgPreset || '') === 'custom' ? (
              <input
                type="color"
                className="look-color"
                aria-label="自定义背景色"
                value={settings.bgColor || '#0b0d10'}
                onChange={(e) => patch({ bgColor: e.target.value, bgPreset: 'custom', pureBlack: false })}
              />
            ) : null}
          </div>
          <div className="look-toggles">
            <label className="look-check">
              <input
                type="checkbox"
                checked={Boolean(settings.pureBlack)}
                onChange={(e) => patch({ pureBlack: e.target.checked })}
              />
              <span>纯黑模式</span>
            </label>
          </div>
        </div>
      </div>

      <div className="look-row">
        <div className="look-label">主题色</div>
        <div className="look-values">
          <div className="look-swatches">
            {ACCENT_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`look-swatch${p.id === 'custom' ? ' is-custom' : ''}${
                  (settings.accent || '#3b82f6').toLowerCase() === p.color.toLowerCase() ? ' on' : ''
                }`}
                title={p.label}
                aria-label={p.label}
                style={p.id === 'custom' ? { background: settings.accent } : { background: p.color }}
                onClick={() => {
                  if (p.id === 'custom') return
                  patch({ accent: p.color })
                }}
              >
                {p.id === 'custom' ? <span className="look-custom-plus">＋</span> : null}
              </button>
            ))}
            <input
              type="color"
              className="look-color"
              aria-label="自定义主题色"
              value={/^#[0-9a-f]{6}$/i.test(settings.accent || '') ? settings.accent : '#3b82f6'}
              onChange={(e) => patch({ accent: e.target.value })}
            />
          </div>
        </div>
      </div>

      <div className="look-row">
        <div className="look-label">内置底图</div>
        <div className="look-values">
          <div className="look-arts">
            {BG_ARTS.map((art) => (
              <button
                key={art.id || 'none'}
                type="button"
                className={`look-art${(settings.bgImage || '') === art.id && !(settings.customBgOn && settings.customBg) ? ' on' : ''}${
                  art.id ? '' : ' is-none'
                }`}
                onClick={() =>
                  patch({ bgImage: art.id, customBgOn: false })
                }
              >
                <span className="look-art-thumb" style={{ backgroundImage: art.css }} />
                <span>{art.label}</span>
              </button>
            ))}
          </div>
          <div className="look-custom-bg">
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => fileRef.current?.click()}>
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
              <>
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
              </>
            ) : (
              <span className="muted">可选一张本地图片，自动压缩后保存</span>
            )}
          </div>
        </div>
      </div>

      <div className="look-row">
        <div className="look-label">底图效果</div>
        <div className="look-values look-sliders">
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
      </div>

      <div className="look-row">
        <div className="look-label">画面</div>
        <div className="look-values look-sliders">
          <Slider
            label="全局亮度"
            hint="0 = 纯黑，50 = 默认，100 = 最亮"
            value={settings.brightness ?? 50}
            min={0}
            max={100}
            unit="%"
            onChange={(v) => patch({ brightness: v })}
          />
          <Slider
            label="全局对比度"
            hint="-100 = 最柔和，0 = 默认，+100 = 最锐利"
            value={settings.contrast ?? 0}
            min={-100}
            max={100}
            onChange={(v) => patch({ contrast: v })}
          />
          <Slider
            label="文字亮度"
            hint="0 = 最暗，50 = 默认，100 = 最亮"
            value={settings.textBrightness ?? 50}
            min={0}
            max={100}
            unit="%"
            onChange={(v) => patch({ textBrightness: v })}
          />
        </div>
      </div>

      <div className="look-foot">
        <button
          type="button"
          className="btn btn-sm"
          onClick={() =>
            patch({
              bgPreset: 'midnight',
              bgColor: '#0b0d10',
              bgImage: '',
              customBgOn: false,
              bgStrength: 35,
              bgBlur: 10,
              brightness: 50,
              contrast: 0,
              textBrightness: 50,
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