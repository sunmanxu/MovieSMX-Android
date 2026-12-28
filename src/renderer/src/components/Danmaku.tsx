import { useEffect, useRef, useState, type CSSProperties } from 'react'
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
  /** 同屏最多多少条（0 = 默认 80，最高 80） */
  maxOnScreen?: number
  /** 顶部实时信息可见时，竖屏下把弹幕层压到信息条下方，避免弹幕从信息条里穿过 */
  avoidStats?: boolean
  /** 弹幕时间偏移秒数：正数=整体延后，负数=整体提前；匹配时间 = video.currentTime - delay */
  delay?: number
}

interface Live {
  text: string
  color: string
  /** 当前左缘 x（px，相对弹幕层） */
  x: number
  /** 宽度 */
  w: number
  lane: number
}

/** 视频实际画面区域（去掉竖屏上下黑边、超宽屏左右黑边），坐标为相对弹幕父容器 */
interface VideoBox {
  left: number
  top: number
  width: number
  height: number
  /** 实时信息条底边（相对父容器），0 表示当前没有信息条要避让 */
  statsBottom: number
}

/** 没抢到轨道先挂起；挂太久就跟画面脱节了，直接丢 */
const PENDING_TTL = 4000
const PENDING_MAX = 80
/** 同屏弹幕硬上限：Canvas 下也限制填充量，避免极端弹幕雨拖慢播放器 */
const MAX_ON_SCREEN_CAP = 80
/** 首尾之间留一点缝，贴着边也算糊在一起 */
const MIN_GAP = 30
/** 弹幕约 30fps 绘制，和视频帧率接近，省掉一半空转 */
const FRAME_MS = 1000 / 30
/** 高分屏最多按 2 倍建画布，手机/平板 3x DPR 不额外增加三倍填充成本 */
const MAX_DPR = 2

/**
 * 弹幕层（单层 Canvas）。
 *
 * 只用一块 canvas 绘制所有弹幕，不再为每条弹幕创建/销毁 DOM span，也不开
 * 每个元素一个 will-change 合成层。位置、轨道、防重叠仍由这里自己算：
 * 同轨上一条尾巴离开右边 MIN_GAP 后才让下一条从右侧进场；轨道全占时挂起最多 4 秒。
 * 位置按设备像素取整绘制，去掉亚像素位移造成的抖动；暂停/空画面不重绘。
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
  avoidStats = false,
  delay = 0
}: Props): JSX.Element {
  const layerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const ptrRef = useRef(0)
  const liveRef = useRef<Live[]>([])
  const pendingRef = useRef<{ item: DanmakuItem; at: number }[]>([])
  const [videoBox, setVideoBox] = useState<VideoBox | null>(null)

  // 换集/换片：从头开始
  useEffect(() => {
    ptrRef.current = 0
    liveRef.current = []
    pendingRef.current = []
  }, [items])

  /**
   * 弹幕层只覆盖视频真正出画的区域：
   * 手机竖屏 16:9 片源上下有大黑边、超宽屏横屏左右有黑边，
   * 如果仍按整个 player-page 算百分比，弹幕会飘到黑边上甚至完全离开画面。
   * 这里按 videoWidth/videoHeight 与 object-fit: contain 算出实际画面矩形，旋转/换源时重算。
   */
  useEffect(() => {
    const layer = layerRef.current
    const parent = layer?.parentElement
    const video = art?.video as HTMLVideoElement | undefined
    if (!layer || !parent || !video) {
      setVideoBox(null)
      return
    }
    let alive = true
    const measure = (): void => {
      if (!alive) return
      const pr = parent.getBoundingClientRect()
      const vr = video.getBoundingClientRect()
      const vw = video.videoWidth
      const vh = video.videoHeight
      if (!vw || !vh || vr.width <= 0 || vr.height <= 0) return
      const scale = Math.min(vr.width / vw, vr.height / vh)
      const width = Math.max(1, Math.round(vw * scale))
      const height = Math.max(1, Math.round(vh * scale))
      const left = Math.max(0, Math.round(vr.left + (vr.width - width) / 2 - pr.left))
      const top = Math.max(0, Math.round(vr.top + (vr.height - height) / 2 - pr.top))
      let statsBottom = 0
      if (avoidStats) {
        const st = document.querySelector('.player-stats')?.getBoundingClientRect()
        if (st && st.height > 0 && st.width > 0) statsBottom = Math.max(0, Math.round(st.bottom - pr.top))
      }
      setVideoBox((prev) => {
        if (
          prev &&
          prev.left === left &&
          prev.top === top &&
          prev.width === width &&
          prev.height === height &&
          prev.statsBottom === statsBottom
        ) {
          return prev
        }
        return { left, top, width, height, statsBottom }
      })
    }
    measure()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    ro?.observe(parent)
    ro?.observe(video)
    video.addEventListener('loadedmetadata', measure)
    video.addEventListener('resize', measure)
    window.addEventListener('resize', measure)
    window.addEventListener('orientationchange', measure)
    return () => {
      alive = false
      ro?.disconnect()
      video.removeEventListener('loadedmetadata', measure)
      video.removeEventListener('resize', measure)
      window.removeEventListener('resize', measure)
      window.removeEventListener('orientationchange', measure)
    }
  }, [art, avoidStats])

  useEffect(() => {
    const layer = layerRef.current
    const canvas = canvasRef.current
    if (!layer || !canvas) return
    const ctx = canvas.getContext('2d', { alpha: true })
    if (!ctx) return

    const maxLive = maxOnScreen > 0 ? Math.min(maxOnScreen, MAX_ON_SCREEN_CAP) : MAX_ON_SCREEN_CAP
    const clearCanvas = (): void => {
      ctx.save()
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      ctx.restore()
    }
    clearCanvas()
    liveRef.current = []
    pendingRef.current = []
    ptrRef.current = 0
    if (!art || !enabled || items.length === 0) return

    const laneH = Math.max(14, Math.round(fontSize * lineGap))
    const spd = Math.max(40, speed)
    const fontFamily = getComputedStyle(layer).fontFamily || 'sans-serif'
    const font = `600 ${fontSize}px ${fontFamily}`
    const strokeWidth = Math.max(2, Math.round(fontSize * 0.14))
    const fontSize0 = fontSize
    /** 每条轨道上一次被用到的时刻，挑轨道时优先最久没用过的 */
    const laneUse: number[] = []
    const measureCache = new Map<string, number>()
    let raf = 0
    let alive = true
    let lastPaintTs = 0
    let prevT = -1
    let cssW = 0
    let cssH = 0
    let dpr = 1
    let dirty = true

    const applyTextStyle = (): void => {
      ctx.font = font
      ctx.textBaseline = 'middle'
      ctx.textAlign = 'left'
      ctx.lineJoin = 'round'
      ctx.lineWidth = strokeWidth
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.82)'
    }

    const resize = (): void => {
      const rect = layer.getBoundingClientRect()
      const w = Math.max(1, Math.round(rect.width))
      const h = Math.max(1, Math.round(rect.height))
      const nextDpr = Math.min(MAX_DPR, Math.max(1, window.devicePixelRatio || 1))
      if (w === cssW && h === cssH && nextDpr === dpr) return
      cssW = w
      cssH = h
      dpr = nextDpr
      canvas.width = Math.max(1, Math.round(w * dpr))
      canvas.height = Math.max(1, Math.round(h * dpr))
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      applyTextStyle()
      dirty = true
    }

    resize()
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            if (alive) resize()
          })
        : null
    ro?.observe(layer)
    if (!ro) window.addEventListener('resize', resize)

    // 最后一条轨道只要「文字本身」放得下就算数，不再要求整份 lineGap 都塞进层里：
    // 否则手机横屏默认 68px 高、40px 行距会被算成只有 1 条轨道，后半截空间白浪费。
    const laneCount = (): number =>
      Math.max(1, Math.floor((cssH - fontSize * 1.12) / laneH) + 1)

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
      const cw = cssW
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

    const measure = (text: string): number => {
      const hit = measureCache.get(text)
      if (hit !== undefined) return hit
      ctx.font = font
      const w = Math.max(1, Math.ceil(ctx.measureText(text).width) + 2)
      if (measureCache.size > 2000) measureCache.clear()
      measureCache.set(text, w)
      return w
    }

    const spawn = (item: DanmakuItem): boolean => {
      if (liveRef.current.length >= maxLive) return false
      const w = measure(item.text)
      if (w <= 0) return false
      const lane = pickLane()
      if (lane < 0) return false
      const x = cssW + 2
      liveRef.current.push({ text: item.text, color: item.color || '#fff', x, w, lane })
      return true
    }

    const advance = (dt: number): void => {
      const next: Live[] = []
      let removed = false
      for (const l of liveRef.current) {
        l.x -= spd * dt
        if (l.x + l.w < -8) {
          removed = true
          continue
        }
        next.push(l)
      }
      liveRef.current = next
      if (removed) dirty = true
    }

    const draw = (): void => {
      // 先按设备像素清空，再用 DPR 变换在逻辑坐标里绘制
      ctx.save()
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      ctx.restore()
      if (liveRef.current.length === 0) return
      applyTextStyle()
      for (const l of liveRef.current) {
        const dx = Math.round(l.x * dpr) / dpr
        const dy = Math.round((l.lane * laneH + fontSize0 * 0.58) * dpr) / dpr
        ctx.fillStyle = l.color
        ctx.strokeText(l.text, dx, dy)
        ctx.fillText(l.text, dx, dy)
      }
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

    const clearAll = (): void => {
      liveRef.current = []
      pendingRef.current = []
      laneUse.length = 0
      clearCanvas()
      dirty = false
    }

    let lastStat = ''

    const tick = (ts: number): void => {
      if (!alive) return
      raf = requestAnimationFrame(tick)
      if (!lastPaintTs) lastPaintTs = ts - FRAME_MS
      if (ts - lastPaintTs < FRAME_MS - 1) return
      const dt = Math.min(0.12, Math.max(0, (ts - lastPaintTs) / 1000))
      lastPaintTs = ts

      const v = art.video
      const playing = !v.paused && !v.ended
      // 正数延后 / 负数提前：用「视频当前时间 - 偏移秒数」去匹配弹幕时间轴
      const t = v.currentTime - delay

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

      // 暂停且没有新变化时不重绘；空画面也不清空/重刷画布
      if (dirty || (playing && liveRef.current.length > 0)) {
        draw()
        dirty = false
      }

      // 排查用：轨道数 / 屏上条数 / 挂起条数（只在变化时写 DOM）
      const stat = `${laneCount()}|${liveRef.current.length}|${pendingRef.current.length}`
      if (stat !== lastStat) {
        lastStat = stat
        layer.dataset.stat = stat
      }

      prevT = t
    }

    raf = requestAnimationFrame(tick)
    return () => {
      alive = false
      cancelAnimationFrame(raf)
      ro?.disconnect()
      if (!ro) window.removeEventListener('resize', resize)
      clearCanvas()
    }
  }, [art, items, enabled, fontSize, lineGap, speed, noOverlap, area, maxOnScreen, delay])

  const topPct = dmTopPct(top)
  const areaRatio = dmArea(area) * 0.74
  let layerStyle: CSSProperties
  if (videoBox) {
    // 起始位置和显示区域都按“视频真实画面”高度算，而不是整个播放器容器；
    // 竖屏上下黑边、超宽屏左右黑边不会再出现弹幕。
    const wantedTop = videoBox.top + (videoBox.height * topPct) / 100
    const avoidTop = videoBox.statsBottom > 0 ? videoBox.statsBottom + 6 : 0
    const startAbs = Math.round(
      Math.min(videoBox.top + videoBox.height - 1, Math.max(videoBox.top, wantedTop, avoidTop))
    )
    const offset = Math.max(0, startAbs - videoBox.top)
    const avail = Math.max(1, videoBox.height - offset)
    const wantedH = Math.max(videoBox.height * areaRatio, fontSize + 8)
    layerStyle = {
      opacity,
      '--dm-top': `${topPct}%`,
      left: videoBox.left,
      right: 'auto',
      top: startAbs,
      width: videoBox.width,
      height: Math.max(1, Math.min(wantedH, avail))
    } as CSSProperties
  } else {
    layerStyle = {
      opacity,
      '--dm-top': `${topPct}%`,
      top: `${topPct}%`,
      // 1) 大字号遇到矮区域时至少留一行字的高度，避免上下被裁掉
      // 2) 起始位置 + 显示区域不能顶出画面底部（例如 40% + 100%）
      height: `min(max(${areaRatio * 100}%, ${fontSize + 8}px), calc(100% - ${topPct}%))`
    } as CSSProperties
  }

  return (
    <div
      ref={layerRef}
      className={`dm-layer${avoidStats ? ' dm-avoid-stats' : ''}`}
      style={layerStyle}
      // 留个口子给排查用：on:条数 = 正在放，off:条数 = 没开或没取到
      data-dm={`${enabled ? 'on' : 'off'}:${items.length}`}
      data-dm-delay={delay}
      aria-hidden
    >
      <canvas ref={canvasRef} style={{ display: 'block', width: '100%', height: '100%' }} />
    </div>
  )
}