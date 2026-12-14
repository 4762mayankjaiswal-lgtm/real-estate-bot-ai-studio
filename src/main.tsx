import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { PublicLeadFormPage } from './components/PublicLeadFormPage.tsx';
import './index.css';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false, errorMessage: '' };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected rendering error.',
    };
  }

  componentDidCatch(error: Error) {
    console.error('App runtime error:', error);
  }

  handleReset = () => {
    try {
      localStorage.removeItem('atelier_license_session_v1');
      localStorage.removeItem('atelier_license_token_v1');
    } catch {
      // ignore
    }
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
            <h1 className="text-base font-semibold text-slate-900">
              Something went wrong
            </h1>
            <p className="text-xs text-slate-600 leading-relaxed">
              {this.state.errorMessage}
            </p>
            <div className="flex items-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
              >
                Reload App
              </button>
              <button
                type="button"
                onClick={this.handleReset}
                className="px-4 py-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-medium cursor-pointer"
              >
                Reset Session
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

async function prepareRuntimeEnvironment() {
  if (typeof window === 'undefined') return;

  // Clear any cached mock service worker state so all API calls hit the real Express server
  try {
    localStorage.removeItem('atelier_msw_dynamic_db_v1');
    localStorage.removeItem('atelier_tools_v10_strict');
  } catch {
    // ignore storage errors
  }

  // Only start MSW if explicitly requested via localStorage flag for offline UI testing
  const forceMock =
    localStorage.getItem('atelier_force_msw_mock') === 'true';

  if (!forceMock && 'serviceWorker' in navigator) {
    try {
      const registrations = await navigator.serviceWorker.getRegistrations();
      for (const reg of registrations) {
        if (reg.active?.scriptURL?.includes('mockServiceWorker.js')) {
          await reg.unregister();
        }
      }
    } catch {
      // ignore service worker unregister errors
    }
    return;
  }

  if (forceMock && import.meta.env.DEV) {
    try {
      const { worker } = await import('./mocks/browser');
      await (worker.start as any)({
        onUnhandledRequest: 'bypass',
        quiet: true,
      });
    } catch {
      // ignore
    }
  }
}

prepareRuntimeEnvironment().finally(() => {
  const leadFormMatch =
    typeof window !== 'undefined'
      ? window.location.pathname.match(/^\/lead-form\/([^/]+)\/?$/)
      : null;

  createRoot(document.getElementById('root')!).render(
    <AppErrorBoundary>
      {leadFormMatch ? (
        <PublicLeadFormPage token={decodeURIComponent(leadFormMatch[1])} />
      ) : (
        <App />
      )}
    </AppErrorBoundary>
  );
});
