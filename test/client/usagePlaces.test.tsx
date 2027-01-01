/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/client/App.tsx';
import { startUsageLog } from '../../src/client/lib/usage.ts';

type Sent = { kind: string; page: string; detail: string };

let products: unknown[];
let feedbackStatus: number;

const json = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body)));

const openList = {
  id: 1,
  weekStart: '2027-01-04',
  status: 'open',
  createdAt: '2027-01-04T10:00:00.000Z',
  completedAt: null,
  items: [],
};

function sent(): Sent[] {
  return vi
    .mocked(fetch)
    .mock.calls.filter(([url]) => url === '/api/usage-events')
    .flatMap(([, init]) => (JSON.parse(String(init?.body)) as { events: Sent[] }).events);
}

function renderApp(entry: string) {
  window.history.pushState({}, '', entry);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('usage in the app', () => {
  let stop: () => void;

  beforeEach(() => {
    products = [];
    feedbackStatus = 204;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/usage-events') {
          return Promise.resolve(
            new Response(feedbackStatus === 204 ? null : '{}', { status: feedbackStatus }),
          );
        }
        if (url === '/api/auth/me') return json({ authenticated: true });
        if (url === '/api/shopping-lists/current') return json(openList);
        if (url === '/api/products/group-candidates') return json([]);
        if (url.startsWith('/api/products')) return json(products);
        return json([]);
      }),
    );
    stop = startUsageLog();
  });

  afterEach(() => {
    stop();
    vi.unstubAllGlobals();
    window.history.pushState({}, '', '/');
  });

  async function misses(entry: string, label: string, text: string): Promise<Sent[]> {
    renderApp(entry);
    const field = await screen.findByLabelText(label);
    await userEvent.type(field, text);
    await new Promise((resolve) => setTimeout(resolve, 1900));
    window.dispatchEvent(new Event('pagehide'));
    return sent().filter((event) => event.kind === 'search_miss');
  }

  it.each([
    ['/', 'Legg til vare'],
    ['/products', 'Søk etter vare'],
  ])('records one miss per settled query on %s', async (entry, label) => {
    expect(await misses(entry, label, 'tofu')).toEqual([
      { kind: 'search_miss', page: entry, detail: 'tofu' },
    ]);
  });

  it('records no miss for one character or for a query with hits', async () => {
    expect(await misses('/products', 'Søk etter vare', 't')).toEqual([]);
  });

  it('records no miss when there are hits', async () => {
    products = [
      {
        id: 1,
        name: 'Tofu',
        category: null,
        suppressed: false,
        timesBought: 1,
        lastBought: null,
        medianIntervalDays: null,
        parentId: null,
        variantCount: 0,
      },
    ];

    expect(await misses('/products', 'Søk etter vare', 'tofu')).toEqual([]);
  });

  it('records a miss at once when the text is added to the list before it settles', async () => {
    renderApp('/');
    const field = await screen.findByLabelText('Legg til vare');
    await userEvent.type(field, 'tofu');
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith('/api/products?q=tofu', expect.anything()),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    fireEvent.keyDown(field, { key: 'Enter' });
    window.dispatchEvent(new Event('pagehide'));

    expect(
      sent()
        .map((event) => `${event.kind} ${event.detail}`)
        .sort(),
    ).toEqual(['action add-item', 'search_miss tofu']);
  });

  async function openDialog() {
    renderApp('/products');
    const trigger = await screen.findByRole('button', { name: 'Dette irriterte meg' });
    await userEvent.click(trigger);
    return { trigger, dialog: screen.getByRole('dialog') };
  }

  it('sends feedback with the page, thanks, and gives focus back', async () => {
    const { trigger, dialog } = await openDialog();
    const field = within(dialog).getByRole('textbox', { name: 'Hva irriterte deg?' });
    expect(field).toHaveFocus();

    await userEvent.type(field, 'Knappen er liten');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send' }));

    expect(await screen.findByText('Takk, notert')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(sent()).toEqual([{ kind: 'feedback', page: '/products', detail: 'Knappen er liten' }]);
  });

  it('keeps the text and says so when sending fails', async () => {
    feedbackStatus = 500;
    const { dialog } = await openDialog();
    const field = within(dialog).getByRole('textbox');

    await userEvent.type(field, 'Treg side');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Fikk ikke sendt');
    expect(field).toHaveValue('Treg side');
  });

  function holdFeedback() {
    const answers: ((status: number) => void)[] = [];
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((url, init) =>
      url === '/api/usage-events'
        ? new Promise((resolve) =>
            answers.push((status) => resolve(new Response(null, { status }))),
          )
        : fallback(url, init),
    );
    return async (status: number) => {
      await act(async () => answers.shift()!(status));
    };
  }

  async function sendThenCancel() {
    const answer = holdFeedback();
    const { trigger } = await openDialog();
    await userEvent.type(screen.getByRole('textbox', { name: 'Hva irriterte deg?' }), 'Treg side');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await userEvent.click(screen.getByRole('button', { name: 'Avbryt' }));
    return { answer, trigger };
  }

  it('keeps the text when a send fails after Avbryt, without an error on reopening', async () => {
    const { answer, trigger } = await sendThenCancel();

    await answer(500);
    await userEvent.click(trigger);

    expect(screen.getByRole('textbox', { name: 'Hva irriterte deg?' })).toHaveValue('Treg side');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('leaves a reopened dialog alone when the abandoned send succeeds', async () => {
    const { answer, trigger } = await sendThenCancel();
    await userEvent.click(trigger);
    await userEvent.clear(screen.getByRole('textbox', { name: 'Hva irriterte deg?' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Hva irriterte deg?' }), 'Noe annet');

    await answer(204);

    expect(screen.getByRole('textbox', { name: 'Hva irriterte deg?' })).toHaveValue('Noe annet');
    expect(screen.getByRole('button', { name: 'Send' })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('empties the field when the abandoned send succeeds while the dialog is closed', async () => {
    const { answer, trigger } = await sendThenCancel();

    await answer(204);
    await userEvent.click(trigger);

    expect(screen.getByRole('textbox', { name: 'Hva irriterte deg?' })).toHaveValue('');
  });

  it('keeps focus in the dialog while sending, and sends once', async () => {
    holdFeedback();
    const { dialog } = await openDialog();
    await userEvent.type(screen.getByRole('textbox', { name: 'Hva irriterte deg?' }), 'Treg side');
    const send = screen.getByRole('button', { name: 'Send' });

    await userEvent.click(send);
    await userEvent.click(send);

    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    expect(sent()).toHaveLength(1);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes on Avbryt and Escape without sending', async () => {
    const { trigger } = await openDialog();
    await userEvent.click(screen.getByRole('button', { name: 'Avbryt' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await userEvent.click(trigger);
    await userEvent.keyboard('{Escape}');

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(sent()).toEqual([]);
  });

  function serveReceipt(product: { id: number; name: string } | null) {
    const receipt = {
      id: 9,
      status: 'done',
      storeName: 'KIWI',
      purchasedAt: '2027-01-02',
      totalOre: 100,
      lineCount: 1,
      warnings: [],
      errorMessage: null,
      possibleDuplicateOf: null,
      reviewedAt: null,
      createdAt: '2027-01-02T00:00:00.000Z',
      shoppingListId: null,
      shoppingList: null,
      imageUrl: '/api/receipts/9/image',
      lines: [
        {
          id: 5,
          lineNo: 1,
          rawText: 'VARE',
          kind: 'item',
          quantity: 1,
          unit: 'stk',
          unitPriceOre: 100,
          totalOre: 100,
          matchSource: null,
          product,
        },
      ],
    };
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((url, init) =>
      url === '/api/receipts/9' ? json(receipt) : fallback(url, init),
    );
    renderApp('/receipts/9');
  }

  it('records no miss for a line whose product name nobody searched for', async () => {
    serveReceipt({ id: 3, name: 'Gjemt vare' });

    await userEvent.click(await screen.findByRole('combobox', { name: 'Vare' }));
    await new Promise((resolve) => setTimeout(resolve, 1900));
    window.dispatchEvent(new Event('pagehide'));

    expect(sent().filter((event) => event.kind === 'search_miss')).toEqual([]);
  });

  it('records the miss in the product picker', async () => {
    serveReceipt(null);

    await userEvent.type(await screen.findByRole('combobox', { name: 'Vare' }), 'tofu');
    await new Promise((resolve) => setTimeout(resolve, 1900));
    window.dispatchEvent(new Event('pagehide'));

    expect(sent().filter((event) => event.kind === 'search_miss')).toEqual([
      { kind: 'search_miss', page: '/receipts/:id', detail: 'tofu' },
    ]);
  });
});
