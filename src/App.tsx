import { useEffect, useState } from 'react';
import { PreferencesProvider } from './lib/preferences.tsx';
import { DesktopPage } from './pages/DesktopPage.tsx';
import { MobilePage } from './pages/MobilePage.tsx';

interface ParsedRoute {
  view: 'desktop' | 'connect';
  sessionId: string;
  token: string;
  isTestMode: boolean;
}

function parseRoute(pathname: string, search: string): ParsedRoute {
  const match = pathname.match(/^\/connect\/([^/]+)\/?$/i);
  if (match) {
    const params = new URLSearchParams(search);
    return {
      view: 'connect',
      sessionId: decodeURIComponent(match[1]).toUpperCase(),
      token: params.get('token') || '',
      isTestMode: params.get('testMode') === '1',
    };
  }
  return { view: 'desktop', sessionId: '', token: '', isTestMode: false };
}

export default function App() {
  const [route, setRoute] = useState<ParsedRoute>(() =>
    parseRoute(window.location.pathname, window.location.search)
  );

  useEffect(() => {
    const onPopState = () => {
      setRoute(parseRoute(window.location.pathname, window.location.search));
    };
    window.addEventListener('popstate', onPopState);

    // Normalize bare root "/" URL to "/desktop" cleanly without reloading
    if (window.location.pathname === '/') {
      window.history.replaceState({}, '', '/desktop' + window.location.search);
    }

    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  return (
    <PreferencesProvider>
      {route.view === 'connect' ? (
        <MobilePage
          sessionId={route.sessionId}
          token={route.token}
          isTestMode={route.isTestMode}
        />
      ) : (
        <DesktopPage />
      )}
    </PreferencesProvider>
  );
}
