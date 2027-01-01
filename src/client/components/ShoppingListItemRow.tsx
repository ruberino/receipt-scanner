import { useState } from 'react';
import type { ShoppingListItem } from '../../shared/schemas.ts';
import { apiErrorMessage } from '../lib/errorMessage.ts';
import { useShownError } from '../lib/useShownError.ts';
import { useUpdateShoppingListItem } from '../api/queries.ts';
import { useToast } from './Toast.tsx';

type ShoppingListItemRowProps = {
  item: ShoppingListItem;
  onToggle: () => void;
  onRemove: () => void;
};

/** Removal itself is deferred by `OpenListView` (T31): tapping the `×` here only tells the parent,
 * which hides the row, offers `Angre`, and sends the delete once the undo window passes.
 * The whole row (checkbox and text) toggles checked, as it did before T32 (T18 F1): checking off
 * is done many times per trip, one-handed, and deserves the row as its target. A dedicated pencil
 * button opens inline editing of the name and quantity instead (T32 review F1) — editing is rare.
 */
export default function ShoppingListItemRow({
  item,
  onToggle,
  onRemove,
}: ShoppingListItemRowProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [name, setName] = useState(item.name);
  const [quantityText, setQuantityText] = useState(item.quantityText ?? '');
  const [nameError, setNameError] = useState<string | null>(null);
  useShownError(nameError);
  const updateItem = useUpdateShoppingListItem();
  const { showToast } = useToast();

  function openEdit() {
    setName(item.name);
    setQuantityText(item.quantityText ?? '');
    setNameError(null);
    setIsEditing(true);
  }

  function handleSave() {
    const trimmedName = name.trim();
    if (trimmedName === '') {
      setNameError('Navnet kan ikke være tomt');
      return;
    }
    setNameError(null);

    const nextQuantityText = quantityText.trim() === '' ? null : quantityText.trim();
    const body: { name?: string; quantityText?: string | null } = {};
    if (trimmedName !== item.name) {
      body.name = trimmedName;
    }
    if (nextQuantityText !== item.quantityText) {
      body.quantityText = nextQuantityText;
    }
    if (Object.keys(body).length === 0) {
      setIsEditing(false);
      return;
    }

    updateItem.mutate(
      { id: item.id, ...body },
      {
        onSuccess: () => {
          showToast('Varen er oppdatert');
          setIsEditing(false);
        },
        onError: (mutationError) => showToast(apiErrorMessage(mutationError)),
      },
    );
  }

  if (isEditing) {
    return (
      <li className="stack py-2">
        {item.reason !== null && <p className="meta">{item.reason}</p>}
        <label htmlFor={`shopping-item-name-${item.id}`} className="label">
          Navn
        </label>
        <input
          id={`shopping-item-name-${item.id}`}
          type="text"
          value={name}
          onChange={(event) => setName(event.target.value)}
          className="field"
        />
        {nameError !== null && (
          <p role="alert" className="text-danger">
            {nameError}
          </p>
        )}

        <label htmlFor={`shopping-item-quantity-${item.id}`} className="label">
          Antall
        </label>
        <input
          id={`shopping-item-quantity-${item.id}`}
          type="text"
          value={quantityText}
          onChange={(event) => setQuantityText(event.target.value)}
          className="field"
        />

        <div className="flex gap-2">
          <button
            type="button"
            onClick={handleSave}
            disabled={updateItem.isPending}
            className="btn btn-primary flex-1"
          >
            Lagre
          </button>
          <button type="button" onClick={() => setIsEditing(false)} className="btn btn-secondary">
            Avbryt
          </button>
        </div>
      </li>
    );
  }

  return (
    <li className="flex items-center">
      <label className="flex min-h-11 min-w-0 flex-1 items-center gap-3">
        <input
          type="checkbox"
          checked={item.checked}
          onChange={onToggle}
          data-usage="toggle-item"
          aria-label={`Merk ${item.name} som kjøpt`}
          className="h-6 w-6 flex-shrink-0"
        />
        <span
          className={`flex min-w-0 flex-1 items-baseline ${item.checked ? 'text-ink-muted line-through' : ''}`}
        >
          <span className="truncate">{item.name}</span>
          {item.quantityText !== null && (
            <span className="meta sep max-w-1/2 flex-shrink-0 truncate">{item.quantityText}</span>
          )}
        </span>
      </label>
      <button
        type="button"
        onClick={openEdit}
        data-usage="edit-item"
        aria-label={`Rediger ${item.name}`}
        className="flex h-11 w-11 flex-shrink-0 items-center justify-center text-ink-muted"
      >
        ✎
      </button>
      <button
        type="button"
        onClick={onRemove}
        data-usage="remove-item"
        aria-label={`Fjern ${item.name}`}
        className="flex h-11 w-11 flex-shrink-0 items-center justify-center text-ink-muted"
      >
        ×
      </button>
    </li>
  );
}
