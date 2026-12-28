import { Component, type ErrorInfo, type ReactNode } from 'react'

interface Props {
  /** 换页就换 key，页面自己崩了不影响别的页 */
  resetKey: string
  children: ReactNode
}

interface State {
  err: Error | null
}

/** 动态 import / 样式 chunk 加载失败（断网、更新后旧 chunk 失效） */
const CHUNK_RE = /dynamically imported module|importing a module script failed|unable to preload css/i

/**
 * 兜底：单个页面炸了只炸这个页面，别把整棵树带下去变白屏。
 *
 * 之前遇到过：片源数据缺字段时某个页面 render 抛错，React 把整棵树卸载，
 * 用户看到的就是「软件卡住了 / 一片空白」，只能重开。有了它至少能给个
 * 明确的报错和「回首页」按钮。
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { err: null }

  static getDerivedStateFromError(err: Error): State {
    return { err }
  }

  componentDidCatch(err: Error, info: ErrorInfo): void {
    // 留在控制台里，报障时能直接看到哪一行
    console.error('[页面出错]', err, info.componentStack)
  }

  componentDidUpdate(prev: Props): void {
    if (prev.resetKey !== this.props.resetKey && this.state.err) this.setState({ err: null })
  }

  render(): ReactNode {
    const { err } = this.state
    if (!err) return this.props.children
    const chunkFailed = CHUNK_RE.test(`${err.name} ${err.message}`)
    return (
      <div className="err-boundary">
        <div className="eb-title">这个页面出了点问题</div>
        <div className="eb-msg">{err.message || String(err)}</div>
        <div className="eb-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              this.setState({ err: null })
              location.hash = '#/categories'
            }}
          >
            回首页
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              if (chunkFailed) {
                window.location.reload()
                return
              }
              this.setState({ err: null })
            }}
          >
            {chunkFailed ? '重新加载页面' : '就地重试'}
          </button>
        </div>
      </div>
    )
  }
}
