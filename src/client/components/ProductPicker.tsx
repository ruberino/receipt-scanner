import { useState, type KeyboardEvent } from 'react';
import type { Product } from '../../shared/schemas.ts';
import { normalizeText } from '../../shared/normalize.ts';
import { apiErrorMessage } from '../lib/errorMessage.ts';
import { findExactProduct, searchResults } from '../lib/productSearch.ts';
import { useDebouncedValue } from '../lib/useDebouncedValue.ts';
import { useSearchMiss } from '../lib/useSearchMiss.ts';
import { useProductSearch, useUpdateReceiptLine } from '../api/queries.ts';
import { useToast } from './Toast.tsx';

const DEBOUNCE_MS = 200;

type ProductPickerProps = {
  lineId: number;
  receiptId: number;
  currentProduct: { id: number; name: string } | null;
};

export default function ProductPicker({ lineId, receiptId, currentProduct }: ProductPickerProps) {
  const [query, setQuery] = useState(currentProduct?.name ?? '');
  const [isOpen, setIsOpen] = useState(false);
  const debouncedQuery = useDebouncedValue(query, DEBOUNCE_MS);
  const { data: results } = useProductSearch(debouncedQuery, isOpen);
  const updateLine = useUpdateReceiptLine(receiptId);
  const { showToast } = useToast();
  // The field starts with the product's own name, which nobody has searched for.
  const [hasTyped, setHasTyped] = useState(false);
  const recordMiss = useSearchMiss(query, debouncedQuery, hasTyped ? results : undefined);

  function resetQuery() {
    setQuery(currentProduct?.name ?? '');
    setHasTyped(false);
  }

  const trimmedQuery = query.trim();
  const normalizedQuery = normalizeText(trimmedQuery);
  const exactMatch =
    trimmedQuery.length > 0 ? findExactProduct(results ?? [], trimmedQuery) : undefined;
  const showCreateOption = isOpen && trimmedQuery.length > 0 && exactMatch === undefined;
  const { shown, hint } = searchResults(results ?? [], trimmedQuery);

  function selectProduct(product: Product) {
    setQuery(product.name);
    setHasTyped(false);
    setIsOpen(false);
    updateLine.mutate(
      { lineId, productId: product.id },
      {
        onSuccess: () => showToast('Varen er oppdatert'),
        onError: (mutationError) => {
          showToast(apiErrorMessage(mutationError));
          resetQuery();
        },
      },
    );
  }

  function createProduct() {
    recordMiss();
    const name = trimmedQuery;
    setIsOpen(false);
    updateLine.mutate(
      { lineId, newProductName: name },
      {
        onSuccess: () => showToast('Varen er oppdatert'),
        onError: (mutationError) => {
          showToast(apiErrorMessage(mutationError));
          resetQuery();
        },
      },
    );
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') {
      setIsOpen(false);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!isOpen || normalizedQuery === '') {
        return;
      }
      // The field already says what the line is: nothing to change, and nothing to teach.
      if (currentProduct !== null && normalizeText(currentProduct.name) === normalizedQuery) {
        setIsOpen(false);
      } else if (exactMatch) {
        selectProduct(exactMatch);
      } else {
        createProduct();
      }
    }
  }

  return (
    <div className="relative">
      <input
        type="text"
        role="combobox"
        aria-expanded={isOpen}
        aria-autocomplete="list"
        aria-label="Vare"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setHasTyped(true);
          setIsOpen(true);
        }}
        onFocus={() => setIsOpen(true)}
        onBlur={() => setIsOpen(false)}
        onKeyDown={handleKeyDown}
        placeholder="Søk etter vare …"
        className="field"
      />
      {isOpen && (
        // Keeps focus in the input while the list's own scrollbar is used.
        <ul role="listbox" className="popover" onMouseDown={(event) => event.preventDefault()}>
          {shown.map((product) => (
            <li key={product.id} role="option" aria-selected={currentProduct?.id === product.id}>
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => selectProduct(product)}
                className="option"
              >
                {product.name}
              </button>
            </li>
          ))}
          {hint !== null && <li className="meta px-4 py-2">{hint}</li>}
          {showCreateOption && (
            <li role="option">
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={createProduct}
                className="option font-semibold text-accent"
              >
                Opprett «{trimmedQuery}»
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
