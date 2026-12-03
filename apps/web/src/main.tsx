/**
 * Entry: theme before first paint, then wagmi, React Query (bigint-safe query keys), the hash router
 * (static hosting, no rewrites) and the toast region around the app.
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { HashRouter } from 'react-router-dom';
import { WagmiProvider } from 'wagmi';
import { App } from './App.js';
import { ToastProvider } from './components/Toast.js';
import { getSelectedChainId } from './lib/network.js';
import { createQueryClient } from './lib/queryClient.js';
import { prepareSnapshot } from './lib/snapshot.js';
import { applyTheme, readTheme } from './lib/theme.js';
import { wagmiConfig } from './lib/wagmi.js';
// Atlas tokens, Tailwind and the fonts; it also loads the legacy stylesheets in a lower layer (docs/DESIGN.md §10).
import './styles/atlas.css';

applyTheme(readTheme());

const queryClient = createQueryClient();

const root = document.getElementById('root');
if (!root) throw new Error('index.html has no #root element');

// The Demo snapshot's manifest and deployment (two small files) before the first render, when it is the network shown.
await prepareSnapshot(getSelectedChainId());

createRoot(root).render(
  <StrictMode>
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <HashRouter>
          <ToastProvider>
            <App />
          </ToastProvider>
        </HashRouter>
      </QueryClientProvider>
    </WagmiProvider>
  </StrictMode>,
);
