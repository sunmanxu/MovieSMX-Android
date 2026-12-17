import { useCallback, useEffect, useMemo, useState } from 'react'
import type { FavoriteItem, HistoryItem, PrivacyStatus } from '@shared/types'
import { Icon } from '@/components/Icon'
import { loadSubs, toast, useStore } from '@/store'

export function Privacy(): JSX.Element {
  const subs = useStore((s) => s.subs)
  const [status, setStatus] = useState<PrivacyStatus | null>(null)
  const [favs, setFavs] = useState<FavoriteItem[]>([])
  const [hist, setHist] = useState<HistoryItem[]>([])
  const [hidden, setHidden] = useState<string[]>([])
  const [pin, setPin] = useState('')
  const [pin2, setPin2] = useState('')
  const [busy, setBusy] = useState(false)
  const [tab, setTab] = useState<'fav' | 'hist' | 'subs'>('fav')
  const [showChange, setShowChange] = useState(false)
  const [oldPin, setOldPin] = useState('')
  const [newPin, setNewPin] = useState('')
  const [resetPin, setResetPin] = useState('')

  const reload = useCallback(async () => {
    try {
      const st = await window.api.privacy.status()
      setStatus(st)
      if (st.unlocked) {
        const [f, h, hs] = await Promise.all([
          window.api.privacy.favorites(),
          window.api.privacy.history(),
          window.api.privacy.hiddenSubs()
        ])
        setFavs(f)
        setHist(h)
        setHidden(hs)
      } else {
        setFavs([])
        setHist([])
        setHidden([])
      }
    } catch (e) {
      toast((e as Error)?.message || '读取隐私空间失败')
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const cleanPin = (v: string): string => v.replace(/\D/g, '').slice(0, 8)

  const onSetup = async (): Promise<void> => {
    if (!/^\d{4,8}$/.test(pin)) {
      toast('密码需要 4-8 位数字')
      return
    }
    if (pin !== pin2) {
      toast('两次输入的密码不一致')
      return
    }
    setBusy(true)
    try {
      const r = await window.api.privacy.setup(pin)
      if (!r.ok) {
        toast(r.error || '设置失败')
        return
      }
      setPin('')
      setPin2('')
      toast('隐私空间已开启')
      await reload()
    } finally {
      setBusy(false)
    }
  }

  const onUnlock = async (): Promise<void> => {
    if (!pin) return
    setBusy(true)
    try {
      const r = await window.api.privacy.unlock(pin)
      if (!r.ok) {
        toast(r.error || '密码不对')
        return
      }
      setPin('')
      await reload()
    } finally {
      setBusy(false)
    }
  }

  const togglePrivateMode = async (): Promise<void> => {
    if (!status) return
    try {
      const r = await window.api.privacy.setPrivateMode(!status.privateMode)
      if (!r.ok) {
        toast(r.error || '操作失败')
        return
      }
      toast(r.privateMode ? '隐私观看模式已开启：之后的收藏和历史只进隐私空间' : '隐私观看模式已关闭')
      await reload()
    } catch (e) {
      toast((e as Error)?.message || '操作失败')
    }
  }

  const onChangePin = async (): Promise<void> => {
    if (!/^\d{4,8}$/.test(newPin)) {
      toast('新密码需要 4-8 位数字')
      return
    }
    const r = await window.api.privacy.changePin(oldPin, newPin)
    if (!r.ok) {
      toast(r.error || '修改失败')
      return
    }
    setOldPin('')
    setNewPin('')
    setShowChange(false)
    toast('密码已修改')
  }

  const onReset = async (): Promise<void> => {
    if (!resetPin) return
    if (!window.confirm('重置会清空隐私空间里的收藏、历史、隐藏订阅和密码，确定继续？')) return
    const r = await window.api.privacy.reset(resetPin)
    if (!r.ok) {
      toast(r.error || '密码不对')
      return
    }
    setResetPin('')
    toast('隐私空间已重置')
    await reload()
    await loadSubs()
  }

  const hiddenSet = useMemo(() => new Set(hidden), [hidden])

  const toggleHidden = async (id: string): Promise<void> => {
    try {
      const on = !hiddenSet.has(id)
      const r = await window.api.privacy.setSubHidden(id, on)
      if (!r.ok) {
        toast(r.error || '操作失败')
        return
      }
      setHidden((prev) => (on ? [...prev, id] : prev.filter((x) => x !== id)))
      await loadSubs()
      toast(on ? '已隐藏该订阅：首页/搜索/分类不再出现' : '已取消隐藏')
    } catch (e) {
      toast((e as Error)?.message || '操作失败')
    }
  }

  if (!status) {
    return (
      <div className="page privacy-page">
        <div className="state-line">
          <span className="spin" /> 正在读取隐私空间…
        </div>
      </div>
    )
  }

  return (
    <div className="page privacy-page">
      <div className="page-head">
        <div>
          <h1>隐私空间</h1>
          <div className="page-sub">用数字密码保护不想被别人看到的内容；隐藏的订阅不会出现在首页、分类和搜索里</div>
        </div>
        {status.unlocked ? (
          <button
            type="button"
            className="btn"
            onClick={async () => {
              await window.api.privacy.lock()
              toast('已锁定隐私空间')
              await reload()
            }}
          >
            <Icon name="lock" size={15} /> 立即锁定
          </button>
        ) : null}
      </div>

      {!status.configured ? (
        <div className="panel privacy-gate">
          <div className="privacy-gate-icon">
            <Icon name="lock" size={34} />
          </div>
          <div className="privacy-gate-title">设置隐私空间密码</div>
          <div className="privacy-gate-sub">4-8 位数字。密码只在本机保存（加盐哈希），忘记后只能通过重置清空隐私空间。</div>
          <input
            className="input privacy-pin"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            placeholder="输入 4-8 位数字密码"
            value={pin}
            onChange={(e) => setPin(cleanPin(e.target.value))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void onSetup()
            }}
          />
          <input
            className="input privacy-pin"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            placeholder="再输入一次确认"
            value={pin2}
            onChange={(e) => setPin2(cleanPin(e.target.value))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void onSetup()
            }}
          />
          <button type="button" className="btn btn-primary privacy-submit" disabled={busy} onClick={() => void onSetup()}>
            开启隐私空间
          </button>
        </div>
      ) : !status.unlocked ? (
        <div className="panel privacy-gate">
          <div className="privacy-gate-icon">
            <Icon name="lock" size={34} />
          </div>
          <div className="privacy-gate-title">隐私空间已锁定</div>
          <div className="privacy-gate-sub">输入密码后查看隐私收藏、隐私历史和隐藏的订阅</div>
          <input
            className="input privacy-pin"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            placeholder="输入密码"
            value={pin}
            onChange={(e) => setPin(cleanPin(e.target.value))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void onUnlock()
            }}
          />
          <button type="button" className="btn btn-primary privacy-submit" disabled={busy || !pin} onClick={() => void onUnlock()}>
            {busy ? <span className="spin" /> : null} 解锁
          </button>
          {status.privateFavorites + status.privateHistory > 0 ? (
            <div className="privacy-counts">
              已隐藏 {status.privateFavorites} 条收藏 · {status.privateHistory} 条历史 · {status.hiddenSubs} 个订阅
            </div>
          ) : null}
        </div>
      ) : (
        <>
          <div className="panel privacy-mode-card">
            <div className="privacy-mode-text">
              <div className="privacy-mode-title">
                <Icon name="lock" size={17} /> 隐私观看模式
                <span className={`chip${status.privateMode ? ' is-on' : ''}`}>{status.privateMode ? '已开启' : '未开启'}</span>
              </div>
              <div className="privacy-mode-sub">
                {status.privateMode
                  ? '现在开始，你浏览影片产生的历史记录和收藏都会直接进入隐私空间，不写入普通列表。'
                  : '开启后，接下来产生的历史记录和收藏只进隐私空间，退出应用前记得关掉。'}
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={status.privateMode}
              className={`switch${status.privateMode ? ' on' : ''}`}
              onClick={() => void togglePrivateMode()}
            >
              <span />
            </button>
          </div>

          <div className="seg seg-inline privacy-tabs">
            <button type="button" className={tab === 'fav' ? 'on' : ''} onClick={() => setTab('fav')}>
              隐私收藏 {favs.length ? <span className="seg-count">{favs.length}</span> : null}
            </button>
            <button type="button" className={tab === 'hist' ? 'on' : ''} onClick={() => setTab('hist')}>
              隐私历史 {hist.length ? <span className="seg-count">{hist.length}</span> : null}
            </button>
            <button type="button" className={tab === 'subs' ? 'on' : ''} onClick={() => setTab('subs')}>
              隐藏订阅 {hidden.length ? <span className="seg-count">{hidden.length}</span> : null}
            </button>
          </div>

          {tab === 'fav' ? (
            favs.length === 0 ? (
              <div className="empty-panel">
                <Icon name="star" size={30} />
                <div className="empty-title">隐私收藏还是空的</div>
                <div className="empty-sub">开启「隐私观看模式」后再去收藏影片，就会存在这里</div>
              </div>
            ) : (
              <div className="privacy-list">
                {favs.map((f) => (
                  <div key={`${f.siteId}-${f.vodId}`} className="privacy-row">
                    <div className="privacy-pic">{f.pic ? <img src={f.pic} alt="" loading="lazy" /> : <Icon name="star" size={18} />}</div>
                    <div className="privacy-info">
                      <div className="privacy-name">{f.name}</div>
                      <div className="privacy-sub">{f.siteName}</div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={async () => {
                        setFavs(await window.api.privacy.removeFavorite(f.siteId, f.vodId))
                        toast('已移除')
                        await reload()
                      }}
                    >
                      移除
                    </button>
                  </div>
                ))}
              </div>
            )
          ) : null}

          {tab === 'hist' ? (
            hist.length === 0 ? (
              <div className="empty-panel">
                <Icon name="clock" size={30} />
                <div className="empty-title">隐私历史还是空的</div>
                <div className="empty-sub">隐私观看模式下看过的影片会记在这里</div>
              </div>
            ) : (
              <>
                <div className="privacy-list">
                  {hist.map((h) => (
                    <div key={`${h.siteId}-${h.vodId}`} className="privacy-row">
                      <div className="privacy-pic">{h.pic ? <img src={h.pic} alt="" loading="lazy" /> : <Icon name="clock" size={18} />}</div>
                      <div className="privacy-info">
                        <div className="privacy-name">{h.name}</div>
                        <div className="privacy-sub">
                          {h.epName || `看到第 ${h.position ?? 0} 秒`}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={async () => {
                          setHist(await window.api.privacy.removeHistory(h.siteId, h.vodId))
                          await reload()
                        }}
                      >
                        移除
                      </button>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  className="btn btn-sm privacy-clear"
                  onClick={async () => {
                    if (!window.confirm('清空全部隐私历史？')) return
                    await window.api.privacy.clearHistory()
                    await reload()
                    toast('已清空')
                  }}
                >
                  清空隐私历史
                </button>
              </>
            )
          ) : null}

          {tab === 'subs' ? (
            subs.length === 0 ? (
              <div className="empty-panel">
                <Icon name="layers" size={30} />
                <div className="empty-title">还没有订阅源</div>
              </div>
            ) : (
              <div className="privacy-list">
                {subs.map((s) => {
                  const on = hiddenSet.has(s.id)
                  return (
                    <div key={s.id} className="privacy-row">
                      <div className="privacy-info">
                        <div className="privacy-name">{s.name}</div>
                        <div className="privacy-sub">{s.sites.length} 个站点{on ? ' · 已从首页/分类/搜索隐藏' : ''}</div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={on}
                        className={`switch${on ? ' on' : ''}`}
                        onClick={() => void toggleHidden(s.id)}
                      >
                        <span />
                      </button>
                    </div>
                  )
                })}
              </div>
            )
          ) : null}

          <div className="panel privacy-manage">
            <div className="privacy-manage-title">密码与维护</div>
            <div className="privacy-manage-row">
              <button type="button" className="btn btn-sm" onClick={() => setShowChange((v) => !v)}>
                {showChange ? '收起修改密码' : '修改密码'}
              </button>
            </div>
            {showChange ? (
              <div className="privacy-change">
                <input
                  className="input"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="当前密码"
                  value={oldPin}
                  onChange={(e) => setOldPin(cleanPin(e.target.value))}
                />
                <input
                  className="input"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="新密码（4-8 位数字）"
                  value={newPin}
                  onChange={(e) => setNewPin(cleanPin(e.target.value))}
                />
                <button type="button" className="btn btn-primary btn-sm" onClick={() => void onChangePin()}>
                  保存新密码
                </button>
              </div>
            ) : null}
            <div className="privacy-manage-title privacy-danger-title">重置隐私空间</div>
            <div className="privacy-manage-sub">需要输入当前密码确认；重置后隐私收藏、历史、隐藏订阅会全部清空。</div>
            <div className="privacy-change">
              <input
                className="input"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                placeholder="当前密码"
                value={resetPin}
                onChange={(e) => setResetPin(cleanPin(e.target.value))}
              />
              <button type="button" className="btn btn-sm danger" disabled={!resetPin} onClick={() => void onReset()}>
                重置并清空
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}