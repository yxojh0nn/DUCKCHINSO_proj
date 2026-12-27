import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { QueryClientProvider } from '@tanstack/react-query'
import { queryClient } from '@/lib/queries'
import { setupKeyboard } from '@/lib/keyboard'
import { dropSessionIfNotKept, watchSignOut } from '@/lib/loginPrefs'
import App from './App'
import { ErrorBoundary } from './screens/ErrorScreen'
import './styles/index.css'

setupKeyboard()
watchSignOut()

// 로그인 상태 유지를 끈 사람은 앱을 다시 열면 로그아웃된 채로 시작한다 (세션을 읽기 전에 끝낸다)
dropSessionIfNotKept().finally(() => createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ErrorBoundary><App /></ErrorBoundary>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
))
