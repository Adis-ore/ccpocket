import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { Workbox } from 'workbox-window';
import './styles.css';
import { Shell } from './ui/Shell';
import { Landing } from './ui/Landing';
import { Pair } from './ui/Pair';
import { Projects } from './ui/Projects';
import { ProjectView } from './ui/ProjectView';
import { Settings, applyTheme } from './ui/Settings';

try { applyTheme(localStorage.getItem('ccp.theme') ?? 'dark'); } catch { applyTheme('dark'); }

if ('serviceWorker' in navigator && import.meta.env.PROD) new Workbox('/sw.js').register().catch(() => undefined);
// Tapping a notification while the app is open: the service worker asks us to navigate.
navigator.serviceWorker?.addEventListener('message', (e: MessageEvent<{ type?: string; url?: string }>) => {
  if (e.data?.type === 'navigate' && e.data.url) { history.pushState({}, '', e.data.url); window.dispatchEvent(new PopStateEvent('popstate')); }
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/pair" element={<Pair />} />
        <Route path="/app" element={<Shell />}>
          <Route index element={<Projects />} />
          <Route path="p/:id" element={<ProjectView />} />
          <Route path="settings" element={<Settings />} />
        </Route>
        <Route path="*" element={<Landing />} />
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);
