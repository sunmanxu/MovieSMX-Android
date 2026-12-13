import { useState } from 'react'
import { Icon } from '@/components/Icon'
import {
  addSub,
  loadSubs,
  removeSub,
  syncAll,
  syncSub,
  toggleSub,
  updateSettings,
  useStore
} from '@/store'

export function Settings(): JSX.Element {
  const subs = useStore((s) => s.subs)
  const info = useStore((s) => s.info)
  const settings = useStore((s) => s.settings)
  const syncing = useStore((s) => s.syncing)
  const [url, setUrl] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState('')
  const [cookieDraft, setCookieDraft] = useState(settings.doubanCookie ?? '')
  const [loginBusy, setLoginBusy] = useState(false)
  const [loginNote, setLoginNote] = useState('')
  const hasCookie = Boolean((settings.doubanCookie ?? '').trim())
  /** 弹幕服务地址（平板连 PC 的 9322），改完点保存才生效 */
  const [dmBase, setDmBase] = useState(() => window.api.danmakuBase())
  const [dmProbe, setDmProbe] = useState('')

  const siteCount = subs.reduce((n, s) => n + s.sites.length, 0)
  const liveCount = subs.reduce((n, s) => n + s.live.length, 0)

  function saveDmBase(): void {
    window.api.danmakuSetBase(dmBase)
    setDmBase(window.api.danmakuBase())
    setDmProbe('已保存')
    window.setTimeout(() => setDmProbe(''), 2500)
  }

  async function probeDmBase(): Promise<void> {
    // 留空表示自动：测的就是当前实际在用的那个地址
    const base = dmBase.trim().replace(/\/+$/, '') || window.api.danmakuBase()
    if (!base) {
      setDmProbe('先填地址')
      return
    }
    setDmProbe('连接中…')
    const ctl = new AbortController()
    const timer = window.setTimeout(() => ctl.abort(), 8000)
    try {
      const res = await fetch(`${base}/api/v2/search/anime?keyword=test`, { signal: ctl.signal })
      setDmProbe(res.ok ? '连接正常' : `有响应但报错：HTTP ${res.status}`)
    } catch {
      setDmProbe('连不上：内置服务可能还在启动，稍等再试；填了 PC 地址的话检查是否同 Wi-Fi')
    } finally {
      window.clearTimeout(timer)
    }
  }

  /** 一键登录：弹豆瓣登录窗口，登录成功后主进程会把 Cookie 存好 */
  async function loginDouban(): Promise<void> {
    setLoginBusy(true)
    setLoginNote('')
    try {
      const r = await window.api.doubanLogin()
      if (r.ok) {
        setLoginNote('登录成功，Cookie 已保存。评分会在后台慢慢补上，回首页等一会儿就能看到豆瓣分。')
        // 让设置里的 cookie 显示跟上，同时清掉冷却
        await updateSettings({ doubanCookie: r.cookie ?? '' })
        setCookieDraft(r.cookie ?? '')
      } else {
        setLoginNote(r.error || '没有登录成功，可以再试一次')
      }
    } catch (err) {
      setLoginNote(`出错了：${(err as Error).message}`)
    } finally {
      setLoginBusy(false)
    }
  }

  async function saveCookie(): Promise<void> {
    setBusy('cookie')
    try {
      await updateSettings({ doubanCookie: cookieDraft.trim() })
    } finally {
      setBusy('')
    }
  }

  async function submit(): Promise<void> {
    const value = url.trim()
    if (!value) return
    setBusy('add')
    try {
      await addSub(value, name.trim() || undefined)
      setUrl('')
      setName('')
    } catch (err) {
      window.alert(`添加失败：${(err as Error).message}`)
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">设置</h1>
          <p className="page-sub">
            {siteCount} 个站点 · {liveCount} 个直播源
          </p>
        </div>
      </div>

      <section className="section">
        <div className="section-head">
          <h3 className="section-title">添加订阅</h3>
          <span className="section-more muted">支持 TVBox 标准 JSON，或本机上的 .json 路径</span>
        </div>
        <div className="panel">
          <div className="form-row">
            <label className="field">
              <span className="field-label">名称（可选）</span>
              <input
                value={name}
                placeholder="留空用文件名"
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="field grow">
              <span className="field-label">订阅地址 / 本地路径</span>
              <input
                value={url}
                placeholder="https://…/tvbox.json 或 E:\config\api.json"
                onChange={(e) => setUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void submit()
                }}
              />
            </label>
            <button type="button" className="btn btn-primary" disabled={busy === 'add'} onClick={() => void submit()}>
              {busy === 'add' ? <span className="spin" /> : <Icon name="plus" size={14} />} 添加
            </button>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h3 className="section-title">我的订阅</h3>
          <div className="head-actions">
            <button
              type="button"
              className="btn btn-sm"
              disabled={syncing || !subs.length}
              title="把所有启用的订阅重新拉一遍"
              onClick={() => void syncAll()}
            >
              {syncing ? <span className="spin" /> : <Icon name="refresh" size={13} />} 全部同步
            </button>
            <button type="button" className="btn btn-sm" onClick={() => void loadSubs()}>
              <Icon name="layers" size={13} /> 刷新列表
            </button>
          </div>
        </div>

        {subs.length ? (
          <div className="sub-list">
            {subs.map((sub) => (
              <div className={`sub-item${sub.enabled ? '' : ' off'}`} key={sub.id}>
                <button
                  type="button"
                  role="switch"
                  aria-checked={sub.enabled}
                  aria-label={`${sub.name} 订阅开关`}
                  className={`switch${sub.enabled ? ' on' : ''}`}
                  title={sub.enabled ? '停用这个订阅' : '启用这个订阅'}
                  onClick={() => void toggleSub(sub.id, !sub.enabled)}
                >
                  <span />
                </button>
                <div className="sub-main">
                  <div className="sub-name">
                    {sub.name}
                    <span className="tag">{sub.sites.length} 站点</span>
                    {sub.live.length ? <span className="tag">{sub.live.length} 直播</span> : null}
                    {sub.error ? <span className="tag tag-error">有错误</span> : null}
                  </div>
                  <div className="sub-url" title={sub.url || '（从旧版导入）'}>
                    {sub.url || '从旧版数据导入'}
                  </div>
                </div>
                <div className="sub-actions">
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!sub.url || syncing || busy === sub.id}
                    onClick={() => {
                      setBusy(sub.id)
                      void syncSub(sub.id).finally(() => setBusy(''))
                    }}
                  >
                    <Icon name="refresh" size={13} /> 同步
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    onClick={() => {
                      if (window.confirm(`删除订阅「${sub.name}」？站点会一起移除。`)) {
                        void removeSub(sub.id)
                      }
                    }}
                  >
                    <Icon name="trash" size={13} /> 删除
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="empty">
            <Icon name="folder" size={24} />
            <p>还没有订阅。粘贴一个 TVBox 配置地址就能开始。</p>
          </div>
        )}
      </section>

      <section className="section">
        <div className="section-head">
          <h3 className="section-title">播放</h3>
        </div>
        <div className="panel">
          <div className="kv">
            <div className="kv-key">自动下一集</div>
            <div className="kv-value">
              <button
                type="button"
                role="switch"
                aria-checked={settings.autoNext}
                aria-label="自动下一集"
                title={settings.autoNext ? '自动下一集：开' : '自动下一集：关'}
                className={`switch${settings.autoNext ? ' on' : ''}`}
                onClick={() => updateSettings({ autoNext: !settings.autoNext })}
              >
                <span />
              </button>
            </div>
          </div>
          <div className="kv kv-keys">
            <div className="kv-key">快捷键</div>
            <div className="kv-value muted">
              空格 播放/暂停 · ← → 快退/快进 · ↑ ↓ 音量 · F 全屏 · Esc 返回 · / 搜索
            </div>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h3 className="section-title">评分</h3>
          <span className="section-more muted">豆瓣对未登录访问一律 403，登录一次就能抓到分</span>
        </div>

        <div className="panel">
          {/* 一键登录：最省事的路径，点一下在里面登，登完自动关 */}
          <div className="db-login">
            <div className="db-login-text">
              <div className="db-login-title">
                {hasCookie ? '已登录豆瓣' : '一键登录豆瓣'}
                {hasCookie ? (
                  <span className="db-dot" title="Cookie 已保存" />
                ) : null}
              </div>
              <div className="db-login-sub">
                {hasCookie
                  ? '评分会自动补上；登录态过期了就再点一次右边的按钮'
                  : '点下面的按钮会弹出豆瓣登录页，扫码或输账号密码都行，登录成功窗口自动关掉，Cookie 自动存好 —— 不用你复制任何东西'}
              </div>
            </div>
            <button
              type="button"
              className="btn btn-primary"
              disabled={loginBusy}
              onClick={() => void loginDouban()}
            >
              {loginBusy ? (
                <>
                  <span className="spin" /> 等待登录…
                </>
              ) : hasCookie ? (
                '重新登录'
              ) : (
                '登录豆瓣'
              )}
            </button>
          </div>
          {loginNote ? <div className="db-login-note">{loginNote}</div> : null}

          <details className="db-manual">
            <summary>不想登录？也可以手动粘贴 Cookie</summary>
            <div className="kv kv-col">
              <div className="kv-value">
                <div className="cookie-row">
                  <input
                    className="input"
                    type="password"
                    placeholder="浏览器登录豆瓣后复制整条 Cookie 粘贴进来"
                    value={cookieDraft}
                    onChange={(e) => setCookieDraft(e.target.value)}
                  />
                  <button type="button" className="btn btn-sm" onClick={() => void saveCookie()}>
                    保存
                  </button>
                </div>
                <div className="muted cookie-note">
                  留空即为不登录。带 Cookie 的请求只发往 douban.com，只存本地，不落日志、不上传。
                </div>
              </div>
            </div>
          </details>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h3 className="section-title">弹幕服务</h3>
          <span className="section-more muted">默认用 App 内置的弹幕服务，不用开电脑</span>
        </div>
        <div className="panel">
          <div className="form-row">
            <label className="field grow">
              <span className="field-label">服务地址（留空＝自动）</span>
              <input
                value={dmBase}
                placeholder="自动：先试内置，再试 PC 局域网"
                onChange={(e) => setDmBase(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') saveDmBase()
                }}
              />
            </label>
            <button type="button" className="btn btn-sm" disabled={dmProbe === '连接中…'} onClick={() => void probeDmBase()}>
              测试
            </button>
            <button type="button" className="btn btn-primary" onClick={saveDmBase}>
              保存
            </button>
          </div>
          <div className="muted" style={{ marginTop: 8 }}>
            {dmProbe || '留空就走内置服务：出门、离开家里 Wi-Fi 也能有弹幕。想强制用 PC 就在这儿填 PC 地址。'}
          </div>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h3 className="section-title">关于</h3>
        </div>
        <div className="panel">
          <div className="kv">
            <div className="kv-key">版本</div>
            <div className="kv-value mono">v{info?.version ?? '0.1.0'}</div>
          </div>
          <div className="kv">
            <div className="kv-key">项目主页</div>
            <div className="kv-value">
              <button
                type="button"
                className="link-btn"
                title="在浏览器里打开手机版 GitHub 仓库"
                onClick={() =>
                  void window.api.openExternal('https://github.com/sunmanxu/MovieSMX-Android')
                }
              >
                github.com/sunmanxu/MovieSMX-Android
              </button>
            </div>
          </div>
          <div className="kv">
            <div className="kv-key">数据目录</div>
            <div className="kv-value mono selectable">{info?.userData ?? ''}</div>
          </div>
          <div className="kv">
            <div className="kv-key">说明</div>
            <div className="kv-value muted">
              自研播放器，只做搜片、播片、续播、直播、收藏与历史。片源由你自己的订阅提供，程序本身不内置任何影视内容。
            </div>
          </div>
        </div>
      </section>
    </div>
  )
}
