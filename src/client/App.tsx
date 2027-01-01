import { useEffect, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Navigate, Route, Routes, useNavigate } from 'react-router';
import { isUnreachable, setOnUnauthorized } from './api/client.ts';
import { hasSession, setSession } from './lib/offlineStore.ts';
import { useMe } from './api/queries.ts';
import AppShell from './components/AppShell.tsx';
import { ToastProvider } from './components/Toast.tsx';
import LoginPage from './pages/LoginPage.tsx';
import ProductPage from './pages/ProductPage.tsx';
import ProductsPage from './pages/ProductsPage.tsx';
import ReceiptPage from './pages/ReceiptPage.tsx';
import ReceiptsPage from './pages/ReceiptsPage.tsx';
import ScanPage from './pages/ScanPage.tsx';
import ShoppingListDetailPage from './pages/ShoppingListDetailPage.tsx';
import ShoppingListPage from './pages/ShoppingListPage.tsx';

function UnauthorizedBridge(): null {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  useEffect(() => {
    setOnUnauthorized(() => {
      // The stored list and the unsent check-offs wait for the next login; only the right to
      // open them without asking the server goes.
      setSession(false);
      queryClient.clear();
      navigate('/login');
    });
    return () => setOnUnauthorized(null);
  }, [navigate, queryClient]);

  return null;
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { data, isPending, isError, error } = useMe();
  // Logged in on an earlier visit: show the app at once, also where the server cannot answer
  // (ADR-0027). A 401 from any request still leads to the login page.
  const remembered = hasSession();

  if (isPending) {
    return remembered ? children : <p>Laster …</p>;
  }

  // A failed check after a good one changes nothing; a 401 is handled by `UnauthorizedBridge`.
  if (isError && !data) {
    return remembered && isUnreachable(error) ? children : <Navigate to="/login" replace />;
  }

  return data.authenticated ? children : <Navigate to="/login" replace />;
}

export default function App() {
  return (
    <ToastProvider>
      <UnauthorizedBridge />
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route
          path="/"
          element={
            <RequireAuth>
              <AppShell />
            </RequireAuth>
          }
        >
          <Route index element={<ShoppingListPage />} />
          <Route path="shopping-lists/:id" element={<ShoppingListDetailPage />} />
          <Route path="scan" element={<ScanPage />} />
          <Route path="receipts" element={<ReceiptsPage />} />
          <Route path="receipts/:id" element={<ReceiptPage />} />
          <Route path="products" element={<ProductsPage />} />
          <Route path="products/:id" element={<ProductPage />} />
        </Route>
      </Routes>
    </ToastProvider>
  );
}
