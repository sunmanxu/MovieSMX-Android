import { useEffect, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Icon, type IconName } from './Icon'

/**
 * 通用说明 / 确认弹窗：把设置项的长说明折叠进点开开关时出现的弹窗里，
 * 视觉沿用空壳模式的两步确认弹窗（.confirm-mask / .confirm-box）。
 */
export function ConfirmDialog({
  icon = 'alert',
  title,
  children,
  confirmLabel = '确定',
  cancelLabel = '取消',
  busy = false,
  onCancel,
  onConfirm
}: {
  icon?: IconName
  title: string
  children?: ReactNode
  confirmLabel?: string
  cancelLabel?: string
  busy?: boolean
  onCancel: () => void
  onConfirm: () => void
}): JSX.Element {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !busy) onCancel()
    }
    const onBack = (e: Event): void => {
      if (busy) return
      e.preventDefault()
      e.stopPropagation()
      onCancel()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mx:back', onBack, true)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mx:back', onBack, true)
    }
  }, [busy, onCancel])

  return createPortal(
    <div
      className="confirm-mask"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={() => {
        if (!busy) onCancel()
      }}
    >
      <div className="confirm-box" onClick={(e) => e.stopPropagation()}>
        <div className="confirm-icon">
          <Icon name={icon} size={18} />
        </div>
        <div className="confirm-copy">
          <h3 className="confirm-title">{title}</h3>
          {children ? <div className="confirm-sub">{children}</div> : null}
        </div>
        <div className="confirm-actions">
          <button type="button" className="btn" disabled={busy} onClick={onCancel}>
            {cancelLabel}
          </button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}