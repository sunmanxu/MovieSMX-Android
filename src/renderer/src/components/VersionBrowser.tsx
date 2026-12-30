import { useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '@/components/Icon'
import type { ReleaseItem, ReleaseList, ReleaseRepo } from '@shared/types'
import { copyToClipboard } from '@native/shell'

const TV_REPO_URL = 'https://github.com/sunmanxu/MovieSMX-TV'

/** 手机直连 GitHub 的 release 域名常常打不开，镜像线路国内能直接下 */
function mirrorOf(url: string): string {
  return `https://gh-proxy.com/${url}`
}

function fmtMb(n?: number): string {
  if (!n) return ''
  const mb = n / 1048576
  return `${mb >= 100 ? mb.toFixed(0) : mb.toFixed(1)} MB`
}

function fmtDay(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** 简易 Markdown 清洗：版本说明里常见的粗体 / 行内代码 / 链接，转成干净文本 */
function cleanInline(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .trim()
}

type NoteLine =
  | { kind: 'h'; text: string }
  | { kind: 'li'; text: string }
  | { kind: 'p'; text: string }

function parseNotes(raw: string): NoteLine[] {
  const out: NoteLine[] = []
  for (const line of raw.replace(/\r\n/g, '\n').split('\n')) {
    const s = line.trim()
    if (!s) continue
    if (/^-{3,}$/.test(s) || /^\*{3,}$/.test(s)) continue
    const heading = /^#{1,4}\s+(.+)$/.exec(s)
    if (heading) {
      out.push({ kind: 'h', text: cleanInline(heading[1]) })
      continue
    }
    const bullet = /^[-*•]\s+(.+)$/.exec(s)
    if (bullet) {
      out.push({ kind: 'li', text: cleanInline(bullet[1]) })
      continue
    }
    out.push({ kind: 'p', text: cleanInline(s) })
  }
  return out
}

function notesUrlOf(it: ReleaseItem): string {
  return it.assetUrl || it.apkUrl || ''
}

export function VersionBrowser({
  rel,
  relBusy,
  currentVersion,
  onBack,
  onRefresh
}: {
  rel: Record<ReleaseRepo, ReleaseList | null>
  relBusy: boolean
  currentVersion?: string
  onBack: () => void
  onRefresh: () => void
}): JSX.Element {
  /* 安卓端默认看安卓版，Windows 放旁边随时切换 */
  const [platform, setPlatform] = useState<ReleaseRepo>('phone')
  const [selected, setSelected] = useState<Record<ReleaseRepo, string>>({ pc: '', phone: '' })
  const [copiedTag, setCopiedTag] = useState('')
  const timer = useRef(0)

  useEffect(() => {
    return () => window.clearTimeout(timer.current)
  }, [])

  /* 列表加载 / 刷新后：旧选择还在就保留，否则回到最新版 */
  useEffect(() => {
    setSelected((prev) => {
      const next = { ...prev }
      let changed = false
      for (const repo of ['pc', 'phone'] as ReleaseRepo[]) {
        const items = rel[repo]?.items ?? []
        const keep = items.some((it) => it.tag === prev[repo])
        const tag = keep ? prev[repo] : items[0]?.tag ?? ''
        if (tag !== prev[repo]) {
          next[repo] = tag
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [rel])

  const list = rel[platform]
  const items = list?.items ?? []
  const selectedTag = selected[platform]
  const activeIndex = Math.max(
    0,
    items.findIndex((it) => it.tag === selectedTag)
  )
  const active = items[activeIndex]
  const isLatest = activeIndex === 0
  const assetUrl = active ? notesUrlOf(active) : ''
  const notes = useMemo(() => parseNotes(active?.notes || ''), [active?.notes])

  const latestTag = (repo: ReleaseRepo): string => {
    const data = rel[repo]
    if (data === null) return '查询中'
    return data.items[0]?.tag ?? '—'
  }
  const versionCount = (repo: ReleaseRepo): number => rel[repo]?.items.length ?? 0

  async function copyLink(): Promise<void> {
    if (!active || !assetUrl) return
    const ok = await copyToClipboard(mirrorOf(assetUrl))
    if (!ok) return
    setCopiedTag(active.tag)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setCopiedTag(''), 1600)
  }

  function download(): void {
    if (!assetUrl) return
    window.api.openExternal(mirrorOf(assetUrl))
  }

  const metaParts = active
    ? [
        active.publishedAt ? `发布日期：${fmtDay(active.publishedAt)}` : '',
        'stable 渠道',
        platform === 'phone' && currentVersion ? `当前版本 v${currentVersion}` : '',
        fmtMb(active.size),
        typeof active.downloads === 'number' ? `下载 ${active.downloads} 次` : ''
      ].filter(Boolean)
    : []

  return (
    <div className="page settings-page versions-page">
      <div className="vb-head">
        <button type="button" className="vb-back" aria-label="返回设置" onClick={onBack}>
          <Icon name="chevron-left" size={22} />
        </button>
        <h1 className="vb-title">全部版本</h1>
        <div className="vb-platforms" aria-label="版本平台">
          {(
            [
              { id: 'pc' as const, label: 'Windows' },
              { id: 'phone' as const, label: '安卓版' }
            ]
          ).map((p) => {
            const count = versionCount(p.id)
            const on = platform === p.id
            return (
              <button
                key={p.id}
                type="button"
                role="tab"
                aria-selected={on}
                className={`vb-platform${on ? ' on' : ''}`}
                onClick={() => setPlatform(p.id)}
              >
                <span className="vb-platform-name">{p.label}</span>
                <span className="mono vb-platform-tag">{latestTag(p.id)}</span>
                {count ? <span className="vb-platform-count">{count}</span> : null}
              </button>
            )
          })}
          <button
            type="button"
            className="vb-platform vb-platform-tv"
            title="打开 MovieSMX-TV 仓库"
            aria-label="打开 TV 版 GitHub 仓库"
            onClick={() => void window.api.openExternal(TV_REPO_URL)}
          >
            <Icon name="tv" size={14} />
            <span className="vb-platform-name">TV版</span>
            <Icon name="external" size={11} />
          </button>
        </div>
        <button type="button" className="btn btn-sm vb-refresh" disabled={relBusy} onClick={onRefresh}>
          <Icon name="refresh" size={13} /> {relBusy ? '查询中…' : '刷新'}
        </button>
      </div>

      <div className="vb-shell">
        <aside className="vb-list" aria-label="版本列表">
          <div className="vb-list-head">
            <Icon name="download" size={14} />
            <span>版本分类</span>
          </div>
          {items.length ? (
            <div className="vb-versions" role="listbox" aria-label={`${platform === 'pc' ? 'Windows' : '安卓版'} 版本`}>
              {items.map((it, i) => {
                const on = it.tag === active?.tag
                return (
                  <button
                    key={it.tag}
                    type="button"
                    role="option"
                    aria-selected={on}
                    className={`vb-version${on ? ' on' : ''}`}
                    onClick={() => setSelected((prev) => ({ ...prev, [platform]: it.tag }))}
                  >
                    <span className="mono vb-version-tag">{it.tag}</span>
                    {i === 0 ? <span className="vb-latest">最新</span> : null}
                  </button>
                )
              })}
            </div>
          ) : (
            <div className="vb-list-empty muted">{list ? '没有可下载的版本' : '查询中…'}</div>
          )}
        </aside>

        <section className="vb-detail" aria-live="polite">
          {active ? (
            <>
              <div className="vb-detail-top">
                <div className="vb-detail-title">
                  <h2 className="vb-version-name">
                    {isLatest ? '最新版本' : '历史版本'}
                    <span className="mono vb-version-no">{active.tag}</span>
                  </h2>
                  <p className="vb-meta">
                    {metaParts.join(' · ')}
                    {list?.error ? <span className="vb-error"> · {list.error}</span> : null}
                  </p>
                </div>
                <div className="vb-actions">
                  <button
                    type="button"
                    className="btn btn-primary vb-download"
                    disabled={!assetUrl}
                    onClick={download}
                  >
                    <Icon name="download" size={14} /> 下载
                  </button>
                  <button type="button" className="btn vb-copy" disabled={!assetUrl} onClick={() => void copyLink()}>
                    {copiedTag === active.tag ? '已复制' : '复制链接'}
                  </button>
                </div>
              </div>

              <div className="vb-notes-card">
                {notes.length ? (
                  <div className="vb-notes">
                    {notes.map((n, i) => {
                      if (n.kind === 'h') {
                        return (
                          <h3 key={i} className={`vb-note-h${i === 0 ? ' is-first' : ''}`}>
                            {n.text}
                          </h3>
                        )
                      }
                      if (n.kind === 'li') {
                        return (
                          <div key={i} className="vb-note-li">
                            <span className="vb-note-dot" aria-hidden="true" />
                            <span>{n.text}</span>
                          </div>
                        )
                      }
                      return (
                        <p key={i} className="vb-note-p">
                          {n.text}
                        </p>
                      )
                    })}
                  </div>
                ) : (
                  <div className="vb-notes-empty muted">这个版本没有写更新说明</div>
                )}
              </div>
            </>
          ) : (
            <div className="vb-detail-empty">
              {list ? (
                <>
                  <p>{list.error || '没有可下载的版本'}</p>
                  {list.pageUrl ? (
                    <button type="button" className="btn btn-sm" onClick={() => window.api.openExternal(list.pageUrl)}>
                      去仓库
                    </button>
                  ) : null}
                </>
              ) : (
                <>
                  <span className="spin" />
                  <p>正在向 GitHub 要版本列表…</p>
                </>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  )
}