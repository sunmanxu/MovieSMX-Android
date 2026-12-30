import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode
} from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import type { BangumiStatus, DoubanCardRef, DoubanStatus } from '@shared/types'
import { toast } from '@/store'

export interface DoubanMarkCard extends DoubanCardRef {
  /** Bangumi 条目 id（从 Bangumi 追番页长按时带上，避免重新搜索） */
  bangumiId?: number
  /** 打开菜单时默认展示哪一栏 */
  defaultTab?: 'douban' | 'bangumi'
  /** 标记或取消成功后回报新状态，供当前页面即时更新列表 */
  onChanged?: (status: DoubanStatus | 'none', id?: string) => void
  /** Bangumi 标记成功后回报新状态 */
  onBangumiChanged?: (status: BangumiStatus, id?: number) => void
}

export interface DoubanMarkExtra {
  label: string
  danger?: boolean
  /** 置顶到菜单最上面（标题下方第一行） */
  pinTop?: boolean
  onClick: () => void
}

type MenuTab = 'douban' | 'bangumi'

interface BangumiMenuState {
  loading: boolean
  saving: boolean
  error: string
  status: BangumiStatus | 'none'
  id?: number
}

interface Point {
  x: number
  y: number
}

interface OpenMenu {
  anchor: Point
  at: number
  card: DoubanMarkCard
  onChanged?: (status: DoubanStatus | 'none', id?: string) => void
  onBangumiChanged?: (status: BangumiStatus, id?: number) => void
  extras: DoubanMarkExtra[]
  tab: MenuTab
  loading: boolean
  saving: boolean
  /** 正在提交的那个选项，用来在按钮上显示转圈 */
  savingKey?: DoubanStatus | 'none'
  error: string
  needLogin: boolean
  status: DoubanStatus | 'none'
  id?: string
  bangumi: BangumiMenuState
}

interface Api {
  openMenu: (card: DoubanMarkCard, pos: Point, extras?: DoubanMarkExtra[]) => void
}

const Ctx = createContext<Api | null>(null)

export function useDoubanMark(): Api {
  const ctx = useContext(Ctx)
  if (!ctx) return { openMenu: () => undefined }
  return ctx
}

const OPTIONS: { key: DoubanStatus; label: string }[] = [
  { key: 'mark', label: '想看' },
  { key: 'doing', label: '在看' },
  { key: 'done', label: '看过' }
]

const BG_OPTIONS: { key: BangumiStatus; label: string }[] = [
  { key: 'want', label: '想看' },
  { key: 'doing', label: '在看' },
  { key: 'done', label: '看过' },
  { key: 'hold', label: '搁置' },
  { key: 'drop', label: '抛弃' }
]

const EMPTY_BANGUMI: BangumiMenuState = {
  loading: true,
  saving: false,
  error: '',
  status: 'none'
}

const LONG_PRESS_MS = 480
const MOVE_SLOP = 10

export interface LongPressHandlers {
  onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void
  onPointerMove: (e: ReactPointerEvent<HTMLElement>) => void
  onPointerUp: (e: ReactPointerEvent<HTMLElement>) => void
  onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => void
  onPointerLeave: (e: ReactPointerEvent<HTMLElement>) => void
  onContextMenu: (e: ReactMouseEvent<HTMLElement>) => void
  onClickCapture: (e: ReactMouseEvent<HTMLElement>) => void
  onDragStart: (e: ReactDragEvent<HTMLElement>) => void
}

/**
 * 触屏长按卡片（约 0.5 秒）弹出标记菜单。
 * - 不拦截 pointerdown，所以列表正常上下/左右滑动不受影响；
 * - 手指移动超过 10px 视为滚动/滑卡，立即取消计时；
 * - 触发后吞掉松手时浏览器补发的那一次 click，避免顺带跳进详情页。
 */
export function useLongPress(card: DoubanMarkCard | null, extras: DoubanMarkExtra[] = []): LongPressHandlers {
  const { openMenu } = useDoubanMark()
  const cardRef = useRef<DoubanMarkCard | null>(card)
  cardRef.current = card
  const extrasRef = useRef<DoubanMarkExtra[]>(extras)
  extrasRef.current = extras
  const timerRef = useRef<number | null>(null)
  const startRef = useRef<{ id: number; x: number; y: number } | null>(null)
  const firedRef = useRef(false)
  const pointerTypeRef = useRef('')

  const clearTimer = useCallback((): void => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  useEffect(() => () => clearTimer(), [clearTimer])

  const onPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLElement>): void => {
      // 新一次按下说明上一轮长按已经结束，清掉吞点击标记，避免长按菜单关闭后第一次点击被吞。
      firedRef.current = false
      pointerTypeRef.current = e.pointerType || ''
      if (e.pointerType === 'mouse') return
      if (e.isPrimary === false) return
      const current = cardRef.current
      if (!current) return
      clearTimer()
      startRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null
        const start = startRef.current
        const cur = cardRef.current
        if (!start || !cur) return
        firedRef.current = true
        try {
          ;(navigator as Navigator & { vibrate?: (p: number | number[]) => boolean }).vibrate?.(10)
        } catch {
          /* 不支持震动就忽略 */
        }
        openMenu(cur, { x: start.x, y: start.y }, extrasRef.current)
      }, LONG_PRESS_MS)
    },
    [clearTimer, openMenu]
  )

  const cancel = useCallback((): void => {
    clearTimer()
    startRef.current = null
  }, [clearTimer])

  const onPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLElement>): void => {
      const s = startRef.current
      if (!s || s.id !== e.pointerId) return
      if (Math.hypot(e.clientX - s.x, e.clientY - s.y) > MOVE_SLOP) cancel()
    },
    [cancel]
  )

  const onPointerUp = useCallback((): void => cancel(), [cancel])
  const onPointerCancel = useCallback((): void => cancel(), [cancel])
  const onPointerLeave = useCallback((): void => cancel(), [cancel])

  const onContextMenu = useCallback(
    (e: ReactMouseEvent<HTMLElement>): void => {
      e.preventDefault()
      e.stopPropagation()
      const cur = cardRef.current
      if (!cur) return
      if (pointerTypeRef.current === 'mouse') {
        // 鼠标右键：和电脑端一样在光标处打开
        openMenu(cur, { x: e.clientX, y: e.clientY }, extrasRef.current)
        return
      }
      // 部分安卓 WebView 会在长按到时间时自己派发 contextmenu；
      // 如果计时器还没来得及触发，就在这里补开，并阻止系统原生菜单。
      if (firedRef.current) return
      clearTimer()
      const start = startRef.current
      startRef.current = null
      firedRef.current = true
      openMenu(cur, { x: start?.x ?? e.clientX, y: start?.y ?? e.clientY }, extrasRef.current)
    },
    [clearTimer, openMenu]
  )

  const onClickCapture = useCallback((e: ReactMouseEvent<HTMLElement>): void => {
    if (!firedRef.current) return
    firedRef.current = false
    e.preventDefault()
    e.stopPropagation()
    e.nativeEvent.stopImmediatePropagation?.()
  }, [])

  const onDragStart = useCallback((e: ReactDragEvent<HTMLElement>): void => {
    e.preventDefault()
  }, [])

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onPointerLeave,
    onContextMenu,
    onClickCapture,
    onDragStart
  }
}

export function DoubanMarkProvider({ children }: { children: ReactNode }): JSX.Element {
  const navigate = useNavigate()
  const [menu, setMenu] = useState<OpenMenu | null>(null)
  const seq = useRef(0)

  const openMenu = useCallback(
    (card: DoubanMarkCard, pos: Point, extras: DoubanMarkExtra[] = []): void => {
      const token = ++seq.current
      const { onChanged, onBangumiChanged, defaultTab, ...cardFields } = card
      const ref: DoubanMarkCard = {
        name: String(cardFields.name ?? '').trim(),
        year: cardFields.year ?? '',
        sub: cardFields.sub ?? '',
        doubanId: cardFields.doubanId,
        bangumiId: cardFields.bangumiId
      }
      if (!ref.name) return
      setMenu({
        anchor: pos,
        at: Date.now(),
        card: ref,
        onChanged,
        onBangumiChanged,
        extras,
        tab: defaultTab ?? 'douban',
        loading: true,
        saving: false,
        error: '',
        needLogin: false,
        status: 'none',
        bangumi: { ...EMPTY_BANGUMI }
      })
      void window.api
        .doubanCardStatus(ref)
        .then((r) => {
          if (seq.current !== token) return
          setMenu((m) => {
            if (!m) return m
            return {
              ...m,
              loading: false,
              status: r.ok ? r.status : 'none',
              id: r.id,
              error: r.ok ? '' : r.error || '',
              needLogin: Boolean(r.needLogin)
            }
          })
        })
        .catch(() => {
          if (seq.current !== token) return
          setMenu((m) => (m ? { ...m, loading: false, error: '读取豆瓣状态失败', needLogin: false } : m))
        })
      void window.api.bangumi
        .cardStatus(ref)
        .then((r) => {
          if (seq.current !== token) return
          setMenu((m) => {
            if (!m) return m
            return {
              ...m,
              bangumi: {
                ...m.bangumi,
                loading: false,
                status: r.ok ? r.status : 'none',
                id: r.id,
                error: r.ok ? '' : r.error || ''
              }
            }
          })
        })
        .catch(() => {
          if (seq.current !== token) return
          setMenu((m) =>
            m
              ? {
                  ...m,
                  bangumi: { ...m.bangumi, loading: false, error: '读取 Bangumi 状态失败' }
                }
              : m
          )
        })
    },
    []
  )

  // 点空白 / 滚动 / Esc / 返回键 / 窗口失焦都收起
  useEffect(() => {
    if (!menu) return
    const onClose = (): void => setMenu(null)
    const onWindowDown = (e: PointerEvent): void => {
      // 菜单自身的 pointerdown 不关，交给选项/遮罩处理
      const el = e.target as Element | null
      if (el && typeof el.closest === 'function' && el.closest('.dcm-menu')) return
      onClose()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    const onBack = (e: Event): void => {
      e.preventDefault()
      onClose()
    }
    window.addEventListener('pointerdown', onWindowDown)
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', onClose)
    window.addEventListener('blur', onClose)
    window.addEventListener('mx:back', onBack)
    document.addEventListener('scroll', onClose, true)
    return () => {
      window.removeEventListener('pointerdown', onWindowDown)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onClose)
      window.removeEventListener('blur', onClose)
      window.removeEventListener('mx:back', onBack)
      document.removeEventListener('scroll', onClose, true)
    }
  }, [menu])

  const choose = async (key: DoubanStatus): Promise<void> => {
    if (!menu || menu.saving || menu.loading) return
    // 刚弹出就让手指松开/误触，不立刻当作选择
    if (Date.now() - menu.at < 240) return
    const chosen: DoubanStatus | 'none' = menu.status === key ? 'none' : key
    setMenu((m) => (m ? { ...m, saving: true, savingKey: chosen, error: '' } : m))
    try {
      const r = await window.api.doubanCardMark(menu.card, chosen)
      if (!r.ok) {
        setMenu((m) =>
          m
            ? {
                ...m,
                saving: false,
                savingKey: undefined,
                error: r.error || '同步豆瓣失败',
                needLogin: Boolean(r.needLogin),
                status: m.status
              }
            : m
        )
        return
      }
      if (chosen === 'none') {
        toast('已取消豆瓣标记')
      } else {
        const label = OPTIONS.find((o) => o.key === chosen)?.label || ''
        toast(`已标为豆瓣「${label}」`)
      }
      menu.onChanged?.(chosen, r.id ?? menu.id)
      setMenu(null)
    } catch {
      setMenu((m) => (m ? { ...m, saving: false, savingKey: undefined, error: '同步豆瓣失败，请稍后再试' } : m))
    }
  }

  const chooseBangumi = async (key: BangumiStatus): Promise<void> => {
    if (!menu || menu.bangumi.saving || menu.bangumi.loading) return
    if (Date.now() - menu.at < 240) return
    if (menu.bangumi.status === key) {
      toast(`当前已是 Bangumi「${BG_OPTIONS.find((o) => o.key === key)?.label || ''}」`)
      return
    }
    const prev = menu.bangumi.status
    const prevId = menu.bangumi.id
    const card = menu.card
    const onBangumiChanged = menu.onBangumiChanged
    // 先本地切状态并收起菜单，不等 Bangumi 写回接口（含节流等待）返回
    onBangumiChanged?.(key, prevId)
    setMenu(null)
    try {
      const r = await window.api.bangumi.cardMark(card, key)
      if (!r.ok) {
        if (prev !== 'none') onBangumiChanged?.(prev, r.id ?? prevId)
        toast(r.error || '同步 Bangumi 失败')
        return
      }
      const label = BG_OPTIONS.find((o) => o.key === key)?.label || ''
      if (r.error) toast(r.error)
      else toast(`已标为 Bangumi「${label}」`)
    } catch {
      if (prev !== 'none') onBangumiChanged?.(prev, prevId)
      toast('同步 Bangumi 失败，请稍后再试')
    }
  }

  const api = useMemo<Api>(() => ({ openMenu }), [openMenu])

  const width = 214
  const pinnedExtras = menu ? menu.extras.filter((ex) => ex.pinTop) : []
  const bottomExtras = menu ? menu.extras.filter((ex) => !ex.pinTop) : []
  const extraH = menu && menu.extras.length ? menu.extras.length * 38 + 10 : 0
  const bodyH = !menu
    ? 0
    : menu.tab === 'douban'
      ? menu.loading
        ? 86
        : menu.needLogin
          ? 110
          : 176
      : menu.bangumi.loading
        ? 86
        : 5 * 38 + 58
  const height = menu ? 76 + bodyH + extraH : 0
  const vw = typeof window === 'undefined' ? 0 : window.innerWidth
  const vh = typeof window === 'undefined' ? 0 : window.innerHeight
  const left = menu ? Math.max(8, Math.min(menu.anchor.x - width / 2, vw - width - 8)) : 0
  const above = menu ? menu.anchor.y - height - 24 : 0
  const below = menu ? menu.anchor.y + 28 : 0
  const top = menu ? (above >= 8 ? above : Math.max(8, Math.min(below, vh - height - 8))) : 0

  return (
    <Ctx.Provider value={api}>
      {children}
      {menu
        ? createPortal(
            <>
              <div
                className="dcm-mask"
                onPointerDown={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  if (Date.now() - menu.at > 240) setMenu(null)
                }}
              />
              <div
                className="ctx-menu dcm-menu"
                style={{ left, top, width, maxHeight: 'calc(100vh - 16px)', overflowY: 'auto' }}
                role="menu"
                aria-label={`标记：${menu.card.name}`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                onContextMenu={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                }}
              >
                <div className="dcm-title" title={menu.card.name}>
                  {menu.card.name}
                </div>
                {pinnedExtras.length ? (
                  <div className="dcm-extras dcm-extras-top">
                    {pinnedExtras.map((ex) => (
                      <button
                        key={ex.label}
                        type="button"
                        className={`ctx-item${ex.danger ? ' danger' : ''}`}
                        disabled={menu.saving || menu.bangumi.saving}
                        onClick={() => {
                          if (!menu || Date.now() - menu.at < 240) return
                          setMenu(null)
                          ex.onClick()
                        }}
                      >
                        {ex.label}
                      </button>
                    ))}
                  </div>
                ) : null}
                <div className="dcm-tabs" role="tablist" aria-label="标记来源">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={menu.tab === 'douban'}
                    className={menu.tab === 'douban' ? 'on' : ''}
                    onClick={() => setMenu((m) => (m ? { ...m, tab: 'douban' } : m))}
                  >
                    豆瓣
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={menu.tab === 'bangumi'}
                    className={menu.tab === 'bangumi' ? 'on' : ''}
                    onClick={() => setMenu((m) => (m ? { ...m, tab: 'bangumi' } : m))}
                  >
                    Bangumi
                  </button>
                </div>
                {menu.tab === 'douban' ? (
                  menu.loading ? (
                    <div className="dcm-note">
                      <span className="spin" /> 正在读取豆瓣状态…
                    </div>
                  ) : menu.needLogin ? (
                    <>
                      <button
                        type="button"
                        className="ctx-item dcm-login"
                        onClick={() => {
                          setMenu(null)
                          navigate('/douban')
                        }}
                      >
                        还没登录豆瓣，去登录
                      </button>
                      {menu.error ? <div className="dcm-note is-error">{menu.error}</div> : null}
                    </>
                  ) : (
                    <>
                      {OPTIONS.map((o) => {
                        const on = menu.status === o.key
                        return (
                          <button
                            key={o.key}
                            type="button"
                            role="menuitemradio"
                            aria-checked={on}
                            className={`ctx-item dcm-item${on ? ' active' : ''}`}
                            disabled={menu.saving}
                            title={on ? `再点一次取消「${o.label}」` : `标为豆瓣「${o.label}」`}
                            onClick={() => void choose(o.key)}
                          >
                            <span className="dcm-dot" aria-hidden>
                              {on ? '✓' : ''}
                            </span>
                            <span>{o.label}</span>
                            {menu.saving &&
                            (menu.savingKey === o.key || (menu.savingKey === 'none' && menu.status === o.key)) ? (
                              <span className="dcm-spin spin" />
                            ) : null}
                          </button>
                        )
                      })}
                      <div className={`dcm-note${menu.error ? ' is-error' : ''}`}>
                        {menu.error || (menu.status !== 'none' ? '再点一次已选中的可取消标记' : '长按卡片随时改豆瓣标记')}
                      </div>
                    </>
                  )
                ) : menu.bangumi.loading ? (
                  <div className="dcm-note">
                    <span className="spin" /> 正在读取 Bangumi 状态…
                  </div>
                ) : (
                  <>
                    {BG_OPTIONS.map((o) => {
                      const on = menu.bangumi.status === o.key
                      return (
                        <button
                          key={o.key}
                          type="button"
                          role="menuitemradio"
                          aria-checked={on}
                          className={`ctx-item dcm-item${on ? ' active' : ''}`}
                          disabled={menu.bangumi.saving}
                          title={on ? `当前已是 Bangumi「${o.label}」` : `标为 Bangumi「${o.label}」`}
                          onClick={() => void chooseBangumi(o.key)}
                        >
                          <span className="dcm-dot" aria-hidden>
                            {on ? '✓' : ''}
                          </span>
                          <span>{o.label}</span>
                          {menu.bangumi.saving && menu.bangumi.status === o.key ? (
                            <span className="dcm-spin spin" />
                          ) : null}
                        </button>
                      )
                    })}
                    <div className={`dcm-note${menu.bangumi.error ? ' is-error' : ''}`}>
                      {menu.bangumi.error ||
                        (menu.bangumi.status !== 'none'
                          ? '点其他状态可修改；Bangumi 动画追番记录'
                          : '标为 Bangumi 追番状态，开启自动同步后会写回账号')}
                    </div>
                  </>
                )}
                {bottomExtras.length ? (
                  <div className="dcm-extras">
                    {bottomExtras.map((ex) => (
                      <button
                        key={ex.label}
                        type="button"
                        className={`ctx-item${ex.danger ? ' danger' : ''}`}
                        disabled={menu.saving || menu.bangumi.saving}
                        onClick={() => {
                          if (!menu || Date.now() - menu.at < 240) return
                          setMenu(null)
                          ex.onClick()
                        }}
                      >
                        {ex.label}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            </>,
            document.body
          )
        : null}
    </Ctx.Provider>
  )
}