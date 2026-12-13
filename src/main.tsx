import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './styles.css';
import './mobile-fixes.css';
import { normalizeSentryDsn } from './lib/sentryDsn.mjs';
import { reloadForNewVersion } from './lib/staleChunk';

window.addEventListener('vite:preloadError', (event) => { if (reloadForNewVersion()) event.preventDefault(); });
const isDesktopBuild = Boolean((window as Window & { stockflowDesktop?: unknown }).stockflowDesktop);

async function getRuntimeSentryDsn() {
  if (isDesktopBuild) return '';
  const buildDsn = normalizeSentryDsn(import.meta.env.VITE_SENTRY_DSN);
  if (buildDsn) return buildDsn;
  try {
    const response = await fetch('/client-config', {
      cache: 'no-store',
      credentials: 'same-origin',
      signal: AbortSignal.timeout(2500),
    });
    if (!response.ok) return '';
    const config = await response.json() as { sentryDsn?: unknown };
    return normalizeSentryDsn(config.sentryDsn);
  } catch {
    return '';
  }
}

async function startApplication() {
  if (isDesktopBuild) {
    ReactDOM.createRoot(document.getElementById('root')!).render(
      <React.StrictMode><App /></React.StrictMode>,
    );
    return;
  }

  const [Sentry, { initializeSentry }] = await Promise.all([
    import('@sentry/react'),
    import('./lib/sentryClient'),
  ]);
  initializeSentry(await getRuntimeSentryDsn());
  const ErrorBoundary = Sentry.ErrorBoundary;
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <ErrorBoundary
        fallback={({ resetError }) => (
          <main role="alert" dir="rtl" style={{ minHeight: '100vh', display: 'grid', placeContent: 'center', gap: 16, padding: 24, textAlign: 'center' }}>
            <h1>حدث خطأ غير متوقع في الواجهة</h1>
            <p>لم تُرسل بيانات المنتجات أو بيانات الدخول في تقرير الخطأ.</p>
            <button type="button" onClick={resetError}>إعادة المحاولة</button>
            <button type="button" onClick={() => window.location.reload()}>إعادة تحميل الصفحة</button>
          </main>
        )}
      >
        <App />
      </ErrorBoundary>
    </React.StrictMode>,
  );
}

void startApplication();
