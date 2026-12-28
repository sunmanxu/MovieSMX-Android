/**
 * TVBox 订阅配置解包（安卓 WebView 版，不依赖 Node crypto）：
 * - 8 位字母数字 + `**` + Base64（图片隐写常见格式）
 * - 纯 Base64
 * - 纯十六进制
 * - TVBox 2423 包装（AES-128-CBC）
 * - URL 带 key/configKey/k 参数的十六进制 AES-128-ECB
 * 解出来不像 JSON/XML/M3U 就保留原文，避免误伤正常配置。
 */

function looksLikeConfigText(text: string): boolean {
  const t = String(text ?? '').replace(/^\uFEFF/, '').trim()
  if (!t) return false
  return t.startsWith('{') || t.startsWith('[') || t.startsWith('<') || /^#EXTM3U/i.test(t)
}

function pad16(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length > 16) return trimmed.slice(0, 16)
  return trimmed + '0'.repeat(16 - trimmed.length)
}

function bytesToLatin1(bytes: Uint8Array): string {
  let out = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return out
}

function utf8Decode(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8').decode(bytes)
  } catch {
    return ''
  }
}

function base64ToBytes(input: string): Uint8Array | null {
  const clean = input.replace(/\s+/g, '')
  if (!clean || !/^[A-Za-z0-9+/=_-]+$/.test(clean)) return null
  let s = clean.replace(/-/g, '+').replace(/_/g, '/')
  while (s.length % 4) s += '='
  try {
    const bin = atob(s)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  } catch {
    return null
  }
}

function tryBase64(input: string): string {
  const bytes = base64ToBytes(input)
  return bytes ? utf8Decode(bytes) : ''
}

function hexToBytes(input: string): Uint8Array | null {
  const clean = input.replace(/\s+/g, '').replace(/^0x/i, '')
  if (clean.length < 2 || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) return null
  const out = new Uint8Array(clean.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  return out
}

function tryHex(input: string): string {
  const clean = input.replace(/\s+/g, '').replace(/^0x/i, '')
  if (clean.length < 8) return ''
  const bytes = hexToBytes(clean)
  return bytes ? utf8Decode(bytes) : ''
}

/* --------------------------------------------------------------- AES-128 */

function gfMul(a: number, b: number): number {
  let p = 0
  for (let i = 0; i < 8; i++) {
    if (b & 1) p ^= a
    const hi = a & 0x80
    a = (a << 1) & 0xff
    if (hi) a ^= 0x1b
    b >>= 1
  }
  return p
}

function gfPow(a: number, n: number): number {
  let r = 1
  let base = a
  let exp = n
  while (exp > 0) {
    if (exp & 1) r = gfMul(r, base)
    base = gfMul(base, base)
    exp >>= 1
  }
  return r
}

const SBOX = new Uint8Array(256)
const INV_SBOX = new Uint8Array(256)
for (let i = 0; i < 256; i++) {
  const inv = i ? gfPow(i, 254) : 0
  const rot = (x: number, n: number): number => ((x << n) | (x >> (8 - n))) & 0xff
  const v = inv ^ rot(inv, 1) ^ rot(inv, 2) ^ rot(inv, 3) ^ rot(inv, 4) ^ 0x63
  SBOX[i] = v
  INV_SBOX[v] = i
}

function expandKey(key: Uint8Array): Uint8Array {
  const w = new Uint8Array(176)
  w.set(key.subarray(0, 16))
  let rcon = 1
  for (let i = 4; i < 44; i++) {
    let t0 = w[(i - 1) * 4]
    let t1 = w[(i - 1) * 4 + 1]
    let t2 = w[(i - 1) * 4 + 2]
    let t3 = w[(i - 1) * 4 + 3]
    if (i % 4 === 0) {
      const tmp = t0
      t0 = SBOX[t1] ^ rcon
      t1 = SBOX[t2]
      t2 = SBOX[t3]
      t3 = SBOX[tmp]
      rcon = gfMul(rcon, 2)
    }
    w[i * 4] = w[(i - 4) * 4] ^ t0
    w[i * 4 + 1] = w[(i - 4) * 4 + 1] ^ t1
    w[i * 4 + 2] = w[(i - 4) * 4 + 2] ^ t2
    w[i * 4 + 3] = w[(i - 4) * 4 + 3] ^ t3
  }
  return w
}

function addRoundKey(s: Uint8Array, w: Uint8Array, round: number): void {
  for (let i = 0; i < 16; i++) s[i] ^= w[round * 16 + i]
}

function invShiftRows(s: Uint8Array): void {
  // 行 r 循环右移 r 位（列主序：索引 col*4 + row）
  for (let r = 1; r < 4; r++) {
    const row = [s[r], s[4 + r], s[8 + r], s[12 + r]]
    for (let c = 0; c < 4; c++) s[c * 4 + r] = row[(c - r + 4) % 4] as number
  }
}

function invSubBytes(s: Uint8Array): void {
  for (let i = 0; i < 16; i++) s[i] = INV_SBOX[s[i] as number] as number
}

function invMixColumns(s: Uint8Array): void {
  for (let c = 0; c < 4; c++) {
    const a0 = s[c * 4] as number
    const a1 = s[c * 4 + 1] as number
    const a2 = s[c * 4 + 2] as number
    const a3 = s[c * 4 + 3] as number
    s[c * 4] = gfMul(a0, 14) ^ gfMul(a1, 11) ^ gfMul(a2, 13) ^ gfMul(a3, 9)
    s[c * 4 + 1] = gfMul(a0, 9) ^ gfMul(a1, 14) ^ gfMul(a2, 11) ^ gfMul(a3, 13)
    s[c * 4 + 2] = gfMul(a0, 13) ^ gfMul(a1, 9) ^ gfMul(a2, 14) ^ gfMul(a3, 11)
    s[c * 4 + 3] = gfMul(a0, 11) ^ gfMul(a1, 13) ^ gfMul(a2, 9) ^ gfMul(a3, 14)
  }
}

function decryptBlock(input: Uint8Array, w: Uint8Array): Uint8Array {
  const s = new Uint8Array(input.subarray(0, 16))
  addRoundKey(s, w, 10)
  for (let round = 9; round >= 1; round--) {
    invShiftRows(s)
    invSubBytes(s)
    addRoundKey(s, w, round)
    invMixColumns(s)
  }
  invShiftRows(s)
  invSubBytes(s)
  addRoundKey(s, w, 0)
  return s
}

function unpad(bytes: Uint8Array): Uint8Array | null {
  if (!bytes.length || bytes.length % 16 !== 0) return null
  const n = bytes[bytes.length - 1] as number
  if (n < 1 || n > 16) return null
  for (let i = bytes.length - n; i < bytes.length; i++) if (bytes[i] !== n) return null
  return bytes.subarray(0, bytes.length - n)
}

function keyBytes(text: string): Uint8Array {
  const enc = new TextEncoder().encode(pad16(text))
  const out = new Uint8Array(16)
  out.set(enc.subarray(0, 16))
  return out
}

function decryptCbc(hex: string, key: string, iv: string): string {
  const data = hexToBytes(hex)
  if (!data || data.length < 16 || data.length % 16 !== 0) return ''
  const w = expandKey(keyBytes(key))
  const ivb = keyBytes(iv)
  const out = new Uint8Array(data.length)
  let prev = ivb
  for (let off = 0; off < data.length; off += 16) {
    const block = data.subarray(off, off + 16)
    const dec = decryptBlock(block, w)
    for (let i = 0; i < 16; i++) out[off + i] = (dec[i] as number) ^ (prev[i] as number)
    prev = block
  }
  const plain = unpad(out)
  return plain ? utf8Decode(plain) : ''
}

function decryptEcb(hex: string, key: string): string {
  const data = hexToBytes(hex)
  if (!data || data.length < 16 || data.length % 16 !== 0) return ''
  const w = expandKey(keyBytes(key))
  const out = new Uint8Array(data.length)
  for (let off = 0; off < data.length; off += 16) out.set(decryptBlock(data.subarray(off, off + 16), w), off)
  const plain = unpad(out)
  return plain ? utf8Decode(plain) : ''
}

/* --------------------------------------------------------------- 各包装格式 */

/** TVBox / 猫影视 2423 包装：16 进制字符串里解码出来的明文以 `$#key#$` 开头和分隔，末尾 13 字节是 IV */
function decrypt2423(content: string): string {
  const hex = content.trim()
  if (!/^2423[0-9a-fA-F]+$/.test(hex)) return ''
  const keyEndMarker = hex.indexOf('2324')
  if (keyEndMarker < 0) return ''
  const dataStart = keyEndMarker + 4
  const dataEnd = hex.length - 26
  if (dataEnd <= dataStart) return ''
  const dataHex = hex.slice(dataStart, dataEnd)
  try {
    const allBytes = hexToBytes(hex)
    if (!allBytes) return ''
    const decoded = utf8Decode(allBytes).toLowerCase()
    const keyStart = decoded.indexOf('$#')
    const keyEnd = decoded.indexOf('#$')
    if (keyStart < 0 || keyEnd <= keyStart) return ''
    const key = decoded.slice(keyStart + 2, keyEnd)
    const iv = decoded.slice(decoded.length - 13)
    return decryptCbc(dataHex, key, iv)
  } catch {
    return ''
  }
}

function decodeHiddenMarker(input: string): string {
  // 图片隐写常见形式：8 位随机字符 + `**` + Base64；二进制图片里前面的字节直接跳过。
  const m = input.match(/[A-Za-z0-9]{8}\*\*/)
  if (!m || m.index === undefined) return ''
  const rest = input.slice(m.index + m[0].length)
  const run = rest.match(/[A-Za-z0-9+/=_-]{8,}/)?.[0] || ''
  for (const payload of [run, rest]) {
    if (!payload) continue
    const decoded = tryBase64(payload)
    if (looksLikeConfigText(decoded)) return decoded
  }
  return ''
}

function decodeDataUrl(input: string): string {
  const m = input.match(/^data:[^;]+;base64,([\s\S]+)$/i)
  if (!m) return ''
  const bytes = base64ToBytes(m[1] ?? '')
  if (!bytes) return ''
  const binary = bytesToLatin1(bytes)
  const hidden = decodeHiddenMarker(binary)
  if (hidden) return hidden
  return looksLikeConfigText(binary) ? binary : ''
}

function configKeyFromUrl(sourceUrl?: string): string {
  if (!sourceUrl || !/^https?:\/\//i.test(sourceUrl)) return ''
  try {
    const u = new URL(sourceUrl)
    return u.searchParams.get('key') || u.searchParams.get('configKey') || u.searchParams.get('k') || ''
  } catch {
    return ''
  }
}

export function decodeConfigPayload(raw: string, sourceUrl?: string): string {
  const body = String(raw ?? '').replace(/^\uFEFF/, '').trim()
  if (!body || looksLikeConfigText(body)) return body

  const hidden = decodeHiddenMarker(body)
  if (hidden) return hidden

  const dataUrl = decodeDataUrl(body)
  if (dataUrl) return dataUrl

  if (/^2423[0-9a-fA-F]+$/i.test(body)) {
    const dec = decrypt2423(body)
    if (looksLikeConfigText(dec)) return dec
  }

  const b64 = tryBase64(body)
  if (looksLikeConfigText(b64)) return b64

  const hex = tryHex(body)
  if (looksLikeConfigText(hex)) return hex

  const key = configKeyFromUrl(sourceUrl)
  const compact = body.replace(/\s+/g, '')
  if (key && /^[0-9a-fA-F]+$/.test(compact) && compact.length % 2 === 0) {
    try {
      const dec = decryptEcb(compact, key)
      if (looksLikeConfigText(dec)) return dec
    } catch {
      /* 不是这个 key 的 ECB 密文，忽略 */
    }
  }
  return body
}