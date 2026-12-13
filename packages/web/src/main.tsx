import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import './styles.css';
import { Shell } from './ui/Shell';
import { Landing } from './ui/Landing';
import { Pair } from './ui/Pair';
import { Projects } from './ui/Projects';
import { ProjectView } from './ui/ProjectView';
import { Settings, applyTheme } from './ui/Settings';
import { Sharing } from './ui/Sharing';
import { useStore } from './lib/store';

try { applyTheme(localStorage.getItem('ccp.theme') ?? 'dark'); } catch { applyTheme('dark'); }

if ('serviceWorker' in navigator && import.meta.env.PROD) navigator.serviceWorker.register('/sw.js').catch(() => undefined);
// Tapping a notification while the app is open: the service worker asks us to navigate.
navigator.serviceWorker?.addEventListener('message', (e: MessageEvent<{ type?: string; url?: string; projectId?: string }>) => {
  if (e.data?.type === 'push-check') {
    // only an unlocked app that is showing this project counts as "on screen"
    const onScreen = useStore.getState().phase === 'ready' && !!e.data.projectId && location.pathname.startsWith(`/app/p/${e.data.projectId}`);
    e.ports[0]?.postMessage({ onScreen });
    return;
  }
  if (e.data?.type === 'navigate' && e.data.url) { history.pushState({}, '', e.data.url); window.dispatchEvent(new PopStateEvent('popstate')); }
});

// New service worker took over after an update: reload once so the phone runs the new version.
let hadController = !!navigator.serviceWorker?.controller;
navigator.serviceWorker?.addEventListener('controllerchange', () => {
  if (!hadController) { hadController = true; return; }
  if (useStore.getState().phase === 'ready') useStore.getState().toast('Updated — close and reopen the app to use the new version.');
  else location.reload();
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
          <Route path="sharing" element={<Sharing />} />
        </Route>
        <Route path="*" element={<Landing />} />
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);
