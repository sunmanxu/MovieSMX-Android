import { useEffect, useRef } from 'react'
import { inSystemGestureZone } from '@/lib/gestures'

interface Opts {
  /** x：左滑关闭（抽屉）；y：下滑关闭（底部浮层） */
  axis?: 'x' | 'y'
  /** 松手时的判定距离，默认 70 */
  dist?: number
  /** 抢过手势之后再锁方向，默认 10 */
  lock?: number
  /** 手指落在这些选择器里时不接管（横滑列表、滑杆等） */
  ignore?: string
  /** 手势只从这个小把手开始（底部浮层的标题条），不给滚动内容抢 */
  handle?: React.RefObject<HTMLElement | null>
  /** 关闭前先滑出去再卸载（条件渲染的浮层用），false 时交给 CSS 过渡 */
  animateOut?: boolean
  /** 浮层是不是挂着的；条件渲染的元素挂载后要重绑一次 */
  active?: boolean
}

const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'

/**
 * 浮层手势关闭。
 *
 * 抽屉：按住往左拖，跟着手指走（关掉过渡），松手位移够大就收起、不够就弹回。
 * 底部浮层：下滑同理，只看标题条那一小条，避免跟里面的滚动 / 滑杆打架。
 * 判定同时看距离和速度，快甩一下不用拖到底也能关。
 *
 * 直接改元素的 transform/style，不走 state —— 每帧 setState 在 WebView 里会掉帧。
 */
export function useSwipeDismiss(
  ref: React.RefObject<HTMLElement | null>,
  onClose: () => void,
  opts: Opts = {}
): void {
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useEffect(() => {
    if (opts.active === false) return
    const el = ref.current
    if (!el) return
    const handleEl = opts.handle?.current ?? el

    const axis = opts.axis ?? 'x'
    const dist = opts.dist ?? 70
    const lock = opts.lock ?? 10
    const ignore = opts.ignore ?? 'input, textarea, .switch, .art-progress'

    let sx = 0
    let sy = 0
    let st = 0
    let delta = 0
    let phase: 'idle' | 'maybe' | 'drag' = 'idle'
    let lastX = 0
    let lastY = 0

    const sign = axis === 'x' ? -1 : 1
    const scrimOf = (): HTMLElement | null =>
      el.parentElement?.querySelector<HTMLElement>('.drawer-scrim') ?? null

    const write = (d: number): void => {
      el.style.transition = 'none'
      el.style.transform =
        axis === 'x' ? `translateX(${Math.min(0, d)}px)` : `translateY(${Math.max(0, d)}px)`
      const scrim = scrimOf()
      if (scrim) scrim.style.opacity = String(Math.max(0, 1 + d / 320))
    }

    const reset = (): void => {
      el.style.transition = ''
      el.style.transform = ''
      const scrim = scrimOf()
      if (scrim) scrim.style.opacity = ''
    }

    const onStart = (e: TouchEvent): void => {
      if (e.touches.length !== 1) return
      const t = e.touches[0]
      const target = e.target as HTMLElement | null
      if (target?.closest(ignore)) return
      if (inSystemGestureZone(t.clientX, t.clientY)) return
      sx = t.clientX
      sy = t.clientY
      lastX = sx
      lastY = sy
      st = e.timeStamp
      delta = 0
      phase = 'maybe'
    }

    const onMove = (e: TouchEvent): void => {
      if (phase === 'idle') return
      const t = e.touches[0]
      if (!t) return
      const dx = t.clientX - sx
      const dy = t.clientY - sy

      if (phase === 'maybe') {
        const main = axis === 'x' ? Math.abs(dx) : Math.abs(dy)
        const cross = axis === 'x' ? Math.abs(dy) : Math.abs(dx)
        if (main < lock) return
        // 方向不对（竖着滚列表 / 横着划 chip）就彻底放手
        if (main <= cross) {
          phase = 'idle'
          return
        }
        phase = 'drag'
        el.style.willChange = 'transform'
      }

      const d = axis === 'x' ? dx : dy
      // 只允许朝关闭方向拖，反方向留一点阻尼
      delta = d * sign >= 0 ? d : d * 0.18
      write(delta)
      lastX = t.clientX
      lastY = t.clientY
      if (e.cancelable) e.preventDefault()
    }

    const onEnd = (e: TouchEvent): void => {
      if (phase !== 'drag') {
        phase = 'idle'
        return
      }
      const dt = Math.max(1, e.timeStamp - st)
      const moved = axis === 'x' ? sx - lastX : lastY - sy
      const speed = moved / dt // px/ms，朝关闭方向为正
      const far = axis === 'x' ? -delta : delta
      const shouldClose = far > dist || (far > 24 && speed > 0.5)

      phase = 'idle'
      el.style.willChange = ''
      if (shouldClose) {
        if (opts.animateOut) {
          el.style.transition = `transform 180ms ${EASE}`
          el.style.transform = axis === 'x' ? 'translateX(-102%)' : 'translateY(102%)'
          window.setTimeout(() => {
            reset()
            closeRef.current()
          }, 170)
        } else {
          // 交给 CSS 的收起过渡：清掉内联样式，父级把 is-open 摘掉
          reset()
          closeRef.current()
        }
      } else {
        el.style.transition = `transform 220ms ${EASE}`
        el.style.transform = axis === 'x' ? 'translateX(0)' : 'translateY(0)'
        window.setTimeout(() => {
          el.style.transition = ''
          el.style.transform = ''
          const scrim = scrimOf()
          if (scrim) scrim.style.opacity = ''
        }, 240)
      }
    }

    handleEl.addEventListener('touchstart', onStart, { passive: true })
    handleEl.addEventListener('touchmove', onMove, { passive: false })
    handleEl.addEventListener('touchend', onEnd)
    handleEl.addEventListener('touchcancel', onEnd)
    return () => {
      handleEl.removeEventListener('touchstart', onStart)
      handleEl.removeEventListener('touchmove', onMove)
      handleEl.removeEventListener('touchend', onEnd)
      handleEl.removeEventListener('touchcancel', onEnd)
    }
  }, [ref, opts.axis, opts.dist, opts.lock, opts.ignore, opts.handle, opts.animateOut, opts.active])
}
