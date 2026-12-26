import { Icon } from './Icon'
import { LibraryModeDialogs, useLibraryModeControl } from './LibraryModeControl'

/**
 * 空壳模式面板：与 PC 端同一套两步确认交互。
 * 开启后首页换成「我的片库」，侧栏隐藏在线找片入口；订阅、收藏、历史和数据都原样保留。
 */
export function LibraryModePanel(): JSX.Element {
  const { on, stage, setStage, busy, enterLibraryMode, exitLibraryMode } = useLibraryModeControl()

  return (
    <div className="panel library-mode-panel">
      <div className="kv libmode-main">
        <div className="kv-key">空壳模式</div>
        <div className="kv-value libmode-value">
          <div className="libmode-actions">
            <span className="tag">{on ? '已开启' : '未开启'}</span>
            {on ? (
              <button type="button" className="btn btn-sm" onClick={() => void exitLibraryMode()}>
                <Icon name="home" size={13} /> 退出空壳模式
              </button>
            ) : (
              <button type="button" className="btn btn-sm btn-primary" onClick={() => setStage(1)}>
                <Icon name="layers" size={13} /> 开启空壳模式
              </button>
            )}
          </div>
          <span className="muted libmode-hint">
            {on ? '首页当前为「我的片库」，退出后立即恢复在线首页' : '隐藏在线找片与推荐入口，首页只显示本地视频和 NAS 片库'}
          </span>
        </div>
      </div>

      <LibraryModeDialogs
        stage={stage}
        busy={busy}
        onCancel={() => setStage(0)}
        onBack={() => setStage(1)}
        onNext={() => setStage(2)}
        onConfirm={() => void enterLibraryMode()}
      />
    </div>
  )
}