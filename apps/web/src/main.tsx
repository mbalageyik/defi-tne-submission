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
import { createQueryClient } from './lib/queryClient.js';
import { applyTheme, readTheme } from './lib/theme.js';
import { wagmiConfig } from './lib/wagmi.js';
import './styles/tokens.css';
import './styles/base.css';
import './styles/components.css';
import './styles/pages.css';

applyTheme(readTheme());

const queryClient = createQueryClient();

const root = document.getElementById('root');
if (!root) throw new Error('index.html has no #root element');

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
