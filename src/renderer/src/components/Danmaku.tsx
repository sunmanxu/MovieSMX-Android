import { useEffect, useRef, type CSSProperties } from 'react'
import type Artplayer from 'artplayer'
import type { DanmakuItem } from '@shared/types'
import { dmArea, dmTopPct } from '@/lib/danmaku'

interface Props {
  art: Artplayer | null
  items: DanmakuItem[]
  enabled: boolean
  opacity: number
  /** 显示区域：占画面高度的比例，0.1~1 */
  area: number
  /** 起始位置：顶边离画面顶部的百分比（0~40） */
  top?: number
  /** 字号 px */
  fontSize: number
  /** 行间距倍数 */
  lineGap: number
  /** 滚动速度 px / 秒，越大越快 */
  speed: number
  /** 防重叠：一条轨道的上一条尾巴进了画面才接新的，不去糊成一坨 */
  noOverlap: boolean
  /** 同屏最多多少条（0 = 不限） */
  maxOnScreen?: number
  /** 顶部实时信息可见时，竖屏下把弹幕层压到信息条下方，避免弹幕从信息条里穿过 */
  avoidStats?: boolean
}

interface Live {
  el: HTMLSpanElement
  /** 当前左缘 x（px，相对弹幕层） */
  x: number
  /** 宽度 */
  w: number
  lane: number
}

/** 没抢到轨道先挂起；挂太久就跟画面脱节了，直接丢 */
const PENDING_TTL = 4000
const PENDING_MAX = 80
/** 首尾之间留一点缝，贴着边也算糊在一起 */
const MIN_GAP = 30

/**
 * 弹幕层。
 *
 * 位置自己算、位置自己推（rAF 驱动 transform），不用 CSS animation，
 * 这样「每条弹幕此刻在哪儿、尾巴到没到边界」都是可读的真值，
 * 排轨道不用靠估算时长，不会出现「全屏只剩一条」或者「一堆糊在同一行」。
 *
 * 不重叠的判定：同一轨道里最靠右那条的尾巴离开了右边界（留 MIN_GAP），
 * 新的一条才从右边进场。所有弹幕速度一致，进场后间距恒定，不会追尾。
 * 轨道全占着就把这条挂起，等空出来再放（最多等 4 秒）。
 */
export function Danmaku({
  art,
  items,
  enabled,
  opacity,
  area,
  top = 8,
  fontSize,
  lineGap,
  speed,
  noOverlap,
  maxOnScreen = 0,
  avoidStats = false
}: Props): JSX.Element {
  const layerRef = useRef<HTMLDivElement>(null)
  const ptrRef = useRef(0)
  const liveRef = useRef<Live[]>([])
  const pendingRef = useRef<{ item: DanmakuItem; at: number }[]>([])

  // 换集/换片：从头开始
  useEffect(() => {
    ptrRef.current = 0
    liveRef.current = []
    pendingRef.current = []
    layerRef.current?.replaceChildren()
  }, [items])

  useEffect(() => {
    const layer = layerRef.current
    if (!layer) return
    layer.replaceChildren()
    liveRef.current = []
    pendingRef.current = []
    ptrRef.current = 0
    if (!art || !enabled || items.length === 0) return

    const laneH = Math.max(14, Math.round(fontSize * lineGap))
    const spd = Math.max(40, speed)
    /** 每条轨道上一次被用到的时刻，挑轨道时优先最久没用过的 */
    const laneUse: number[] = []
    let raf = 0
    let alive = true
    let lastTs = performance.now()
    let prevT = -1

    const clearAll = (): void => {
      layer.replaceChildren()
      liveRef.current = []
      pendingRef.current = []
      laneUse.length = 0
    }

    /** 弹幕层的实际高度；百分比高度万一没解析出来就按播放器高度兜一下 */
    const availH = (): number => {
      const h = layer.getBoundingClientRect().height
      if (h > 0) return h
      const ph = layer.parentElement?.getBoundingClientRect().height ?? 0
      return ph > 0 ? ph * Math.max(0.25, Math.min(1, area)) : 0
    }

    const laneCount = (): number => {
      const h = availH()
      const n = Math.floor(h / laneH)
      // 别硬塞：区域小（横屏 + 显示区域调到 10%）时就按实际能放几条来，
      // 否则第 3 条轨道整条落在层外，被 overflow 裁掉，看着像丢弹幕
      return Math.max(1, n)
    }

    /** 某条轨道上最靠右的那条弹幕的尾巴位置；空轨道返回 -Infinity */
    const laneTail = (lane: number): number => {
      let tail = -Infinity
      for (const l of liveRef.current) {
        if (l.lane !== lane) continue
        const r = l.x + l.w
        if (r > tail) tail = r
      }
      return tail
    }

    /** 挑轨道：能接的里面挑最久没用过的，让弹幕摊开而不是全挤在前几条 */
    const pickLane = (): number => {
      const n = laneCount()
      const cw = layer.clientWidth
      let best = -1
      let bestUse = Infinity
      let tightLane = 0
      let tightTail = Infinity
      for (let i = 0; i < n; i++) {
        const tail = laneTail(i)
        const use = laneUse[i] ?? 0
        if (tail <= cw - MIN_GAP && use < bestUse) {
          bestUse = use
          best = i
        }
        if (tail < tightTail) {
          tightTail = tail
          tightLane = i
        }
      }
      if (best >= 0) {
        laneUse[best] = performance.now()
        return best
      }
      return noOverlap ? -1 : tightLane
    }

    const spawn = (item: DanmakuItem): boolean => {
      if (maxOnScreen > 0 && liveRef.current.length >= maxOnScreen) return false
      const el = document.createElement('span')
      el.className = 'dm-item'
      el.textContent = item.text
      el.style.fontSize = `${fontSize}px`
      if (item.color) el.style.color = item.color
      // 先藏起来量宽度，抢不到轨道时不会闪一下
      el.style.visibility = 'hidden'
      layer.appendChild(el)

      const w = el.offsetWidth
      if (w <= 0) {
        el.remove()
        return false
      }

      const lane = pickLane()
      if (lane < 0) {
        el.remove()
        return false
      }

      const x = layer.clientWidth + 2
      el.style.top = `${lane * laneH}px`
      el.style.transform = `translate3d(${x}px, 0, 0)`
      el.style.visibility = ''
      liveRef.current.push({ el, x, w, lane })
      return true
    }

    const advance = (dt: number): void => {
      const next: Live[] = []
      for (const l of liveRef.current) {
        l.x -= spd * dt
        if (l.x + l.w < -8) {
          l.el.remove()
          continue
        }
        l.el.style.transform = `translate3d(${l.x}px, 0, 0)`
        next.push(l)
      }
      liveRef.current = next
    }

    const seekIndex = (t: number): number => {
      let lo = 0
      let hi = items.length - 1
      let res = items.length
      while (lo <= hi) {
        const mid = (lo + hi) >> 1
        if (items[mid].time >= t) {
          res = mid
          hi = mid - 1
        } else lo = mid + 1
      }
      return res
    }

    const tick = (ts: number): void => {
      if (!alive) return
      const dt = Math.min(0.12, Math.max(0, (ts - lastTs) / 1000))
      lastTs = ts

      const v = art.video
      const playing = !v.paused && !v.ended
      const t = v.currentTime

      if (prevT < 0 || t < prevT - 1.5 || t > prevT + 3) {
        // 拖进度：清屏，从新位置往后接
        ptrRef.current = seekIndex(t)
        clearAll()
      } else if (playing) {
        let budget = 3
        while (ptrRef.current < items.length && items[ptrRef.current].time <= t && budget > 0) {
          const item = items[ptrRef.current]
          ptrRef.current++
          if (item.time < t - 1.2) continue // 太旧的不补，避免一进来糊屏
          if (!spawn(item)) {
            if (pendingRef.current.length < PENDING_MAX) {
              pendingRef.current.push({ item, at: ts })
            }
            continue
          }
          budget--
        }
        // 轨道空出来了，把挂起的往外放（保持先后顺序）
        while (pendingRef.current.length > 0 && budget > 0) {
          const head = pendingRef.current[0]
          if (ts - head.at > PENDING_TTL) {
            pendingRef.current.shift()
            continue
          }
          if (!spawn(head.item)) break
          pendingRef.current.shift()
          budget--
        }
      }

      if (playing) advance(dt)

      // 排查用：轨道数 / 屏上条数 / 挂起条数
      layer.dataset.stat = `${laneCount()}|${liveRef.current.length}|${pendingRef.current.length}`

      prevT = t
      raf = requestAnimationFrame(tick)
    }

    raf = requestAnimationFrame(tick)
    return () => {
      alive = false
      cancelAnimationFrame(raf)
      clearAll()
    }
  }, [art, items, enabled, fontSize, lineGap, speed, noOverlap, area, maxOnScreen])

  return (
    <div
      ref={layerRef}
      className={`dm-layer${avoidStats ? ' dm-avoid-stats' : ''}`}
      style={
        {
          opacity,
          '--dm-top': `${dmTopPct(top)}%`,
          top: `${dmTopPct(top)}%`,
          height: `${dmArea(area) * 74}%`
        } as CSSProperties
      }
      // 留个口子给排查用：on:条数 = 正在放，off:条数 = 没开或没取到
      data-dm={`${enabled ? 'on' : 'off'}:${items.length}`}
      aria-hidden
    />
  )
}

