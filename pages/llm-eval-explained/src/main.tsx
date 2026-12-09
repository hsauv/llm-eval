import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import '@grafana-design/design-tokens/tokens.css';
import '@grafana-design/fonts/fonts.css';
import { PageProvider, pageReady } from '@grafana/pages';
import { App } from './App';

function Root() {
  useEffect(pageReady, []);
  return <App />;
}
createRoot(document.getElementById('root')!).render(
  <PageProvider>
    <Root />
  </PageProvider>
);
