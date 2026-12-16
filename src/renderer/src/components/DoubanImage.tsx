import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { httpBuffer } from '@native/http'
import { acquireImageSlot } from '@/lib/imgQueue'

/**
 * 豆瓣图床的图片（头像、演员作品海报等）：
 * 不带 Referer 直接请求会被 418，WebView 的 <img> 又改不了请求头，
 * 所以走 CapacitorHttp 原生下载（带 Referer）转 dataURL，再交给 <img> 显示。
 */

const REFERER = 'https://movie.douban.com/'
const cache = new Map<string, string>()
const inflight = new Map<string, Promise<string>>()
const MAX_CACHE = 400

function sniffMime(bytes: Uint8Array): string {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return 'image/png'
  if (bytes[0] === 0x47 && bytes[1] === 0x49) return 'image/gif'
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57) return 'image/webp'
  if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) return 'image/avif'
  return 'image/jpeg'
}

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  let bin = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const end = Math.min(i + CHUNK, bytes.length)
    let part = ''
    for (let j = i; j < end; j++) part += String.fromCharCode(bytes[j] as number)
    bin += part
  }
  return btoa(bin)
}

async function fetchImage(url: string): Promise<string> {
  const hit = cache.get(url)
  if (hit) {
    cache.delete(url)
    cache.set(url, hit)
    return hit
  }
  const running = inflight.get(url)
  if (running) return running
  const job = (async () => {
    const buf = await httpBuffer(url, {
      referer: REFERER,
      timeout: 15000,
      retries: 0,
      headers: { Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8' }
    })
    if (buf.byteLength < 200) throw new Error('图片内容为空')
    const dataUrl = `data:${sniffMime(new Uint8Array(buf, 0, 12))};base64,${toBase64(buf)}`
    cache.set(url, dataUrl)
    if (cache.size > MAX_CACHE) {
      const first = cache.keys().next().value
      if (first) cache.delete(first)
    }
    return dataUrl
  })().finally(() => {
    inflight.delete(url)
  })
  inflight.set(url, job)
  return job
}

interface Props {
  pic?: string
  alt: string
  /** 是否马上加载（弹层里的主头像可以传 true，默认滚到附近再加载） */
  eager?: boolean
}

export function DoubanImage({ pic, alt, eager }: Props): JSX.Element {
  const boxRef = useRef<HTMLSpanElement>(null)
  const [near, setNear] = useState(Boolean(eager))
  const [src, setSrc] = useState('')
  const [failed, setFailed] = useState(false)

  useLayoutEffect(() => {
    if (near || !pic) return
    const el = boxRef.current
    if (!el) return
    if (typeof IntersectionObserver === 'undefined') {
      setNear(true)
      return
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNear(true)
          io.disconnect()
        }
      },
      { rootMargin: '500px 0px' }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [near, pic])

  useEffect(() => {
    if (!near || !pic || src || failed) return
    let alive = true
    const ticket = acquireImageSlot()
    ticket.promise.then(async (release) => {
      if (!alive) {
        release()
        return
      }
      try {
        const data = await fetchImage(pic)
        if (alive) setSrc(data)
      } catch {
        if (alive) setFailed(true)
      } finally {
        release()
      }
    })
    return () => {
      alive = false
      ticket.cancel()
    }
  }, [near, pic, src, failed])

  return (
    <span className="db-img" ref={boxRef}>
      {!src ? <span className="db-img-ph">{alt.slice(0, 1)}</span> : null}
      {src ? <img src={src} alt={alt} decoding="async" draggable={false} /> : null}
    </span>
  )
}