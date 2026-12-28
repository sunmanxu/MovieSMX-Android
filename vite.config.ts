import { existsSync, readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'

/** 只有工程版（MOVIESMX_INTERNAL=1）才读取本机内嵌源；公共发布构建恒为空 */
function internalCatPawUrl(): string {
  if (process.env.MOVIESMX_INTERNAL !== '1') return ''
  const file = resolve(process.cwd(), '.internal-sources.json')
  if (!existsSync(file)) {
    console.warn('[internal] 未找到 .internal-sources.json，本次工程版不注入内嵌源')
    return ''
  }
  try {
    const data = JSON.parse(readFileSync(file, 'utf8')) as { catpaw?: unknown }
    return typeof data.catpaw === 'string' && /^https?:\/\//i.test(data.catpaw.trim()) ? data.catpaw.trim() : ''
  } catch (err) {
    console.warn(`[internal] 读取 .internal-sources.json 失败：${(err as Error).message}`)
    return ''
  }
}

const internalCatPaw = internalCatPawUrl()

export default defineConfig({
  root: 'src/renderer',
  envDir: resolve('.'),
  base: './',
  define: {
    __INTERNAL_CATPAW_URL__: JSON.stringify(internalCatPaw)
  },
  resolve: {
    alias: {
      '@': resolve('src/renderer/src'),
      '@shared': resolve('src/shared'),
      '@native': resolve('src/native')
    }
  },
  plugins: [react()],
  build: {
    outDir: resolve('www'),
    emptyOutDir: true,
    target: 'chrome110'
  }
})
