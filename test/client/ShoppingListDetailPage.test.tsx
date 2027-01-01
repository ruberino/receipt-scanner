/** @vitest-environment jsdom */
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { ShoppingList } from '../../src/shared/schemas.ts';
import ShoppingListDetailPage from '../../src/client/pages/ShoppingListDetailPage.tsx';

vi.mock('../../src/client/api/queries.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/client/api/queries.ts')>();
  return {
    ...actual,
    useShoppingListDetail: vi.fn(),
  };
});

const { useShoppingListDetail } = await import('../../src/client/api/queries.ts');

function list(overrides: Partial<ShoppingList> = {}): ShoppingList {
  return {
    id: 9,
    weekStart: '2026-08-31',
    status: 'done',
    createdAt: '2026-08-31T00:00:00.000Z',
    completedAt: '2026-09-07T12:00:00.000Z',
    items: [],
    ...overrides,
  };
}

function mockList(theList: ShoppingList | undefined, extra: Record<string, unknown> = {}) {
  vi.mocked(useShoppingListDetail).mockReturnValue({
    data: theList,
    isPending: false,
    isError: false,
    ...extra,
  } as unknown as ReturnType<typeof useShoppingListDetail>);
}

function renderPage() {
  render(
    <MemoryRouter initialEntries={['/shopping-lists/9']}>
      <Routes>
        <Route path="/shopping-lists/:id" element={<ShoppingListDetailPage />} />
        <Route path="/" element={<p>Handleliste-siden</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('ShoppingListDetailPage', () => {
  it('shows a loading state before the first fetch resolves', () => {
    mockList(undefined, { isPending: true, isError: false });

    renderPage();

    expect(screen.getByText('Laster …')).toBeInTheDocument();
  });

  it('shows an error state on failure', () => {
    mockList(undefined, { isPending: false, isError: true });

    renderPage();

    expect(screen.getByText('Fant ikke handlelisten.')).toBeInTheDocument();
  });

  it('redirects an open list to "/"', () => {
    mockList(list({ status: 'open' }));

    renderPage();

    expect(screen.getByText('Handleliste-siden')).toBeInTheDocument();
  });

  it('shows the week number and the completion date', () => {
    mockList(list({ weekStart: '2026-08-31', completedAt: '2026-09-07T12:00:00.000Z' }));

    renderPage();

    expect(screen.getByText('Handleliste uke 36')).toBeInTheDocument();
    expect(screen.getByText(/Fullført/)).toBeInTheDocument();
  });

  it('shows the items of a completed list and no comparison', () => {
    mockList(
      list({
        items: [
          {
            id: 1,
            productId: 5,
            name: 'Lettmelk 1 l',
            quantityText: '2 stk',
            source: 'suggested',
            reason: null,
            checked: true,
            position: 1,
            category: null,
          },
          {
            id: 2,
            productId: null,
            name: 'Brød',
            quantityText: null,
            source: 'manual',
            reason: null,
            checked: false,
            position: 2,
            category: null,
          },
        ],
      }),
    );

    renderPage();

    expect(screen.getByText('Lettmelk 1 l')).toBeInTheDocument();
    expect(screen.getByText('2 stk')).toBeInTheDocument();
    expect(screen.getByText('Brød')).toBeInTheDocument();
    expect(screen.getAllByText('Avkrysset')).toHaveLength(1);
    expect(screen.queryByText(/Handleturen|kvittering/i)).not.toBeInTheDocument();
  });
});
