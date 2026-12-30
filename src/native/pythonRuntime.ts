import { Capacitor, registerPlugin } from '@capacitor/core'
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'
import type { Site } from '@shared/types'
import { loadSubRaw } from './subtext'

/**
 * 安卓 Python 片源运行时（Chaquopy 内嵌）：
 * - 远程 .py 脚本按地址哈希缓存在 App 私有目录；
 * - Java 插件里每个站点维护独立 Spider 实例，只加载/初始化一次；
 * - 所有 Python 调用走同一个后台线程，超时与错误提示由原生插件统一给出。
 */

export type PythonAction = 'home' | 'category' | 'search' | 'detail' | 'play'

interface PythonSpiderApi {
  status(): Promise<{ data: { ok?: boolean; python?: string; error?: string } }>
  load(o: {
    id: string
    signature: string
    scriptPath: string
    ext: string
  }): Promise<{ data: { port?: number; proxyUrl?: string; reused?: boolean } }>
  home(o: { id: string; paramsJson: string }): Promise<{ data: unknown }>
  category(o: { id: string; paramsJson: string }): Promise<{ data: unknown }>
  search(o: { id: string; paramsJson: string }): Promise<{ data: unknown }>
  detail(o: { id: string; paramsJson: string }): Promise<{ data: unknown }>
  play(o: { id: string; paramsJson: string }): Promise<{ data: unknown }>
  close(o: { id: string }): Promise<{ data: { ok?: boolean } }>
}

const PythonSpider = registerPlugin<PythonSpiderApi>('PythonSpider')
const isNative = Capacitor.isNativePlatform()
const PY_DIR = 'python-scripts'

function stableHash(s: string): string {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(36)
}

function cacheDirFor(api: string): string {
  return `${PY_DIR}/${stableHash(api)}_${api.length.toString(36)}`
}

interface PyCacheMeta {
  url: string
  syncedAt: number
  hash: string
  length: number
}

interface PyScriptCache {
  path: string
  signature: string
}

async function readCacheMeta(dir: string): Promise<PyCacheMeta | null> {
  try {
    const raw = await Filesystem.readFile({
      path: `${dir}/meta.json`,
      directory: Directory.Data,
      encoding: Encoding.UTF8
    })
    const obj = JSON.parse(String(raw.data ?? '')) as PyCacheMeta
    if (!obj || typeof obj.url !== 'string' || typeof obj.hash !== 'string') return null
    return obj
  } catch {
    return null
  }
}

async function writePyScriptCache(api: string, code: string, syncedAt: number): Promise<PyScriptCache> {
  const dir = cacheDirFor(api)
  const hash = stableHash(code)
  const meta: PyCacheMeta = { url: api, syncedAt, hash, length: code.length }
  await Filesystem.mkdir({ path: dir, directory: Directory.Data, recursive: true }).catch(() => {})
  await Filesystem.writeFile({
    path: `${dir}/spider.py`,
    data: code,
    directory: Directory.Data,
    encoding: Encoding.UTF8
  })
  await Filesystem.writeFile({
    path: `${dir}/meta.json`,
    data: JSON.stringify(meta),
    directory: Directory.Data,
    encoding: Encoding.UTF8
  })
  const uri = await Filesystem.getUri({ path: `${dir}/spider.py`, directory: Directory.Data })
  return { path: uri.uri, signature: `${hash}:${code.length}` }
}

async function readPyScriptCache(site: Site): Promise<PyScriptCache | null> {
  const dir = cacheDirFor(site.api)
  const meta = await readCacheMeta(dir)
  if (!meta || meta.url !== site.api || Number(meta.syncedAt) !== Number(site.syncedAt ?? 0)) return null
  try {
    const file = await Filesystem.readFile({
      path: `${dir}/spider.py`,
      directory: Directory.Data,
      encoding: Encoding.UTF8
    })
    const code = String(file.data ?? '')
    if (!code.trim()) return null
    const uri = await Filesystem.getUri({ path: `${dir}/spider.py`, directory: Directory.Data })
    return { path: uri.uri, signature: `${stableHash(code)}:${code.length}` }
  } catch {
    return null
  }
}

/** 订阅解析已经拿到脚本正文时，直接落盘缓存，避免首次加载重复下载 */
export async function warmPythonScriptCache(api: string, code: string, syncedAt: number): Promise<void> {
  if (!isNative || !/^https?:\/\//i.test(api) || !code.trim()) return
  try {
    await writePyScriptCache(api, code, syncedAt)
  } catch (err) {
    console.warn('[python] 预缓存脚本失败:', err)
  }
}

async function ensurePyScript(site: Site): Promise<PyScriptCache> {
  if (!isNative) throw new Error('Python 片源仅支持安卓 App')
  if (site.kind !== 'python') throw new Error('不是 Python 片源站点')
  const api = String(site.api || '').trim()
  if (!/^https?:\/\//i.test(api)) throw new Error('Python 片源缺少远程 .py 脚本地址')
  const cached = await readPyScriptCache(site)
  if (cached) return cached
  let code = ''
  try {
    code = await loadSubRaw(api, 25000)
  } catch (err) {
    const msg = String((err as Error)?.message || err || '').trim()
    throw new Error(`Python 脚本下载失败：${msg || '网络异常'}`)
  }
  if (!code.trim()) throw new Error('Python 脚本下载失败：脚本内容为空')
  if (/^\s*<(?:!doctype|html)\b/i.test(code)) {
    throw new Error('Python 脚本下载失败：地址返回的是网页，可能脚本链接已失效')
  }
  return writePyScriptCache(api, code, Number(site.syncedAt ?? 0))
}

interface PySession {
  signature: string
  scriptPath: string
  port: number
  proxyUrl?: string
}

const sessions = new Map<string, PySession>()
const loading = new Map<string, Promise<PySession>>()

async function ensurePythonSession(site: Site): Promise<PySession> {
  const script = await ensurePyScript(site)
  const hit = sessions.get(site.id)
  if (hit && hit.signature === script.signature && hit.scriptPath === script.path) return hit
  const inflight = loading.get(site.id)
  if (inflight) return inflight
  const job = (async (): Promise<PySession> => {
    const res = await PythonSpider.load({
      id: site.id,
      signature: script.signature,
      scriptPath: script.path,
      ext: site.ext ?? ''
    })
    const next: PySession = {
      signature: script.signature,
      scriptPath: script.path,
      port: Number(res?.data?.port) || 0,
      proxyUrl: res?.data?.proxyUrl
    }
    sessions.set(site.id, next)
    return next
  })()
  loading.set(site.id, job)
  try {
    return await job
  } finally {
    loading.delete(site.id)
  }
}

/** 调用原生插件里的一个 Python 动作，参数/返回值保持 TVBox Spider 原生 JSON 结构 */
export async function callPythonSpider<T = unknown>(
  site: Site,
  action: PythonAction,
  params: Record<string, unknown>
): Promise<T> {
  await ensurePythonSession(site)
  const paramsJson = JSON.stringify(params ?? {})
  let res: { data: unknown }
  switch (action) {
    case 'home':
      res = await PythonSpider.home({ id: site.id, paramsJson })
      break
    case 'category':
      res = await PythonSpider.category({ id: site.id, paramsJson })
      break
    case 'search':
      res = await PythonSpider.search({ id: site.id, paramsJson })
      break
    case 'detail':
      res = await PythonSpider.detail({ id: site.id, paramsJson })
      break
    case 'play':
      res = await PythonSpider.play({ id: site.id, paramsJson })
      break
    default:
      throw new Error(`不支持的 Python 片源动作：${action}`)
  }
  return res?.data as T
}

export interface PythonRuntimeStatus {
  ok: boolean
  python?: string
  error?: string
}

export async function pythonSpiderStatus(): Promise<PythonRuntimeStatus> {
  try {
    const r = await PythonSpider.status()
    return {
      ok: r?.data?.ok !== false,
      python: r?.data?.python || '',
      error: r?.data?.error
    }
  } catch (err) {
    return { ok: false, error: String((err as Error)?.message || err || 'Python 运行时未就绪') }
  }
}