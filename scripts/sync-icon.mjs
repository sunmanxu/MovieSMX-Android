// 从桌面端同源的 logo SVG 生成安卓融合版所需全部图标与启动图。
// 用法：node scripts/sync-icon.mjs
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'

const root = process.cwd()
const svg = fs.readFileSync(path.join(root, 'assets/logo-source.svg'), 'utf8')
const res = path.join(root, 'android/app/src/main/res')

const iconSvg = svg
const roundSvg = svg.replace(
  '<rect x="0" y="0" width="1024" height="1024" rx="224" fill="#14161B"/>',
  '<circle cx="512" cy="512" r="512" fill="#14161B"/>'
)

// 自适应图标前景：系统只显示画布中央 72/108 区域，先把 M 缩进该可见区，
// 使最终显示出来的 M 仍为完整图标的约 68% 宽 × 62% 高，避免被圆形/圆角遮罩裁掉。
const markMatch = svg.match(/<g\b[^>]*>[\s\S]*?<\/g>/)
if (!markMatch) throw new Error('logo-source.svg 缺少 M 图形分组')
const markSvg = markMatch[0]
const foregroundSvg = svg
  .replace(/<rect x="0" y="0" width="1024" height="1024" rx="224" fill="#14161B"\/>\s*/, '')
  .replace(markSvg, `<g transform="translate(512 512) scale(${72 / 108}) translate(-512 -512)">${markSvg}</g>`)

// 同步生成自适应前景矢量 XML（108dp 画布，M 对齐最终可见区 72dp 内的 68% × 62%）
const transformMatch = markSvg.match(/scale\(([\d.]+)\)\s+translate\(-512\s+-([\d.]+)\)/)
if (!transformMatch) throw new Error('无法解析 M 图形变换')
const markScale = Number(transformMatch[1])
const markCenterY = Number(transformMatch[2])
const dpFactor = (markScale * 72) / 1024
const fmt = (n) => Number(n.toFixed(3)).toString()
const mapX = (x) => 54 + (x - 512) * dpFactor
const mapY = (y) => 54 + (y - markCenterY) * dpFactor
const parseAttrs = (str) =>
  Object.fromEntries([...str.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]))
const shapes = []
for (const match of markSvg.matchAll(/<(polygon|rect)\b([^>]*)\/>/g)) {
  const tag = match[1]
  const attrs = parseAttrs(match[2])
  if (tag === 'polygon') {
    const pts = attrs.points
      .trim()
      .split(/\s+/)
      .map((pair) => {
        const [x, y] = pair.split(',').map(Number)
        return `${fmt(mapX(x))},${fmt(mapY(y))}`
      })
    shapes.push({ fill: attrs.fill, d: `M${pts.join('L')}Z` })
  } else {
    const x = mapX(Number(attrs.x))
    const y = mapY(Number(attrs.y))
    const w = Number(attrs.width) * dpFactor
    const h = Number(attrs.height) * dpFactor
    const r = Number(attrs.rx || 0) * dpFactor
    const d =
      `M${fmt(x + r)},${fmt(y)}H${fmt(x + w - r)}` +
      `A${fmt(r)},${fmt(r)} 0 0 1 ${fmt(x + w)},${fmt(y + r)}` +
      `V${fmt(y + h - r)}A${fmt(r)},${fmt(r)} 0 0 1 ${fmt(x + w - r)},${fmt(y + h)}` +
      `H${fmt(x + r)}A${fmt(r)},${fmt(r)} 0 0 1 ${fmt(x)},${fmt(y + h - r)}` +
      `V${fmt(y + r)}A${fmt(r)},${fmt(r)} 0 0 1 ${fmt(x + r)},${fmt(y)}Z`
    shapes.push({ fill: attrs.fill, d })
  }
}
const foregroundXml = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
${shapes
  .map(
    (shape) =>
      `    <path\n        android:fillColor="${shape.fill}"\n        android:pathData="${shape.d}" />`
  )
  .join('\n')}
</vector>
`

const render = (source, size) =>
  sharp(Buffer.from(source), { density: 384 })
    .resize(size, size)
    .png()
    .toBuffer()

const write = async (file, buf) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, buf)
}

// 应用内 logo
await write(path.join(root, 'src/renderer/src/assets/logo-source.svg'), svg)
await write(path.join(root, 'src/renderer/src/assets/logo-128.png'), await render(iconSvg, 128))
await write(path.join(root, 'src/renderer/src/assets/logo-64.png'), await render(iconSvg, 64))
await write(path.join(root, 'assets/icon.png'), await render(iconSvg, 1024))

// 桌面启动器图标
const densities = [
  ['ldpi', 36, 81],
  ['mdpi', 48, 108],
  ['hdpi', 72, 162],
  ['xhdpi', 96, 216],
  ['xxhdpi', 144, 324],
  ['xxxhdpi', 192, 432]
]
for (const [density, iconSize, fgSize] of densities) {
  const dir = path.join(res, `mipmap-${density}`)
  await write(path.join(dir, 'ic_launcher.png'), await render(iconSvg, iconSize))
  await write(path.join(dir, 'ic_launcher_round.png'), await render(roundSvg, iconSize))
  await write(path.join(dir, 'ic_launcher_foreground.png'), await render(foregroundSvg, fgSize))
  await write(
    path.join(dir, 'ic_launcher_background.png'),
    await sharp({
      create: { width: fgSize, height: fgSize, channels: 4, background: '#14161B' }
    })
      .png()
      .toBuffer()
  )
}
await write(path.join(res, 'drawable-v24/ic_launcher_foreground.xml'), foregroundXml)

// 启动图：沿用旧图原比例（短边 1/5 居中）铺新 logo，背景保持亮/暗主题
const splashFiles = []
const walk = (dir) => {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name)
    if (ent.isDirectory()) walk(p)
    else if (ent.name === 'splash.png') splashFiles.push(p)
  }
}
walk(res)
for (const file of splashFiles) {
  const meta = await sharp(file).metadata()
  const size = Math.round(Math.min(meta.width, meta.height) / 5)
  const bg = file.includes('night') ? '#111111' : '#FFFFFF'
  const logo = await render(iconSvg, size)
  const buf = await sharp({
    create: { width: meta.width, height: meta.height, channels: 4, background: bg }
  })
    .composite([
      {
        input: logo,
        left: Math.round((meta.width - size) / 2),
        top: Math.round((meta.height - size) / 2)
      }
    ])
    .png()
    .toBuffer()
  await write(file, buf)
}

console.log(`已同步 logo：应用内 2 张、启动器 ${densities.length} 套、前景矢量 1 个、启动图 ${splashFiles.length} 张`)