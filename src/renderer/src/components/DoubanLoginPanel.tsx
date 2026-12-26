import { useState } from 'react'
import { updateSettings, useStore } from '@/store'

interface Props {
  /** 登录成功后通知宿主页面刷新片单 */
  onLoggedIn?: (cookie: string) => void
}

/**
 * 豆瓣登录与评分 Cookie：原来在设置页「评分」小节，
 * 现在挂在左侧「豆瓣」页里，设置页不再单独占一项。
 */
export function DoubanLoginPanel({ onLoggedIn }: Props): JSX.Element {
  const settings = useStore((s) => s.settings)
  const [cookieDraft, setCookieDraft] = useState(settings.doubanCookie ?? '')
  const [loginBusy, setLoginBusy] = useState(false)
  const [loginNote, setLoginNote] = useState('')
  const [saving, setSaving] = useState(false)
  const hasCookie = Boolean((settings.doubanCookie ?? '').trim())

  /** 一键登录：弹豆瓣登录窗口，登录成功后主进程会把 Cookie 存好 */
  async function loginDouban(): Promise<void> {
    setLoginBusy(true)
    setLoginNote('')
    try {
      const r = await window.api.doubanLogin()
      if (r.ok) {
        setLoginNote('登录成功，Cookie 已保存。评分会在后台慢慢补上，回首页等一会儿就能看到豆瓣分。')
        await updateSettings({ doubanCookie: r.cookie ?? '' })
        setCookieDraft(r.cookie ?? '')
        onLoggedIn?.(r.cookie ?? '')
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
    setSaving(true)
    try {
      await updateSettings({ doubanCookie: cookieDraft.trim() })
      setLoginNote(cookieDraft.trim() ? 'Cookie 已保存，评分会在后台慢慢补上。' : '已清空 Cookie，不再自动抓评分。')
      if (cookieDraft.trim()) onLoggedIn?.(cookieDraft.trim())
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="panel db-login-panel">
      {/* 一键登录：最省事的路径，点一下在里面登，登完自动关 */}
      <div className="db-login">
        <div className="db-login-text">
          <div className="db-login-title">
            {hasCookie ? '已登录豆瓣' : '一键登录豆瓣'}
            {hasCookie ? <span className="db-dot" title="Cookie 已保存" /> : null}
          </div>
          <div className="db-login-sub">
            {hasCookie
              ? '评分会自动补上；登录态过期了就再点一次右边的按钮'
              : '点下面的按钮会弹出豆瓣登录页，扫码或输账号密码都行，登录成功窗口自动关掉，Cookie 自动存好 —— 不用你复制任何东西'}
          </div>
        </div>
        <button type="button" className="btn btn-primary" disabled={loginBusy} onClick={() => void loginDouban()}>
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
              <button type="button" className="btn btn-sm" disabled={saving} onClick={() => void saveCookie()}>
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
  )
}