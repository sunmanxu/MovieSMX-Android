import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'

export default defineConfig({
  root: 'src/renderer',
  base: './',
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
