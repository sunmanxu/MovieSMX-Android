import ReactDOM from 'react-dom/client'
import { App } from './App'
import './styles/app.css'
import './styles/phone.css'
import { bootstrap } from '@native/bootstrap'

async function start(): Promise<void> {
  // 先把 window.api 填好、三个 JSON 读进内存，再渲染页面
  await bootstrap()
  const root = document.getElementById('root')
  if (root) ReactDOM.createRoot(root).render(<App />)
}

void start()
