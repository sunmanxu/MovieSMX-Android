import { saf } from './saf'
import { httpText } from './http'

/** 本地文件 / content URI 统一走安卓 SAF 读取；远程地址走原生 HTTP */
export async function loadSubRaw(clean: string, timeout = 12000): Promise<string> {
  if (/^https?:\/\//i.test(clean)) return httpText(clean, { timeout })
  if (/^content:\/\//i.test(clean)) {
    const r = await saf.readUriText({ uri: clean })
    if (!r.ok || r.content == null) throw new Error(r.error || 'ENOENT: 找不到这个本地文件')
    return r.content
  }
  if (/^file:\/\//i.test(clean)) {
    throw new Error('EACCES: 没有权限读取这个文件，请用系统文件选择器重新选择')
  }
  throw new Error('ENOENT: 找不到这个本地文件，请用系统文件选择器重新选择')
}

/** 把网络 / 文件读取的英文底层报错翻成人话，原始错误继续打在控制台 */
export function friendlySubFetchError(err: unknown, isFile: boolean): string {
  const raw = String((err as Error)?.message || err || '').trim()
  console.warn('[sub] 原始错误:', raw)
  if (/abort|timed?\s*out|timeout/i.test(raw)) return '连接超时，请检查网络或代理后重试'
  const http = raw.match(/HTTP\s+(\d{3})/i)
  if (http) {
    const code = http[1]
    if (code === '401') return '接口返回 401：需要登录或授权后才能访问'
    if (code === '403') return '接口返回 403：站点拒绝了访问，可能需要验证或防盗链'
    if (code === '404') return '接口返回 404：地址不存在，可能接口已经失效或地址填错了'
    if (code === '410') return '接口返回 410：这个地址已经永久失效，请更换新地址'
    if (/^5\d\d$/.test(code)) return `接口服务器出错（HTTP ${code}），暂时不可用，请稍后再试`
    return `接口返回 HTTP ${code}，无法获取配置`
  }
  if (/ENOENT|no such file/i.test(raw)) {
    return isFile ? '找不到这个本地文件，请检查路径是否正确' : '地址无法访问，请检查网址是否正确'
  }
  if (/EACCES|permission denied|EPERM/i.test(raw)) return '没有权限读取这个文件，请检查文件权限'
  if (/fetch failed|failed to fetch|failed to connect|connectexception|econnrefused|connection refused|no route to host|ECONN|ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|socket|network|net::ERR|unable to resolve|unknownhost/i.test(raw)) {
    return isFile ? '读取本地文件失败，请检查路径和权限' : '连接不上这个地址，请检查网址是否正确、网络或代理是否正常'
  }
  // 去掉 Capacitor / WebView 的英文前后缀
  const cleaned = raw
    .replace(/^CapacitorHttp[^:：]*[:：]\s*/i, '')
    .replace(/^HttpRequestError[:：]\s*/i, '')
    .replace(/\s*\(.*https?:\/\/.*\)\s*$/i, '')
    .trim()
  return cleaned || '获取配置失败，请稍后重试'
}

export async function loadSubText(clean: string, timeout = 12000): Promise<string> {
  const isFile = !/^https?:\/\//i.test(clean)
  try {
    return await loadSubRaw(clean, timeout)
  } catch (err) {
    throw new Error(friendlySubFetchError(err, isFile))
  }
}