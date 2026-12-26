/**
 * 播放失败分类：
 * 把各阶段（接口 / 解析 / 预检 / 播放器解码）抛出的杂牌错误统一成用户能看懂的原因，
 * 例如「接口超时」「解析为空」「m3u8 403」「播放器解码失败」，并给出下一步建议。
 */

export type PlayFailStage =
  | 'api'
  | 'resolve'
  | 'preflight'
  | 'player'
  | 'decode'
  | 'timeout'
  | 'unknown'

export interface PlayFailureInfo {
  label: string
  detail: string
  hint: string
  /** 可直接显示在错误卡片里的完整一行文案 */
  message: string
}

const KNOWN_LABELS = [
  '接口超时',
  '接口异常',
  '接口返回异常',
  '片源不可用',
  '解析超时',
  '解析为空',
  '解析失败',
  'm3u8 403',
  '播放地址 403',
  '播放地址 404',
  '播放列表无效',
  '播放列表超时',
  '播放列表异常',
  '播放地址无法访问',
  '播放地址异常',
  '播放器解码失败',
  '播放器不支持',
  '播放加载失败',
  '播放超时',
  '没有可用片源',
  '播放失败'
]

const HINTS: Record<string, string> = {
  接口超时: '片源接口 6~8 秒内没有返回，可能是接口挂了或被当前网络阻断，已自动尝试换源',
  接口异常: '片源接口返回错误，可能是接口失效或站点临时抽风',
  接口返回异常: '接口返回的不是有效 JSON，可能被劫持或接口格式已变',
  片源不可用: '片源被停用、删除，或当前网络访问不到',
  解析超时: '解析播放地址超时，可能页面打不开或线路被阻断',
  解析为空: '片源接口通了，但详情页没有解析出可用的 m3u8 / mp4 地址',
  解析失败: '播放地址解析失败，可能详情页改版或线路失效',
  'm3u8 403': 'CDN 拒绝本机 IP 或防盗链校验失败，换片源通常可解决',
  '播放地址 403': 'CDN 拒绝本机 IP 或防盗链校验失败，换片源通常可解决',
  '播放地址 404': '播放地址已失效（404），片源可能已经换链',
  播放列表无效: '返回内容不是 m3u8，可能 CDN 返回了错误页或列表为空',
  播放列表超时: 'm3u8 或首个分片加载超时，CDN 可能限速或不可达',
  播放列表异常: 'm3u8 或分片请求失败，可能地址失效或 CDN 拒绝本机 IP',
  播放地址无法访问: 'm3u8 或分片加载失败，可能地址失效或 CDN 拒绝本机 IP',
  播放地址异常: '播放地址返回错误，可能已失效或被 CDN 拒绝',
  播放器解码失败: '视频编码 / 封装当前设备不支持，可尝试软解或换片源',
  播放器不支持: '当前设备播放器不支持这个流的格式，换片源试试',
  播放加载失败: 'm3u8 或分片加载中断，可能地址失效或被 CDN 拒绝',
  播放超时: '12 秒内没有出画面，可能是分片被限速或播放地址失效',
  没有可用片源: '当前订阅没有可用片源，可在设置里添加或恢复片源',
  播放失败: '片源当前无法播放，可以点换源或稍后重试'
}

function cleanDetail(raw?: string): string {
  const text = String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return ''
  return text.length > 140 ? `${text.slice(0, 137)}…` : text
}

function stageDefaultDetail(stage: PlayFailStage): string {
  switch (stage) {
    case 'api':
      return '片源接口没有正常返回'
    case 'resolve':
      return '没有解析出可用的播放地址'
    case 'preflight':
      return 'm3u8 / 分片预检失败'
    case 'player':
      return '播放器加载视频失败'
    case 'decode':
      return 'MEDIA_ERROR 解码失败'
    case 'timeout':
      return '等待出画面超时'
    default:
      return '未知播放错误'
  }
}

function hasKnownLabel(text: string): { label: string; detail: string } | null {
  for (const label of KNOWN_LABELS) {
    if (text === label) return { label, detail: '' }
    if (text.startsWith(`${label}：`) || text.startsWith(`${label}:`)) {
      return { label, detail: text.slice(label.length + 1).trim() }
    }
  }
  return null
}

function parseStatus(text: string): number {
  const m = /(?:HTTP\s*|状态码?\s*)(\d{3})\b/i.exec(text) || /\b(400|401|403|404|408|429|500|502|503|504)\b/.exec(text)
  return m ? Number(m[1]) : 0
}

function isTimeout(text: string): boolean {
  return /timeout|timed?\s*out|ETIMEDOUT|abort|没响应|久久没响应|超时|8\s*秒没/i.test(text)
}

export function classifyPlayFailure(stage: PlayFailStage, raw?: string, sourceName?: string): PlayFailureInfo {
  const original = cleanDetail(raw)
  const existing = original ? hasKnownLabel(original) : null
  if (existing) {
    const hint = HINTS[existing.label] || HINTS['播放失败']!
    return {
      label: existing.label,
      detail: existing.detail || stageDefaultDetail(stage),
      hint,
      message: `${existing.label}：${existing.detail || stageDefaultDetail(stage)}`
    }
  }

  const rawText = original || stageDefaultDetail(stage)
  const text = rawText.replace(/^片源[：:\s]*/i, '')
  const status = parseStatus(text)
  let label = '播放失败'
  let detail = rawText

  if (stage === 'decode') {
    label = '播放器解码失败'
    detail = /MEDIA_ERR_DECODE|decode|codec/i.test(text) ? 'MEDIA_ERR_DECODE（解码失败）' : text
  } else if (stage === 'timeout') {
    label = '播放超时'
    detail = text || stageDefaultDetail(stage)
  } else if (stage === 'api') {
    if (isTimeout(text)) {
      label = '接口超时'
      detail = /没响应|响/i.test(text) ? text : `${text}（接口 6~8 秒内无响应）`
    } else if (/站点不存在|已被禁用|找不到对应的片源/i.test(text)) {
      label = '片源不可用'
    } else if (/没返回选集|没有选集|播放线路为空|没有资源|解析为空|选集为空/.test(text)) {
      label = '解析为空'
      detail = '片源接口通了，但详情没有返回选集'
    } else if (/JSON|Unexpected token|SyntaxError|返回内容异常/i.test(text)) {
      label = '接口返回异常'
    } else if (status >= 400 || /HTTP|请求失败|网络异常|Failed to fetch|ECONN/i.test(text)) {
      label = '接口异常'
      detail = status ? `HTTP ${status}` : text
    } else {
      label = '接口异常'
    }
  } else if (stage === 'resolve') {
    if (isTimeout(text)) {
      label = '解析超时'
    } else if (/没找到|为空|没有返回|没选|播放参数不完整|解析失败|无法解析|没有播放地址|找不到.*(m3u8|mp4)/i.test(text)) {
      label = '解析为空'
      detail = /没找到|没有返回|为空|播放参数/.test(text) ? text : '页面里没找到 m3u8 / mp4 地址'
    } else {
      label = '解析失败'
    }
  } else if (stage === 'preflight') {
    if (status === 403 || /403|blocked|被封|reset|ECONNRESET|Failed to fetch/i.test(text)) {
      label = 'm3u8 403'
      detail = /403/.test(text)
        ? /m3u8/i.test(text)
          ? text
          : `m3u8 返回 403（${text}）`
        : `${text}（CDN 拒绝本机 IP）`
    } else if (status === 404) {
      label = '播放地址 404'
      detail = text
    } else if (/不是播放列表|#EXTM3U/i.test(text)) {
      label = '播放列表无效'
    } else if (isTimeout(text)) {
      label = '播放列表超时'
    } else if (status >= 400) {
      label = '播放地址异常'
      detail = `HTTP ${status}`
    } else {
      label = '播放地址无法访问'
    }
  } else if (stage === 'player') {
    if (/MEDIA_ERR_DECODE|MEDIA_ERR_SRC_NOT_SUPPORTED|MEDIA_ERROR|bufferAddCodecError|decode|codec|解码|编码不支持|不支持.*(格式|编码)/i.test(text)) {
      label = '播放器解码失败'
      detail = /MEDIA_ERR_SRC_NOT_SUPPORTED/i.test(text)
        ? 'MEDIA_ERR_SRC_NOT_SUPPORTED（播放器不支持该编码）'
        : /MEDIA_ERR_DECODE|bufferAddCodecError|codec|decode/i.test(text)
          ? 'MEDIA_ERR_DECODE（解码失败）'
          : text
    } else if (/network|stalled|buffer|中断|timeout|超时|load/i.test(text)) {
      label = '播放加载失败'
    } else {
      label = '播放加载失败'
    }
  }

  const prefix = sourceName ? `${sourceName} · ` : ''
  const message = `${label}：${detail}`
  return {
    label,
    detail: `${prefix}${detail}`,
    hint: HINTS[label] || HINTS['播放失败']!,
    message
  }
}

/** 从已格式化的错误文案反推分类（错误卡片展示用） */
export function parsePlayFailure(message: string): PlayFailureInfo {
  const text = String(message ?? '').trim()
  const hit = hasKnownLabel(text)
  if (hit) {
    return {
      label: hit.label,
      detail: hit.detail || '片源当前无法播放',
      hint: HINTS[hit.label] || HINTS['播放失败']!,
      message: text
    }
  }
  return {
    label: '播放失败',
    detail: text || '片源当前无法播放',
    hint: HINTS['播放失败']!,
    message: text || '播放失败'
  }
}

export function playFailureMessage(stage: PlayFailStage, raw?: string, sourceName?: string): string {
  return classifyPlayFailure(stage, raw, sourceName).message
}