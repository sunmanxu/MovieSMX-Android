'use strict'
const { workerData } = require('node:worker_threads')
const http = require('node:http')
const https = require('node:https')
const zlib = require('node:zlib')

const { sab, payload } = workerData
const ctrl = new Int32Array(sab, 0, 4)
const bytes = new Uint8Array(sab, 16)

function finish(obj) {
  let buf
  try {
    buf = Buffer.from(JSON.stringify(obj), 'utf8')
  } catch (e) {
    buf = Buffer.from(JSON.stringify({ __error: String((e && e.message) || e) }), 'utf8')
  }
  const len = Math.min(buf.length, bytes.length)
  bytes.set(buf.subarray(0, len))
  Atomics.store(ctrl, 1, len)
  Atomics.store(ctrl, 2, obj && typeof obj.status === 'number' ? obj.status : 0)
  Atomics.store(ctrl, 0, 1)
  Atomics.notify(ctrl, 0)
}

function fail(e) {
  finish({ __error: String((e && e.message) || e) })
}

function go(p, left) {
  let u
  try {
    u = new URL(p.url)
  } catch {
    return finish({ __error: 'bad url' })
  }
  const lib = u.protocol === 'https:' ? https : http
  let done = false
  const timer = setTimeout(() => {
    if (done) return
    done = true
    try { req.destroy() } catch {}
    fail(new Error('connection timeout'))
  }, p.timeout || 15000)
  const req = lib.request(
    u,
    { method: (p.method || 'GET').toUpperCase(), headers: p.headers || {}, timeout: p.timeout || 15000 },
    (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && left > 0) {
        const next = new URL(res.headers.location, p.url).toString()
        res.resume()
        clearTimeout(timer)
        done = true
        return go({ ...p, url: next }, left - 1)
      }
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        if (done) return
        done = true
        clearTimeout(timer)
        let buf = Buffer.concat(chunks)
        const enc = String(res.headers['content-encoding'] || '').toLowerCase()
        try {
          if (enc === 'gzip') buf = zlib.gunzipSync(buf)
          else if (enc === 'deflate') buf = zlib.inflateSync(buf)
          else if (enc === 'br') buf = zlib.brotliDecompressSync(buf)
        } catch {}
        if (p.binary) {
          finish({ status: res.statusCode, headers: res.headers, body: buf.toString('base64') })
        } else {
          finish({ status: res.statusCode, headers: res.headers, body: buf.toString('utf8') })
        }
      })
      res.on('error', (e) => {
        if (done) return
        done = true
        clearTimeout(timer)
        fail(e)
      })
    }
  )
  req.on('timeout', () => {
    if (done) return
    done = true
    clearTimeout(timer)
    try { req.destroy() } catch {}
    fail(new Error('connection timeout'))
  })
  req.on('error', (e) => {
    if (done) return
    done = true
    clearTimeout(timer)
    fail(e)
  })
  if (p.body) req.write(p.body)
  req.end()
}

try {
  go(JSON.parse(payload), 5)
} catch (e) {
  fail(e)
}