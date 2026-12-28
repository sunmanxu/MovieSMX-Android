import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

// Run the real updater against a fake Capacitor bridge. No network, APK, or device needed.
const source = readFileSync(new URL('../src/native/appUpdate.ts', import.meta.url), 'utf8')
const code = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
}).outputText
const full = { latest: 'v1.3.5', assetUrl: 'https://example.invalid/release.apk', size: 100_000 }
const delta = { ...full, patchUrl: 'https://example.invalid/release.patch', patchSize: 10_000 }

function setup({ withEvents = true, storage = new Map() } = {}) {
  const callbacks = new Map()
  const calls = []
  const api = {}
  const emit = (event, data) => callbacks.get(event)(data)
  const download = (mode) => async (args) => {
    calls.push({ mode, ...args })
    if (withEvents) {
      emit('switched', { line: args.names[0], lineIndex: 0, mode })
      emit('progress', { line: args.names[0], lineIndex: 0, mode, received: 2048 })
    }
    return { ok: true, path: '/cache/partial' }
  }
  const plugin = {
    addListener: async (event, cb) => { callbacks.set(event, cb) },
    download: download('full'),
    downloadPatch: download('patch'),
    cancel: async () => {},
    exists: async () => ({ exists: true, size: 2048 })
  }
  const modules = {
    '@capacitor/core': { Capacitor: { isNativePlatform: () => true }, registerPlugin: () => plugin },
    './update': { PATCH_MAX_RATIO: 0.8 },
    './version': { APP_VERSION: '1.3.4' }
  }
  runInNewContext(code, {
    exports: api,
    require: (id) => { assert.ok(id in modules, `unexpected import: ${id}`); return modules[id] },
    window: { api: { update: { check: async () => full } } },
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key)
    }
  }, { filename: 'appUpdate.ts' })
  return { api, calls, emit }
}

for (const withEvents of [false, true]) {
  test(`manual switching wraps in priority order (${withEvents ? 'with' : 'without'} native events)`, async () => {
    const { api, calls } = setup({ withEvents })
    const order = Array.from(api.linesFor(full.assetUrl), (line) => line.name)
    assert.equal(order.length, 6)
    assert.equal(new Set(order).size, order.length)
    await api.startUpdateDownload(full)
    for (let i = 1; i <= order.length + 1; i++) {
      await api.retryWithNextLine()
      const index = i % order.length
      assert.equal(calls.at(-1).names[0], order[index])
      assert.equal(api.dlState().lineName, order[index])
      assert.equal(api.dlState().lineIndex, index)
    }
  })
}

test('manual switch follows the actual mirror after the native bridge auto-switches', async () => {
  const { api, calls, emit } = setup()
  const order = api.linesFor(full.assetUrl)
  await api.startUpdateDownload(full, 2)
  emit('switched', { line: order[3].name, lineIndex: 1, mode: 'full' })
  emit('progress', { line: order[3].name, lineIndex: 1, mode: 'full' })
  await api.retryWithNextLine()
  assert.equal(calls.at(-1).names[0], order[4].name)
})

test('patch keeps rotating, and a native fallback keeps retrying the full download', async () => {
  const { api, calls, emit } = setup()
  const order = api.linesFor(full.assetUrl)
  await api.startUpdateDownload(delta, 2)
  await api.retryWithNextLine()
  assert.equal(calls.at(-1).mode, 'patch')
  assert.equal(calls.at(-1).names[0], order[3].name)
  assert.equal(calls.at(-1).fallbackNames[0], order[0].name)
  emit('fallback', { reason: 'test fallback', lineCount: order.length, total: full.size })
  emit('switched', { line: order[1].name, lineIndex: 1, mode: 'full' })
  await api.retryWithNextLine()
  assert.equal(calls.at(-1).mode, 'full')
  assert.equal(calls.at(-1).names[0], order[2].name)
  assert.equal(api.dlState().fallbackNote, 'test fallback')
})

test('restoring an old partial prefers the saved name to a stale relative index', async () => {
  const storage = new Map([['mx.update.partial', JSON.stringify({
    version: '1.3.5', mode: 'full', path: '/cache/partial', lineIndex: 0, lineName: 'gh.dpik', lineCount: 6
  })]])
  const { api, calls } = setup({ storage })
  await api.restorePartial()
  assert.equal(api.dlState().phase, 'paused')
  await api.resumeUpdate()
  assert.equal(calls.at(-1).names[0], 'gh.dpik')
  await api.retryWithNextLine()
  assert.equal(calls.at(-1).names[0], 'gh-proxy.com')
})
