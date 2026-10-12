import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/tokens.css'
import App from './App.tsx'
import { APP_NAME } from './brand'
import { LatticeProvider } from './state/controller.tsx'

document.title = APP_NAME

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LatticeProvider>
      <App />
    </LatticeProvider>
  </StrictMode>,
)
