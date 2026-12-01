import { createRoot } from 'react-dom/client';
import '@fontsource-variable/geist';
import './style.css';
import { App } from './app.tsx';

createRoot(document.getElementById('root')!).render(<App />);
