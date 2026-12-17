import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { AiChatMessage } from '@shared/types'
import { Icon } from '@/components/Icon'
import { toast, updateSettings, useStore } from '@/store'

const GREET = '告诉我想看什么，比如「推荐几部 2024 年高分悬疑片，4K 优先」「找周星驰的喜剧，不要枪版」，我来帮你挑片并直接找到片源。'

export function Ai(): JSX.Element {
  const navigate = useNavigate()
  const settings = useStore((s) => s.settings)
  const [messages, setMessages] = useState<AiChatMessage[]>([{ role: 'assistant', content: GREET }])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [showCfg, setShowCfg] = useState(!settings.aiKey)
  const [base, setBase] = useState(settings.aiBase || 'https://api.deepseek.com/v1')
  const [key, setKey] = useState(settings.aiKey || '')
  const [model, setModel] = useState(settings.aiModel || 'deepseek-chat')
  const listRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    setBase(settings.aiBase || 'https://api.deepseek.com/v1')
    setKey(settings.aiKey || '')
    setModel(settings.aiModel || 'deepseek-chat')
  }, [settings.aiBase, settings.aiKey, settings.aiModel])

  useEffect(() => {
    if (!settings.aiKey) setShowCfg(true)
  }, [settings.aiKey])

  useEffect(() => {
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages, sending])

  const saveCfg = (): void => {
    updateSettings({ aiBase: base.trim() || 'https://api.deepseek.com/v1', aiKey: key.trim(), aiModel: model.trim() || 'deepseek-chat' })
    toast(key.trim() ? 'AI 设置已保存' : '已清空 API Key')
    if (key.trim()) setShowCfg(false)
  }

  const send = async (text?: string): Promise<void> => {
    const q = (text ?? input).trim()
    if (!q || sending) return
    if (!settings.aiKey?.trim()) {
      setShowCfg(true)
      toast('先填写 AI API Key')
      return
    }
    setInput('')
    const history = messages.filter((m) => !(m.role === 'assistant' && m.content === GREET))
    const nextUser: AiChatMessage = { role: 'user', content: q }
    setMessages((prev) => [...prev, nextUser])
    setSending(true)
    try {
      const payload = [
        { role: 'system' as const, content: window.api.ai.systemPrompt() },
        ...history.map((m) => ({ role: m.role, content: m.content })),
        { role: 'user' as const, content: q }
      ]
      const r = await window.api.ai.chat(payload)
      if (!r.ok || !r.content) {
        const msg = r.error || 'AI 没有返回内容'
        setMessages((prev) => [...prev, { role: 'assistant', content: `请求失败：${msg}` }])
        toast(msg)
        return
      }
      const content = r.content
      setMessages((prev) => [...prev, { role: 'assistant', content, picks: [] }])
      const idx = messages.length + 1
      setSending(false)
      // 先展示文字，再异步把片名解析成可点击卡片
      void window.api.ai
        .resolvePicks(content)
        .then((picks) => {
          if (!picks || !picks.length) return
          setMessages((prev) => prev.map((m, i) => (i === idx ? { ...m, picks } : m)))
        })
        .catch(() => undefined)
    } catch (e) {
      const msg = (e as Error)?.message || 'AI 请求失败'
      setMessages((prev) => [...prev, { role: 'assistant', content: `请求失败：${msg}` }])
    } finally {
      setSending(false)
    }
  }

  const suggestions = useMemo(
    () => ['推荐几部 2024 年高分悬疑片，4K 优先', '找周星驰的喜剧，尽量高清不要枪版', '最近口碑好的科幻电影', '适合全家看的动画电影'],
    []
  )

  const openPick = (p: NonNullable<AiChatMessage['picks']>[number]): void => {
    if ((p as { siteId?: string }).siteId && (p as { vodId?: string }).vodId) {
      navigate(`/detail/${(p as { siteId: string }).siteId}/${(p as { vodId: string }).vodId}`, { state: p })
    } else {
      navigate(`/search?q=${encodeURIComponent(p.title)}`)
    }
  }

  return (
    <div className="page ai-page">
      <div className="page-head">
        <div>
          <h1>AI 找片</h1>
          <div className="page-sub">用自然语言描述想看的片子，AI 给出推荐并自动在订阅站点里匹配可播放片源</div>
        </div>
        <button type="button" className="btn" onClick={() => setShowCfg((v) => !v)}>
          <Icon name="settings" size={15} /> {showCfg ? '收起设置' : 'API 设置'}
        </button>
      </div>

      {showCfg ? (
        <div className="panel ai-cfg">
          <div className="ai-cfg-row">
            <label>API 地址</label>
            <input className="input" value={base} onChange={(e) => setBase(e.target.value)} placeholder="https://api.deepseek.com/v1" />
          </div>
          <div className="ai-cfg-row">
            <label>API Key</label>
            <input className="input" type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="sk-…" autoComplete="off" />
          </div>
          <div className="ai-cfg-row">
            <label>模型</label>
            <input className="input" value={model} onChange={(e) => setModel(e.target.value)} placeholder="deepseek-chat" />
          </div>
          <div className="ai-cfg-foot">
            <span className="muted">兼容 OpenAI 格式的服务都可以；Key 只保存在本机</span>
            <button type="button" className="btn btn-primary btn-sm" onClick={saveCfg}>
              保存
            </button>
          </div>
        </div>
      ) : null}

      <div className="ai-chat panel">
        <div className="ai-messages" ref={listRef}>
          {messages.map((m, i) => (
            <div key={i} className={`ai-msg is-${m.role}`}>
              <div className="ai-bubble">
                <div className="ai-text">{m.content}</div>
                {m.role === 'assistant' && m.picks === undefined && i > 0 && sending ? (
                  <div className="ai-picks-loading">
                    <span className="spin" /> 正在片源里匹配…
                  </div>
                ) : null}
                {m.picks && m.picks.length > 0 ? (
                  <div className="ai-picks">
                    {m.picks.map((p, j) => {
                      const vod = p as unknown as { siteId?: string; vodId?: string; pic?: string; name?: string; remarks?: string; year?: string }
                      return (
                        <button
                          key={`${p.title}-${j}`}
                          type="button"
                          className="ai-pick"
                          onClick={() => openPick(p)}
                          disabled={!vod.siteId}
                        >
                          <span className="ai-pick-pic">
                            {vod.pic ? <img src={vod.pic} alt="" loading="lazy" /> : <Icon name="play-circle" size={20} />}
                          </span>
                          <span className="ai-pick-info">
                            <span className="ai-pick-title">
                              {p.title}
                              {p.year ? <em> {p.year}</em> : null}
                            </span>
                            <span className="ai-pick-sub">
                              {vod.siteId ? vod.name || p.title : '未找到片源'}
                              {vod.remarks ? ` · ${vod.remarks}` : ''}
                            </span>
                            {p.reason ? <span className="ai-pick-reason">{p.reason}</span> : null}
                          </span>
                          <Icon name={vod.siteId ? 'chevron-right' : 'search'} size={16} />
                        </button>
                      )
                    })}
                  </div>
                ) : null}
              </div>
            </div>
          ))}
          {sending ? (
            <div className="ai-msg is-assistant">
              <div className="ai-bubble ai-typing">
                <span className="spin" /> 正在思考…
              </div>
            </div>
          ) : null}
        </div>

        {messages.length <= 1 ? (
          <div className="ai-suggest">
            {suggestions.map((s) => (
              <button key={s} type="button" className="ai-suggest-chip" onClick={() => void send(s)}>
                {s}
              </button>
            ))}
          </div>
        ) : null}

        <div className="ai-input-row">
          <textarea
            className="ai-input"
            rows={1}
            placeholder="描述你想看的片子…"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void send()
              }
            }}
          />
          <button type="button" className="btn btn-primary ai-send" disabled={sending || !input.trim()} onClick={() => void send()}>
            <Icon name="sparkle" size={16} /> 发送
          </button>
        </div>
      </div>
    </div>
  )
}