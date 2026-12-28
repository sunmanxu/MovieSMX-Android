import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Site, SiteHealth, Subscription } from '@shared/types'
import { Icon } from '@/components/Icon'
import { toast, updateSettings, useStore } from '@/store'

function kindLabel(site: Site): string {
  switch (site.kind) {
    case 'm3u':
      return 'M3U 列表'
    case 'drpy':
    case 'catvod':
    case 'xbpq':
      return '脚本源'
    case 'catpaw':
      return '猫源'
    case 'jar':
      return 'Java Spider'
    case 'html':
      return '网页规则'
    case 'bili':
      return '哔哩源'
    default:
      return 'CMS 采集'
  }
}

function fmtWhen(ts?: number): string {
  if (!ts) return '未测'
  const d = new Date(ts)
  const now = new Date()
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  if (d.toDateString() === now.toDateString()) return `今天 ${hm}`
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${hm}`
}

function shortText(text?: string, max = 80): string {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!t) return ''
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

interface RowStatus {
  cls: 'ok' | 'warn' | 'bad' | 'unknown' | 'skip'
  text: string
}

function statusOf(h?: SiteHealth): RowStatus {
  if (!h || !h.checkedAt) return { cls: 'unknown', text: '未检测' }
  if (h.skipped) {
    if (h.runtime === 'node') return { cls: 'skip', text: '脚本源 · 按需启动' }
    return { cls: 'skip', text: '非 CMS 源 · 跳过' }
  }
  if (h.runtime === 'java' && h.runtimeOk === false) return { cls: 'bad', text: 'Java 运行时不可用' }
  if (h.apiOk === false) return { cls: 'bad', text: h.runtime === 'java' ? 'Java Spider 失败' : h.runtime === 'html' ? '网页规则失败' : '接口不通' }
  if (h.apiOk && h.playOk === false) return { cls: 'bad', text: '接口通 · 播放失败' }
  if (h.apiOk && h.playOk === true) return { cls: 'ok', text: '可播' }
  if (h.apiOk) return { cls: 'ok', text: h.runtime === 'java' ? 'Java Spider 可用' : h.runtime === 'html' ? '网页规则可用' : '接口通 · 暂无播放样本' }
  return { cls: 'bad', text: '不可用' }
}

export function SourceHealthPanel({ subs }: { subs: Subscription[] }): JSX.Element {
  const autoHide = useStore((s) => s.settings.sourceHealthAutoHide !== false)
  const [list, setList] = useState<SiteHealth[]>([])
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [runtime, setRuntime] = useState<Awaited<ReturnType<typeof window.api.subs.runtime>> | null>(null)
  const [progress, setProgress] = useState<{ done: number; total: number; name: string }>({
    done: 0,
    total: 0,
    name: ''
  })

  const refreshRuntime = useCallback(async (): Promise<void> => {
    try {
      setRuntime(await window.api.subs.runtime())
    } catch {
      setRuntime(null)
    }
  }, [])

  const rows = useMemo(
    () =>
      subs
        .filter((s) => s.enabled)
        .flatMap((sub) =>
          sub.sites
            .filter((site) => site.enabled)
            .map((site) => ({ site, sub }))
        ),
    [subs]
  )

  const reload = useCallback(async (): Promise<void> => {
    try {
      const saved = await window.api.subs.health()
      setList(saved || [])
    } catch {
      /* 读不到就显示未检测 */
    } finally {
      setLoaded(true)
    }
  }, [])

  useEffect(() => {
    void reload()
    void refreshRuntime()
  }, [reload, refreshRuntime, subs])

  const byId = useMemo(() => new Map(list.map((h) => [h.id, h])), [list])

  const disabledCount = useMemo(
    () => subs.filter((s) => s.enabled).flatMap((s) => s.sites).filter((s) => Boolean(s.disabledReason)).length,
    [subs]
  )

  const stats = useMemo(() => {
    let tested = 0
    let ok = 0
    let bad = 0
    let hidden = 0
    let skipped = disabledCount
    for (const { site } of rows) {
      const h = byId.get(site.id)
      if (!h?.checkedAt) continue
      if (h.skipped) {
        skipped++
        continue
      }
      tested++
      if (h.ok) ok++
      else bad++
      if (h.autoHidden) hidden++
    }
    return { tested, ok, bad, hidden, skipped, total: rows.length + disabledCount }
  }, [rows, byId, disabledCount])

  const runCheck = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setProgress({ done: 0, total: rows.length, name: '' })
    try {
      const result = await window.api.subs.checkHealth((done, total, current) => {
        setProgress({ done, total, name: current.name })
        setList((prev) => {
          const next = new Map(prev.map((h) => [h.id, h]))
          next.set(current.id, current)
          return [...next.values()]
        })
      })
      setList(result || [])
      const tested = (result || []).filter((h) => !h.skipped)
      const ok = tested.filter((h) => h.ok).length
      const hidden = tested.filter((h) => h.autoHidden).length
      const skipped = disabledCount + (result || []).filter((h) => h.skipped).length
      toast(`测源完成：可用 ${ok} / 共 ${stats.total} 站点${skipped ? `，跳过 ${skipped}` : ''}${hidden ? `，已自动隐藏 ${hidden} 个` : ''}`)
      void refreshRuntime()
    } catch (e) {
      toast(`测源失败：${(e as Error)?.message || '未知错误'}`)
      await reload()
    } finally {
      setBusy(false)
    }
  }

  const restore = async (id: string, name: string): Promise<void> => {
    try {
      await window.api.subs.resetHealth(id)
      await reload()
      toast(`已恢复「${name}」，下次测源会重新评估`)
    } catch (e) {
      toast(`恢复失败：${(e as Error)?.message || '未知错误'}`)
    }
  }

  const pct = progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0

  /** 源列表卡片窗口高度：按当前排版实测约三条普通行的高度，行多时窗口内上下滑动 */
  const listRef = useRef<HTMLDivElement>(null)
  const [listHeight, setListHeight] = useState<number | null>(null)
  useEffect(() => {
    const el = listRef.current
    if (!el || !loaded || rows.length === 0) {
      setListHeight(null)
      return
    }
    const measure = (): void => {
      const items = Array.from(el.querySelectorAll<HTMLElement>('.src-health-row'))
      if (!items.length) return
      const sample = items
        .slice(0, 5)
        .map((n) => n.getBoundingClientRect().height)
        .filter((h) => h > 0)
      if (!sample.length) return
      const rowH = Math.min(...sample)
      const gap = 8
      const pad = 8 * 2
      const raw = Math.round(rowH * 3 + gap * 2 + pad)
      setListHeight(Math.max(220, Math.min(raw, 430)))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [loaded, rows.length, busy])

  return (
    <div className="src-health-panel">
      <div className="src-health-head">
        <div className="src-health-head-text">
          <div className="src-health-title">
            片源健康
            <span className="muted">接口测活 · 播放命中率 · 自动降权</span>
          </div>
          <div className="src-health-summary">
            {stats.total === 0
              ? '还没有启用中的订阅源'
              : stats.tested === 0
                ? `共 ${stats.total} 站点${stats.skipped ? ` · 跳过 ${stats.skipped}` : ''}，还没测过，点右边开始体检`
                : `可用 ${stats.ok} / 共 ${stats.total} 站点 · 不可用 ${stats.bad} · 跳过 ${stats.skipped}${stats.hidden ? ` · 自动隐藏 ${stats.hidden}` : ''}`}
          </div>
          <div className="src-health-summary src-health-runtime" title={runtime?.java?.error || runtime?.java?.path || 'Java Spider 运行时'}>
            运行时：Java Spider{' '}
            {runtime
              ? runtime.java.ok
                ? `已就绪${runtime.java.version ? `（${runtime.java.version}）` : ''}`
                : `不可用${runtime.java.error ? `：${shortText(runtime.java.error, 36)}` : ''}`
              : '检测中…'}{' '}
            · JS Node {runtime?.node?.ok ? '就绪' : '未就绪'} · HTML 规则 {runtime?.html?.ok ? '就绪' : '未就绪'}
          </div>
        </div>
        <button
          type="button"
          className="btn btn-sm btn-primary src-health-run"
          disabled={busy || rows.length === 0}
          onClick={() => void runCheck()}
        >
          {busy ? <span className="spin" /> : <Icon name="toolbox" size={14} />}
          {busy ? '测源中…' : '一键批量测源 / 测速'}
        </button>
      </div>

      <div className="src-health-switch-row">
        <div className="src-health-switch-label">
          <span>长期不可用自动隐藏</span>
          <span className="muted">连续 2 次测活失败自动隐藏并降权；之后播放成功会自动恢复</span>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={autoHide}
          aria-label="长期不可用自动隐藏"
          title={autoHide ? '长期不可用自动隐藏：开' : '长期不可用自动隐藏：关'}
          className={`switch${autoHide ? ' on' : ''}`}
          onClick={() => {
            updateSettings({ sourceHealthAutoHide: !autoHide })
            toast(!autoHide ? '已开启自动隐藏：长期不可用的源会降权并隐藏' : '已关闭自动隐藏：所有源仍参与搜索')
          }}
        >
          <span />
        </button>
      </div>

      {busy ? (
        <div className="src-health-progress">
          <div className="src-health-bar">
            <span style={{ width: `${pct}%` }} />
          </div>
          <div className="muted">
            正在测源 {progress.done}/{progress.total || rows.length}
            {progress.name ? ` · ${progress.name}` : ' · 准备中'}
          </div>
        </div>
      ) : null}

      {!loaded ? (
        <div className="muted src-health-empty">正在读取上次测活结果…</div>
      ) : rows.length === 0 ? (
        <div className="muted src-health-empty">当前没有启用中的订阅源。可先在下面添加订阅，或开启「空壳模式」只用本地 / NAS 片库。</div>
      ) : (
        <div
          className="src-health-list"
          ref={listRef}
          style={listHeight ? { maxHeight: listHeight } : undefined}
        >
          {rows.map(({ site, sub }) => {
            const h = byId.get(site.id)
            const st = statusOf(h)
            const hit =
              h && (h.playAttempts ?? 0) > 0
                ? `${Math.round((h.hitRate ?? 0) * 100)}%（${h.playHits ?? 0}/${h.playAttempts ?? 0}）`
                : '暂无样本'
            const api = h?.skipped
              ? h.runtime === 'node'
                ? '跳过（JS 脚本源按需启动）'
                : '跳过（非 CMS 源）'
              : !h?.checkedAt
                ? '未测'
                : h.apiOk
                  ? `通 ${Math.round(h.apiMs ?? 0)} ms`
                  : h.apiError || '连接失败'
            const err =
              h?.apiOk === false
                ? h.apiError
                : h?.playOk === false
                  ? h.playError
                  : h?.autoHidden && !h?.apiOk
                    ? h?.apiError
                    : ''
            return (
              <div
                key={site.id}
                className={`src-health-row${h?.autoHidden ? ' is-auto-hidden' : ''}${st.cls === 'bad' ? ' is-bad' : ''}`}
              >
                <div className="src-health-row-main">
                  <span className={`src-health-dot ${st.cls}`} />
                  <div className="src-health-name-wrap">
                    <div className="src-health-name-line">
                      <span className="src-health-name">{site.name}</span>
                      <span className={`src-health-tag ${st.cls}`}>{st.text}</span>
                      {h?.autoHidden ? <span className="src-health-tag hidden">已自动隐藏</span> : null}
                      {h?.skipped ? <span className="src-health-tag skip">{kindLabel(site)}</span> : null}
                    </div>
                    <div className="src-health-sub">
                      {sub.name} · {kindLabel(site)}
                      {h?.runtimeError ? ` · ${shortText(h.runtimeError, 42)}` : ''}
                    </div>
                  </div>
                  {h?.autoHidden ? (
                    <button
                      type="button"
                      className="btn btn-sm src-health-restore"
                      onClick={() => void restore(site.id, site.name)}
                    >
                      恢复显示
                    </button>
                  ) : null}
                </div>
                <div className="src-health-meta">
                  <span>最近测活：{fmtWhen(h?.checkedAt)}</span>
                  <span>接口：{api}</span>
                  <span>播放命中：{hit}</span>
                  {h?.playSampleName ? (
                    <span>
                      采样：《{shortText(h.playSampleName, 24)}》
                      {h.playOk === true ? ' 可播' : h.playOk === false ? ' 失败' : ''}
                    </span>
                  ) : null}
                </div>
                {err ? <div className="src-health-err">失败原因：{shortText(err, 160)}</div> : null}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}