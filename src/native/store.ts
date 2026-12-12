import { Capacitor } from '@capacitor/core'
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'

/**
 * 数据存在应用私有目录：/data/data/<包名>/files/data/*.json
 * 只在内存里维护一份，改动后 300ms 合并落盘（和桌面版 JsonFile 行为一致，移植逻辑不用改）。
 */

const native = Capacitor.isNativePlatform()
const DIR = Directory.Data
const SUB = 'data'
const LS_PREFIX = 'moviesmx:'

let writeChain: Promise<void> = Promise.resolve()

function lsKey(name: string): string {
  return `${LS_PREFIX}${name}`
}

export class JsonFile<T> {
  private value: T
  private timer: number | null = null
  private readonly name: string

  constructor(name: string, fallback: T) {
    this.name = name
    this.value = fallback
  }

  /** 启动时把所有文件读进内存 */
  async load(fallback: T): Promise<T> {
    try {
      let raw = ''
      if (native) {
        const r = await Filesystem.readFile({
          path: `${SUB}/${this.name}`,
          directory: DIR,
          encoding: Encoding.UTF8
        })
        raw = String(r.data ?? '')
      } else {
        raw = localStorage.getItem(lsKey(this.name)) ?? ''
      }
      const text = raw.trim()
      this.value = text ? (JSON.parse(text) as T) : fallback
    } catch {
      // 文件不存在或坏了：用默认值，别让 App 起不来
      this.value = fallback
    }
    return this.value
  }

  get(): T {
    return this.value
  }

  set(next: T): void {
    this.value = next
    this.schedule()
  }

  update(fn: (cur: T) => T): T {
    this.value = fn(this.value)
    this.schedule()
    return this.value
  }

  private schedule(): void {
    if (this.timer) window.clearTimeout(this.timer)
    this.timer = window.setTimeout(() => {
      this.timer = null
      void this.flush()
    }, 300)
  }

  async flush(): Promise<void> {
    if (this.timer) {
      window.clearTimeout(this.timer)
      this.timer = null
    }
    const raw = JSON.stringify(this.value, null, 2)
    writeChain = writeChain.then(async () => {
      try {
        if (native) {
          await Filesystem.mkdir({ path: SUB, directory: DIR, recursive: true }).catch(() => {})
          await Filesystem.writeFile({
            path: `${SUB}/${this.name}`,
            directory: DIR,
            data: raw,
            encoding: Encoding.UTF8
          })
        } else {
          localStorage.setItem(lsKey(this.name), raw)
        }
      } catch (err) {
        console.error('[store] 写入失败', this.name, err)
      }
    })
    return writeChain
  }
}

/** 数据目录的绝对路径，设置页要显示 */
export async function dataDirPath(): Promise<string> {
  if (!native) return 'localStorage'
  try {
    const r = await Filesystem.getUri({ path: SUB, directory: DIR })
    return r.uri.replace(/^file:\/\//, '')
  } catch {
    return SUB
  }
}
