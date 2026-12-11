import { createRoot } from 'react-dom/client'
import './styles.css'
import { startTheme } from './app/theme'
import { App } from './app/App'
import './app/publish'

startTheme()
createRoot(document.getElementById('root')!).render(<App />)
