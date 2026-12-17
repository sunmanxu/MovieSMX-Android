import ReactDOM from 'react-dom/client'
import { App } from './App'
import './styles/app.css'
import './styles/phone.css'
import './styles/tablet-mode.css'
import './styles/features.css'
import { bootstrap } from '@native/bootstrap'
import { initLayout } from '@/lib/layout'

async function start(): Promise<void> {
  // 先确定手机/平板布局，再填好 window.api 与本地数据，最后渲染，避免首帧样式跳变
  initLayout()
  await bootstrap()
  const root = document.getElementById('root')
  if (root) ReactDOM.createRoot(root).render(<App />)
}

void start()