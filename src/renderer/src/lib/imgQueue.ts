/**
 * 封面下载队列：全页最多同时下 6 张，按卡片在页面里的先后顺序排队。
 *
 * 之前滚进预取范围的几十张图一起发请求，图床按连接数限流，
 * 第一排反而被后面几十张挤在后面。现在前 6 张先下，谁下完谁让位，
 * 队列顺序就是卡片顺序——靠前的卡先出图。
 */
const MAX_ACTIVE = 6

interface Waiter {
  cancelled: boolean
  grant: () => void
}

const waiters: Waiter[] = []
let active = 0

function pump(): void {
  while (active < MAX_ACTIVE && waiters.length) {
    const w = waiters.shift() as Waiter
    if (w.cancelled) continue
    active++
    w.grant()
  }
}

export interface SlotTicket {
  promise: Promise<() => void>
  cancel: () => void
}

/** 申请一个下载位；拿到后返回 release，图下完/失败/组件卸载时必须调一次 */
export function acquireImageSlot(): SlotTicket {
  let waiter: Waiter | null = null
  let released = false
  const promise = new Promise<() => void>((resolve) => {
    waiter = {
      cancelled: false,
      grant: () => {
        resolve(() => {
          if (released) return
          released = true
          active = Math.max(0, active - 1)
          pump()
        })
      }
    }
    waiters.push(waiter)
    pump()
  })
  return {
    promise,
    cancel: () => {
      if (waiter) waiter.cancelled = true
    }
  }
}