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
const foregroundSvg = svg.replace(
  /<rect x="0" y="0" width="1024" height="1024" rx="224" fill="#14161B"\/>\s*/,
  ''
)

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

console.log(`已同步 logo：应用内 2 张、启动器 ${densities.length} 套、启动图 ${splashFiles.length} 张`)