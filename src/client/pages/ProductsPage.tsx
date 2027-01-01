import { Fragment, useState } from 'react';
import { Link } from 'react-router';
import type { GroupCandidate, Product } from '../../shared/schemas.ts';
import { apiErrorMessage } from '../lib/errorMessage.ts';
import { normalizeText } from '../../shared/normalize.ts';
import { formatRelativeDate } from '../lib/format.ts';
import { useDebouncedValue } from '../lib/useDebouncedValue.ts';
import { useSearchMiss } from '../lib/useSearchMiss.ts';
import { useCreateProductGroup, useGroupCandidates, useProducts } from '../api/queries.ts';
import { useToast } from '../components/Toast.tsx';
import { loadErrorText } from '../api/client.ts';

const DEBOUNCE_MS = 200;
const PAGE_SIZE = 100;
const DISMISSED_CANDIDATES_KEY = 'kvitteringer:dismissed-group-candidates';

function timesBoughtLabel(count: number): string {
  return count === 1 ? 'Kjøpt 1 gang' : `Kjøpt ${count} ganger`;
}

function variantCountLabel(count: number): string {
  return count === 1 ? '1 variant' : `${count} varianter`;
}

function candidateKey(productIds: number[]): string {
  return [...productIds].sort((a, b) => a - b).join(',');
}

function loadDismissedCandidates(): Set<string> {
  try {
    const raw = window.localStorage.getItem(DISMISSED_CANDIDATES_KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

function saveDismissedCandidates(keys: Set<string>): void {
  try {
    window.localStorage.setItem(DISMISSED_CANDIDATES_KEY, JSON.stringify([...keys]));
  } catch {
    // Best-effort only: a private window or a full quota just means the candidate reappears.
  }
}

function ProductRow({
  product,
  parentName,
  indented,
  toggle,
}: {
  product: Product;
  parentName: string | null;
  indented: boolean;
  /** Set for a group whose variants this row can show and hide. `count` is how many it opens,
   * which is fewer than `variantCount` when some are suppressed. */
  toggle?: { count: number; isExpanded: boolean; onToggle: () => void };
}) {
  return (
    <li className={`${indented ? 'pl-8' : ''}`}>
      <Link to={`/products/${product.id}`} className="flex flex-col py-2">
        <div className="flex items-baseline justify-between gap-3">
          <span className="truncate">{product.name}</span>
          {product.suppressed && <span className="chip">Skjult</span>}
        </div>
        <p className="meta">
          <span>{product.category ?? 'Annet'}</span>
          {product.variantCount > 0 && toggle === undefined && (
            <span className="sep">{variantCountLabel(product.variantCount)}</span>
          )}
          {parentName !== null && !indented && <span className="sep">variant av {parentName}</span>}
        </p>
        <p className="meta">
          <span>{timesBoughtLabel(product.timesBought)}</span>
          {product.lastBought !== null && (
            <span className="sep">Sist {formatRelativeDate(product.lastBought)}</span>
          )}
          {product.medianIntervalDays !== null && (
            <span className="sep">ca. hver {product.medianIntervalDays}. dag</span>
          )}
        </p>
      </Link>
      {toggle !== undefined && (
        <button
          type="button"
          onClick={toggle.onToggle}
          aria-expanded={toggle.isExpanded}
          aria-label={`${variantCountLabel(toggle.count)} av ${product.name}`}
          className="link min-h-11 text-meta"
        >
          {variantCountLabel(toggle.count)}
          <span aria-hidden="true"> {toggle.isExpanded ? '▴' : '▾'}</span>
        </button>
      )}
    </li>
  );
}

function GroupCandidateRow({
  candidate,
  members,
  onDismiss,
}: {
  candidate: GroupCandidate;
  members: Product[];
  onDismiss: () => void;
}) {
  const [name, setName] = useState(candidate.suggestedName);
  const createGroup = useCreateProductGroup();
  const { showToast } = useToast();
  const memberNames = members.map((member) => member.name).join(', ');

  function handleCreate() {
    createGroup.mutate(
      { name: name.trim(), memberIds: candidate.productIds },
      { onError: (mutationError) => showToast(apiErrorMessage(mutationError)) },
    );
  }

  return (
    <li className="stack py-3">
      <p>
        {memberNames} → «{candidate.suggestedName}»
      </p>
      <label htmlFor={`candidate-name-${candidateKey(candidate.productIds)}`} className="sr-only">
        Navn på gruppen for {memberNames}
      </label>
      <input
        id={`candidate-name-${candidateKey(candidate.productIds)}`}
        type="text"
        value={name}
        onChange={(event) => setName(event.target.value)}
        className="field"
      />
      <div className="flex gap-2">
        <button
          type="button"
          onClick={handleCreate}
          data-usage="group-products"
          disabled={createGroup.isPending || name.trim().length === 0}
          className="btn btn-primary"
        >
          Grupper
        </button>
        <button type="button" onClick={onDismiss} className="btn btn-quiet px-0">
          Ikke nå
        </button>
      </div>
    </li>
  );
}

function GroupCandidatesSection({ allProducts }: { allProducts: Product[] }) {
  const { data: candidates } = useGroupCandidates();
  const [dismissed, setDismissed] = useState<Set<string>>(() => loadDismissedCandidates());
  const [isOpen, setIsOpen] = useState(false);

  const visible = (candidates ?? []).filter(
    (candidate) => !dismissed.has(candidateKey(candidate.productIds)),
  );

  if (visible.length === 0) {
    return null;
  }

  const productsById = new Map(allProducts.map((product) => [product.id, product]));

  function handleDismiss(candidate: GroupCandidate) {
    const key = candidateKey(candidate.productIds);
    const next = new Set(dismissed).add(key);
    setDismissed(next);
    saveDismissedCandidates(next);
  }

  return (
    <details onToggle={(event) => setIsOpen(event.currentTarget.open)}>
      <summary className="disclosure">Kan være samme vare ({visible.length})</summary>
      {isOpen && (
        <ul className="flex flex-col pt-2">
          {visible.map((candidate) => (
            <GroupCandidateRow
              key={candidateKey(candidate.productIds)}
              candidate={candidate}
              members={candidate.productIds
                .map((id) => productsById.get(id))
                .filter((member): member is Product => member !== undefined)}
              onDismiss={() => handleDismiss(candidate)}
            />
          ))}
        </ul>
      )}
    </details>
  );
}

export default function ProductsPage() {
  const [query, setQuery] = useState('');
  const [includeSuppressed, setIncludeSuppressed] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set());
  const debouncedQuery = useDebouncedValue(query, DEBOUNCE_MS);
  // Unfiltered, for the candidates block and for naming a variant's parent when the parent itself
  // is filtered out of `data` by the search text (T40, ADR-0019).
  const { data: allProducts } = useProducts();
  const { data, isPending, isError, error } = useProducts({ q: debouncedQuery, includeSuppressed });
  useSearchMiss(query, debouncedQuery, data);
  const idsInResult = new Set((data ?? []).map((product) => product.id));
  const namesById = new Map((allProducts ?? []).map((product) => [product.id, product.name]));
  // A search only returns what matches it, so every variant in a searched result is shown.
  const isSearching = normalizeText(debouncedQuery) !== '';

  // One entry per row that is not folded under a group in the result; a variant whose parent is
  // not in the result is an entry of its own. Paging counts these, so opening a group never
  // pushes its variants onto the next page.
  const topLevel: Product[] = [];
  const variantsByParent = new Map<number, Product[]>();
  for (const product of data ?? []) {
    if (product.parentId !== null && idsInResult.has(product.parentId)) {
      const siblings = variantsByParent.get(product.parentId) ?? [];
      variantsByParent.set(product.parentId, [...siblings, product]);
    } else {
      topLevel.push(product);
    }
  }

  function toggleExpanded(id: number) {
    setExpandedIds((current) => {
      const next = new Set(current);
      if (!next.delete(id)) {
        next.add(id);
      }
      return next;
    });
  }

  return (
    <div className="page">
      <h1 className="page-title">Varer</h1>

      <GroupCandidatesSection allProducts={allProducts ?? []} />

      <div className="stack">
        <label htmlFor="product-search" className="sr-only">
          Søk etter vare
        </label>
        <input
          id="product-search"
          type="text"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setVisibleCount(PAGE_SIZE);
          }}
          placeholder="Søk etter vare …"
          className="field"
        />
        <label className="flex min-h-11 items-center gap-3">
          <input
            type="checkbox"
            checked={includeSuppressed}
            onChange={(event) => {
              setIncludeSuppressed(event.target.checked);
              setVisibleCount(PAGE_SIZE);
            }}
          />
          Vis skjulte
        </label>
      </div>

      {isPending && <p className="text-ink-muted">Laster …</p>}
      {isError && data === undefined && <p>{loadErrorText(error, 'Noe gikk galt')}</p>}
      {data?.length === 0 && <p className="text-ink-muted">Ingen varer funnet.</p>}
      {data !== undefined && data.length > 0 && (
        <ul className="flex flex-col">
          {topLevel.slice(0, visibleCount).map((product) => {
            const variants = variantsByParent.get(product.id) ?? [];
            const isExpanded = isSearching || expandedIds.has(product.id);
            return (
              <Fragment key={product.id}>
                <ProductRow
                  product={product}
                  parentName={
                    product.parentId !== null ? (namesById.get(product.parentId) ?? null) : null
                  }
                  indented={false}
                  toggle={
                    !isSearching && variants.length > 0
                      ? {
                          count: variants.length,
                          isExpanded,
                          onToggle: () => toggleExpanded(product.id),
                        }
                      : undefined
                  }
                />
                {isExpanded &&
                  variants.map((variant) => (
                    <ProductRow key={variant.id} product={variant} parentName={null} indented />
                  ))}
              </Fragment>
            );
          })}
        </ul>
      )}
      {topLevel.length > visibleCount && (
        <button
          type="button"
          onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}
          className="btn btn-secondary"
        >
          Vis flere
        </button>
      )}
    </div>
  );
}
