import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { getDeviceInfo, type DeviceInfo } from '@native/shell'
import { submitFeedback, type FeedbackKind } from '@native/feedback'
import { Icon } from './Icon'

const KINDS: { id: FeedbackKind; label: string }[] = [
  { id: 'bug', label: '问题反馈' },
  { id: 'feature', label: '功能建议' },
  { id: 'other', label: '其他' }
]

const MAX_CONTENT = 2000

function formatPlatform(d: DeviceInfo): string {
  const os = d.osVersion ? `Android ${d.osVersion}` : 'Android'
  const brand = d.manufacturer.trim()
  const model = d.model.trim()
  let device = [brand, model].filter(Boolean).join(' ')
  if (brand && model.toLowerCase().startsWith(brand.toLowerCase())) device = model
  return device ? `${os} / ${device}` : os
}

export function FeedbackDialog({
  version,
  onClose
}: {
  version: string
  onClose: () => void
}): JSX.Element {
  const [kind, setKind] = useState<FeedbackKind>('bug')
  const [content, setContent] = useState('')
  const [contact, setContact] = useState('')
  const [sending, setSending] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [device, setDevice] = useState<DeviceInfo | null>(null)
  const textRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    let alive = true
    void getDeviceInfo()
      .then((d) => {
        if (alive) setDevice(d)
      })
      .catch(() => {})
    const timer = window.setTimeout(() => textRef.current?.focus(), 80)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !sending) onClose()
    }
    const onBack = (e: Event): void => {
      if (sending) return
      e.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mx:back', onBack)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mx:back', onBack)
    }
  }, [sending, onClose])

  async function submit(): Promise<void> {
    if (sending) return
    const text = content.trim()
    if (text.length < 2) {
      setNotice({ kind: 'err', text: '请至少写 2 个字，方便我们定位问题' })
      return
    }
    if (text.length > MAX_CONTENT) {
      setNotice({ kind: 'err', text: `内容最多 ${MAX_CONTENT} 字，请精简后再试` })
      return
    }
    setSending(true)
    setNotice(null)
    try {
      let d = device
      if (!d) {
        try {
          d = await getDeviceInfo()
          setDevice(d)
        } catch {
          d = { osVersion: '', sdk: '', model: '', manufacturer: '', arch: '' }
        }
      }
      const r = await submitFeedback({
        kind,
        content: text,
        contact: contact.trim(),
        app: 'MovieSMX',
        version,
        platform: formatPlatform(d),
        arch: d.arch || 'arm64-v8a'
      })
      if (r.ok) {
        setContent('')
        setContact('')
        setNotice({
          kind: 'ok',
          text: r.id ? `反馈已提交，编号：${r.id}` : '反馈已提交，感谢你的反馈'
        })
      } else {
        setNotice({ kind: 'err', text: r.error || '提交失败，请稍后再试' })
      }
    } finally {
      setSending(false)
    }
  }

  return createPortal(
    <div
      className="upd-mask fb-mask"
      onClick={() => {
        if (!sending) onClose()
      }}
    >
      <div
        className="upd-panel fb-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="fb-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="upd-head fb-head">
          <h3 id="fb-title">意见反馈</h3>
          <button
            type="button"
            className="upd-x"
            aria-label="关闭意见反馈"
            title="关闭"
            disabled={sending}
            onClick={onClose}
          >
            <Icon name="close" size={15} />
          </button>
        </header>

        <div className="fb-body">
          <div className="fb-kinds" role="radiogroup" aria-label="反馈类型">
            {KINDS.map((k) => (
              <button
                key={k.id}
                type="button"
                role="radio"
                aria-checked={kind === k.id}
                className={`fb-kind${kind === k.id ? ' is-on' : ''}`}
                onClick={() => setKind(k.id)}
              >
                {k.label}
              </button>
            ))}
          </div>

          <textarea
            ref={textRef}
            className="fb-text"
            value={content}
            maxLength={MAX_CONTENT}
            placeholder="尽量写清楚：在哪个页面、做了什么操作、看到了什么。可以附上片名或设置项，方便定位。"
            aria-label="反馈内容"
            onChange={(e) => {
              setContent(e.target.value.slice(0, MAX_CONTENT))
              if (notice) setNotice(null)
            }}
          />

          <div className="fb-meta">
            <input
              className="fb-contact"
              type="text"
              value={contact}
              maxLength={120}
              placeholder="联系方式（选填，QQ / 邮箱）"
              aria-label="联系方式（选填）"
              onChange={(e) => {
                setContact(e.target.value)
                if (notice?.kind === 'err') setNotice(null)
              }}
            />
            <span className={`fb-count${content.length >= MAX_CONTENT ? ' is-full' : ''}`}>
              {content.length}/{MAX_CONTENT}
            </span>
          </div>

          {notice ? <div className={`fb-notice is-${notice.kind}`}>{notice.text}</div> : null}

          <div className="fb-foot">
            <span className="fb-note">
              会自动附带版本{version ? ` v${version}` : ''}和系统信息，不包含账号与播放记录。
            </span>
            <button
              type="button"
              className="btn btn-primary fb-submit"
              disabled={sending || content.trim().length < 2}
              onClick={() => void submit()}
            >
              {sending ? '提交中…' : '提交反馈'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}