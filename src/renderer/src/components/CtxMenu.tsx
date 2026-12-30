import { useEffect } from 'react'

export interface CtxItem {
  label: string
  danger?: boolean
  onClick: () => void
}

interface Props {
  x: number
  y: number
  items: CtxItem[]
  onClose: () => void
}

/** 右键小菜单：点空白、滚动、Esc、窗口失焦都会关掉 */
export function CtxMenu({ x, y, items, onClose }: Props): JSX.Element {
  useEffect(() => {
    const close = (): void => onClose()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    const onBack = (e: Event): void => {
      e.preventDefault()
      onClose()
    }
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', onKey)
    window.addEventListener('mx:back', onBack)
    window.addEventListener('resize', close)
    window.addEventListener('blur', close)
    const scroller = document.querySelector('.app-content')
    scroller?.addEventListener('scroll', close)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mx:back', onBack)
      window.removeEventListener('resize', close)
      window.removeEventListener('blur', close)
      scroller?.removeEventListener('scroll', close)
    }
  }, [onClose])

  // 贴边时往里收，别把菜单弹到窗口外面
  const width = 168
  const height = items.length * 34 + 10
  const left = Math.max(6, Math.min(x, window.innerWidth - width - 8))
  const top = Math.max(6, Math.min(y, window.innerHeight - height - 8))

  return (
    <div
      className="ctx-menu"
      style={{ left, top }}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
    >
      {items.map((it) => (
        <button
          key={it.label}
          type="button"
          className={`ctx-item${it.danger ? ' danger' : ''}`}
          onClick={() => {
            it.onClick()
            onClose()
          }}
        >
          {it.label}
        </button>
      ))}
    </div>
  )
}
