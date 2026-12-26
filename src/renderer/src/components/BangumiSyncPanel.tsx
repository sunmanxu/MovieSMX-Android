import { useEffect, useRef, useState } from 'react'
import type { BangumiSyncPriority, BangumiSyncState } from '@shared/types'
import { Icon } from '@/components/Icon'
import { toast, updateSettings, useStore } from '@/store'

const AUTH_URL = 'https://next.bgm.tv/demo/access-token'

const PRIORITIES: { v: BangumiSyncPriority; label: string; hint: string }[] = [
  { v: 0, label: '本地优先', hint: '两边状态冲突时，以本机状态更新 Bangumi' },
  { v: 1, label: 'Bangumi 优先', hint: '两边状态冲突时，用 Bangumi 的状态更新本机' },
  { v: 2, label: '最新优先', hint: '比较两边的更新时间，较新的覆盖较旧的' }
]

function fmtSyncTime(ts: number | undefined): string {
  if (!ts) return '还没同步过'
  return new Date(ts).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  })
}

export function BangumiSyncPanel(): JSX.Element {
  const settings = useStore((s) => s.settings)
  const [syncState, setSyncState] = useState<BangumiSyncState | null>(null)
  const [tokenDraft, setTokenDraft] = useState('')
  const [showToken, setShowToken] = useState(false)
  const [busy, setBusy] = useState(false)
  const [toggling, setToggling] = useState(false)
  const [note, setNote] = useState('')
  const [noteError, setNoteError] = useState(false)
  const wasSyncing = useRef(false)

  useEffect(() => {
    let alive = true
    void window.api.bangumi
      .status()
      .then((st) => {
        if (alive) setSyncState(st)
      })
      .catch(() => undefined)
    const off = window.api.bangumi.onEvent((event) => {
      const nowSyncing = event.state.syncing
      if (wasSyncing.current && !nowSyncing) {
        // 同步落盘后刷新一次本机设置缓存
        updateSettings({})
      }
      wasSyncing.current = nowSyncing
      if (!alive) return
      setSyncState(event.state)
      if (!nowSyncing && event.state.lastError) {
        setNote(event.state.lastError)
        setNoteError(true)
      }
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  const connected = Boolean(syncState?.connected)
  const username = syncState?.username || settings.bangumiUsername || ''
  const autoSync = syncState ? syncState.enabled : settings.bangumiSyncEnable === true
  const priority: BangumiSyncPriority =
    (syncState?.priority ?? settings.bangumiSyncPriority ?? 0) as BangumiSyncPriority
  const lastSyncAt = syncState?.lastSyncAt ?? settings.bangumiSyncAt ?? 0
  const syncing = Boolean(syncState?.syncing)
  const progress = syncState?.progress
  const progressPct =
    progress && progress.total > 0 ? Math.min(100, Math.round((progress.current / progress.total) * 100)) : 0

  const openAuth = (): void => {
    void window.api.openExternal(AUTH_URL)
  }

  const verifyToken = async (): Promise<void> => {
    const token = tokenDraft.trim()
    if (!token) {
      setNote('先粘贴 Bangumi Access Token')
      setNoteError(true)
      return
    }
    if (busy) return
    setBusy(true)
    setNote('')
    setNoteError(false)
    try {
      const r = await window.api.bangumi.saveToken(token)
      if (r.ok) {
        setTokenDraft('')
        setShowToken(false)
        updateSettings({})
        setNote(`验证成功，已连接${r.username ? ` @${r.username}` : ''}`)
        setNoteError(false)
        toast(`Bangumi 验证成功${r.username ? `：@${r.username}` : ''}`)
        setSyncState(await window.api.bangumi.status())
      } else {
        setNote(r.error || '验证失败')
        setNoteError(true)
      }
    } catch (e) {
      setNote((e as Error)?.message || '验证失败')
      setNoteError(true)
    } finally {
      setBusy(false)
    }
  }

  const toggleEnabled = async (): Promise<void> => {
    if (!connected || toggling || syncing) return
    const next = !autoSync
    setToggling(true)
    try {
      const r = await window.api.bangumi.setEnabled(next)
      if (!r.ok) {
        setNote(r.error || '设置自动同步失败')
        setNoteError(true)
        return
      }
      updateSettings({ bangumiSyncEnable: next })
      setSyncState(await window.api.bangumi.status())
      setNote(next ? '自动同步已开启：修改追番状态会立刻写回 Bangumi' : '自动同步已关闭：修改只写本地')
      setNoteError(false)
    } catch (e) {
      setNote((e as Error)?.message || '设置自动同步失败')
      setNoteError(true)
    } finally {
      setToggling(false)
    }
  }

  const changePriority = async (v: BangumiSyncPriority): Promise<void> => {
    if (v === priority) return
    try {
      const next = await window.api.bangumi.setPriority(v)
      updateSettings({ bangumiSyncPriority: v })
      if (next) setSyncState(next)
      else setSyncState(await window.api.bangumi.status())
      setNote(`同步偏好已保存：${PRIORITIES.find((p) => p.v === v)?.label || ''}`)
      setNoteError(false)
    } catch (e) {
      setNote((e as Error)?.message || '保存同步偏好失败')
      setNoteError(true)
    }
  }

  const runSync = async (): Promise<void> => {
    if (syncing) return
    wasSyncing.current = true
    setNote('')
    setNoteError(false)
    try {
      const r = await window.api.bangumi.syncNow()
      if (r.state) setSyncState(r.state)
      if (r.ok) {
        const parts: string[] = []
        if (r.uploaded) parts.push(`上传 ${r.uploaded} 条`)
        if (r.downloaded) parts.push(`补入 ${r.downloaded} 条`)
        const text = parts.length ? `同步完成：${parts.join('，')}` : '同步完成，本地和 Bangumi 已一致'
        setNote(text)
        setNoteError(false)
        toast(`Bangumi ${text}`)
      } else {
        setNote(r.error || '同步失败')
        setNoteError(true)
      }
      updateSettings({})
    } catch (e) {
      setNote((e as Error)?.message || '同步失败')
      setNoteError(true)
    } finally {
      wasSyncing.current = false
      try {
        setSyncState(await window.api.bangumi.status())
      } catch {
        /* ignore */
      }
    }
  }

  const logout = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setNote('')
    setNoteError(false)
    try {
      const r = await window.api.bangumi.logout()
      if (!r.ok) {
        setNote(r.error || '退出账号失败')
        setNoteError(true)
        return
      }
      setTokenDraft('')
      setShowToken(false)
      updateSettings({})
      setSyncState(await window.api.bangumi.status())
      setNote('已退出 Bangumi 账号，本地追番记录已保留')
      setNoteError(false)
      toast('已退出 Bangumi 账号')
    } catch (e) {
      setNote((e as Error)?.message || '退出账号失败')
      setNoteError(true)
    } finally {
      setBusy(false)
    }
  }

  const statusText = syncing ? progress?.message || '正在同步 Bangumi 追番…' : ''

  return (
    <div className="panel bgm-settings">
      <div className="bgm-set-head">
        <div className="bgm-set-title">
          <span className={`db-dot${connected ? ' is-on' : ''}`} />
          <span className="bgm-set-name">Bangumi 同步</span>
          <span className={`bgm-account${connected ? ' is-on' : ''}`}>
            {connected ? `@${username}` : '未连接 Bangumi 账号'}
          </span>
        </div>
        {connected ? (
          <button type="button" className="btn btn-sm" disabled={busy || syncing} onClick={() => void logout()}>
            退出账号
          </button>
        ) : null}
      </div>

      <div className="bgm-set-block">
        <div className="bgm-set-label">Access Token</div>
        <div className="bgm-token-row">
          <input
            type={showToken ? 'text' : 'password'}
            className="input bgm-token-input"
            value={tokenDraft}
            onChange={(e) => setTokenDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void verifyToken()
            }}
            placeholder={connected ? '已保存 Token，重新粘贴可更换' : '粘贴 Bangumi Access Token'}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            disabled={busy}
            aria-label="Bangumi Access Token"
          />
          <button
            type="button"
            className="btn btn-sm bgm-token-eye"
            onClick={() => setShowToken((v) => !v)}
            aria-label={showToken ? '隐藏 Token' : '显示 Token'}
            title={showToken ? '隐藏 Token' : '显示 Token'}
          >
            {showToken ? '隐藏' : '显示'}
          </button>
        </div>
        <div className="bgm-set-actions">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy || !tokenDraft.trim()}
            onClick={() => void verifyToken()}
          >
            {busy ? <span className="spin" /> : <Icon name="check" size={14} />}
            {busy ? '验证中…' : '验证并保存'}
          </button>
          <button type="button" className="btn btn-sm" onClick={openAuth}>
            <Icon name="external" size={14} /> 获取授权码
          </button>
        </div>
        <div className="cookie-note bgm-token-hint">
          Token 只保存在本机应用设置中，不写入源码或安装包，也不会随备份导出；打开授权码页面登录 Bangumi 后复制 Token 回来验证即可。
        </div>
      </div>

      <div className="kv bgm-set-kv">
        <div className="kv-key">自动同步追番</div>
        <div className="kv-value">
          <button
            type="button"
            role="switch"
            aria-checked={autoSync}
            aria-label="自动同步追番"
            className={`switch${autoSync ? ' on' : ''}`}
            disabled={!connected || toggling || syncing}
            onClick={() => void toggleEnabled()}
          >
            <span />
          </button>
          <span className="muted kv-inline-hint">
            {!connected
              ? '先验证并保存 Token 后才能开启'
              : autoSync
                ? '修改追番状态时立刻写回 Bangumi'
                : '默认关闭；关闭时只写本地'}
          </span>
        </div>
      </div>

      <div className="bgm-set-block">
        <div className="bgm-set-label">同步偏好</div>
        <div className="seg seg-sm bgm-priority" role="group" aria-label="同步偏好">
          {PRIORITIES.map((p) => (
            <button
              key={p.v}
              type="button"
              className={priority === p.v ? 'on' : ''}
              onClick={() => void changePriority(p.v)}
            >
              {p.label}
            </button>
          ))}
        </div>
        <div className="cookie-note bgm-priority-hint">
          {PRIORITIES.find((p) => p.v === priority)?.hint || PRIORITIES[0].hint}
        </div>
      </div>

      <div className="bgm-set-block">
        <div className="bgm-set-label">手动同步</div>
        <div className="bgm-set-actions">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={!connected || syncing}
            onClick={() => void runSync()}
          >
            {syncing ? <span className="spin" /> : <Icon name="repeat" size={14} />}
            {syncing ? '同步中…' : '立即同步追番'}
          </button>
          <span className="muted bgm-last-sync">上次同步：{fmtSyncTime(lastSyncAt)}</span>
        </div>
        {syncing ? (
          <div className="bgm-sync-progress bgm-set-progress">
            <div className="bgm-progress-track">
              <span style={{ width: progress?.total ? `${progressPct}%` : '35%' }} />
            </div>
            <span>
              {statusText}
              {progress && progress.total > 0 ? `（${progress.current}/${progress.total}）` : ''}
            </span>
          </div>
        ) : null}
        <div className="cookie-note bgm-sync-note">仅同步追番状态（想看 / 看过 / 在看 / 搁置 / 抛弃），不会改评分、评论和单集进度。</div>
      </div>

      {note ? (
        <div className={`bk-note${noteError ? ' is-error' : ''}`} role={noteError ? 'alert' : 'status'}>
          {note}
        </div>
      ) : !syncing && syncState?.lastError ? (
        <div className="bk-note is-error" role="alert">
          {syncState.lastError}
        </div>
      ) : null}
    </div>
  )
}