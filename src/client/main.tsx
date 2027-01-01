import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router';
import App from './App.tsx';
import { logUsage, startUsageLog } from './lib/usage.ts';
import './styles.css';

startUsageLog();

const queryClient = new QueryClient({
  // A failed load is what the pages show as "Noe gikk galt".
  queryCache: new QueryCache({
    onError: (error) => logUsage('client_error', `Lasting feilet: ${error.message}`),
  }),
});

const container = document.getElementById('root');
if (!container) {
  throw new Error('Root element not found');
}

createRoot(container).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
