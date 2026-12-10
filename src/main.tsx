import { createRoot } from 'react-dom/client'
import './styles.css'
import { startTheme } from './app/theme'
import { App } from './app/App'

startTheme()
createRoot(document.getElementById('root')!).render(<App />)
