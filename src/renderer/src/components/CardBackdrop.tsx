import { useEffect, useRef, useState, type JSX } from 'react'

/**
 * 榜单大卡背景：从当前卡片里已经加载出来的迷你海报中随机取一张，
 * 作为卡片的模糊变暗背景；没有可用图时保持透明兜底。
 */
export function CardBackdrop({ resetKey = '' }: { resetKey?: string }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const [src, setSrc] = useState('')

  useEffect(() => {
    setSrc('')
    const root = ref.current?.closest('.disc-card-surface')
    if (!root) return

    let settle = 0
    let observer: MutationObserver | null = null

    const loadedImgs = (): HTMLImageElement[] =>
      Array.from(root.querySelectorAll<HTMLImageElement>('.disc-minis img')).filter(
        (im) => im.complete && im.naturalWidth > 0 && Boolean(im.currentSrc || im.src)
      )

    const pick = (): boolean => {
      const imgs = loadedImgs()
      if (!imgs.length) return false
      const chosen = imgs[Math.floor(Math.random() * imgs.length)]
      setSrc(chosen.currentSrc || chosen.src)
      return true
    }

    const cleanup = () => {
      if (settle) window.clearTimeout(settle)
      settle = 0
      observer?.disconnect()
      observer = null
      root.removeEventListener('load', schedule, true)
    }

    // 第一张图加载完成后再等一小会儿，让同卡片的多张海报都进入已加载集合，再随机挑
    const schedule = () => {
      if (settle || !loadedImgs().length) return
      settle = window.setTimeout(() => {
        settle = 0
        if (pick()) cleanup()
      }, 350)
    }

    schedule()
    if (!settle && pick()) return

    observer = new MutationObserver(schedule)
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src', 'class'],
    })
    root.addEventListener('load', schedule, true)

    return cleanup
  }, [resetKey])

  return (
    <div
      ref={ref}
      className={`disc-card-bg${src ? ' is-ready' : ''}`}
      style={src ? { backgroundImage: `url("${src.replace(/"/g, '%22')}")` } : undefined}
    />
  )
}