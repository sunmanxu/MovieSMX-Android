import type { AppSettings, BackupPayload, FavoriteItem, FollowItem, HistoryItem, Subscription } from '@shared/types'
import { APP_VERSION } from './version'
import { followsStore, getSettings, libStore, setSettings, settingsStore, subsStore } from './stores'
import { exportDanmakuPicks, mergeDanmakuPicks, setDanmakuOnlyDandan } from './danmaku'
import { exportPrivacyData, importPrivacyData } from './privacy'
import { exportLocalVideos, importLocalVideos } from './localMedia'
import { exportDownloads, importDownloads } from './downloads'
import { saf } from './saf'
import { normalizeBlockedCatPawSubs } from './catPawPolicy'

export function buildBackup(): BackupPayload {
  const lib = libStore.get()
  const settings = { ...getSettings() }
  // Bangumi Token 只留在本机设置，不跟随备份文件导出
  delete settings.bangumiAccessToken
  delete settings.bangumiUsername
  return {
    app: 'MovieSMX-Android-融合版',
    version: APP_VERSION,
    at: Date.now(),
    settings,
    subs: subsStore.get(),
    library: { history: lib.history || [], favorites: lib.favorites || [] },
    follows: followsStore.get(),
    localVideos: exportLocalVideos(),
    downloads: exportDownloads(),
    privacy: exportPrivacyData(),
    danmakuPicks: exportDanmakuPicks()
  }
}

export async function exportBackup(): Promise<{ ok: boolean; name?: string; error?: string }> {
  try {
    const payload = buildBackup()
    const d = new Date()
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`
    const r = await saf.saveText({
      name: `moviesmx-backup-${stamp}.json`,
      mime: 'application/json',
      content: JSON.stringify(payload, null, 2)
    })
    return r.ok ? { ok: true, name: r.name } : { ok: false, error: r.error || '保存失败' }
  } catch (e) {
    return { ok: false, error: (e as Error)?.message || '导出失败' }
  }
}

export async function importBackup(): Promise<{ ok: boolean; message: string }> {
  try {
    const picked = await saf.pickFile({ mime: 'application/json' })
    if (!picked.ok || !picked.uri) return { ok: false, message: picked.error || '没有选择备份文件' }
    const read = await saf.readUriText({ uri: picked.uri })
    if (!read.ok || !read.content) return { ok: false, message: read.error || '读取备份失败' }
    let p: BackupPayload
    try {
      p = JSON.parse(read.content) as BackupPayload
    } catch {
      return { ok: false, message: '文件不是合法的 JSON 备份' }
    }
    if (!p || typeof p !== 'object' || (!p.settings && !p.subs && !p.library)) {
      return { ok: false, message: '备份文件里没有可识别的数据' }
    }
    let subsCount = 0
    let favCount = 0
    let histCount = 0
    let followCount = 0
    if (p.settings && typeof p.settings === 'object') {
      const patch = { ...(p.settings as unknown as Record<string, unknown>) }
      delete patch.bangumiAccessToken
      delete patch.bangumiUsername
      setSettings(patch as unknown as Partial<AppSettings>)
      await settingsStore.flush()
      setDanmakuOnlyDandan(p.settings.danmakuOnlyDandan === true)
    }
    if (Array.isArray(p.subs)) {
      const imported = normalizeBlockedCatPawSubs(p.subs as Subscription[])
      subsStore.set(imported)
      await subsStore.flush()
      subsCount = imported.length
    }
    if (p.library && typeof p.library === 'object') {
      const history = Array.isArray(p.library.history) ? (p.library.history as HistoryItem[]) : []
      const favorites = Array.isArray(p.library.favorites) ? (p.library.favorites as FavoriteItem[]) : []
      libStore.update((lib) => ({
        ...lib,
        history,
        favorites
      }))
      await libStore.flush()
      favCount = favorites.length
      histCount = history.length
    }
    if (Array.isArray(p.follows)) {
      followsStore.set(p.follows as FollowItem[])
      await followsStore.flush()
      followCount = p.follows.length
    }
    if (p.localVideos) await importLocalVideos(p.localVideos)
    if (p.downloads) await importDownloads(p.downloads)
    if (p.privacy) await importPrivacyData(p.privacy)
    if (p.danmakuPicks) mergeDanmakuPicks(p.danmakuPicks)
    return {
      ok: true,
      message: `恢复完成：${subsCount} 订阅 · ${favCount} 收藏 · ${histCount} 历史 · ${followCount} 追剧`
    }
  } catch (e) {
    return { ok: false, message: `恢复失败：${(e as Error)?.message || '未知错误'}` }
  }
}