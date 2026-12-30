import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { useSyncExternalStore } from 'react'
import {
  dlState,
  installDownloaded,
  openInstallPermission,
  subscribeDl
} from '@native/appUpdate'
import { toast } from '@/store'
import { Icon } from './Icon'

/** 「61.0 MB」 */
function mb(bytes: number): string {
  return bytes ? `${(bytes / 1048576).toFixed(1)} MB` : ''
}

/**
 * 下载完成后的「装不装」弹层。
 *
 * 之前这一下只落在底部那条进度条上，条子在屏幕最下面、还压着内容，
 * 老大一眼没看见就以为没反应 —— 现在下完直接浮到屏幕中间问一句。
 * 层级：遮罩 86 > 更新弹窗 80 > 底部进度条 76 > 分类条 40；toast 200 永远最上。
 */
export function InstallSheet(props: { open: boolean; onClose: () => void }): JSX.Element | null {
  const st = useSyncExternalStore(subscribeDl, dlState, dlState)
  const { open, onClose } = props
  useEffect(() => {
    if (!open || st.phase !== 'done') return
    const onBack = (e: Event): void => {
      e.preventDefault()
      onClose()
    }
    window.addEventListener('mx:back', onBack)
    return () => window.removeEventListener('mx:back', onBack)
  }, [open, onClose, st.phase])
  if (!open || st.phase !== 'done') return null

  async function onInstall(): Promise<void> {
    const err = await installDownloaded()
    if (err) toast(err)
  }

  return createPortal(
    <div className="inst-mask" onClick={props.onClose}>
      <div
        className="inst-panel"
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="inst-badge">
          <Icon name="download" size={22} />
        </div>
        <h3 className="inst-title">v{st.version || ''} 已下载</h3>
        <p className="inst-note">
          {st.mode === 'patch' ? '增量更新 · ' : ''}
          {mb(st.received)}
          {st.lineName ? ` · ${st.lineName}` : ''}
          <br />
          {st.needPermission
            ? '系统还没给 MovieSMX「安装应用」权限，先点下面去允许'
            : '点下面开始安装，系统会弹一次确认'}
        </p>

        <div className="inst-actions">
          {st.needPermission ? (
            <button
              type="button"
              className="inst-btn"
              onClick={() => void openInstallPermission()}
            >
              去允许
            </button>
          ) : null}
          <button type="button" className="inst-btn" onClick={props.onClose}>
            稍后
          </button>
          <button type="button" className="inst-btn is-primary" onClick={() => void onInstall()}>
            立即安装
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
