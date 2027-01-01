import { Navigate, useParams } from 'react-router';
import { isoWeekKey, todayInOslo } from '../../shared/dates.ts';
import { formatDateWithRelative } from '../lib/format.ts';
import { useShoppingListDetail } from '../api/queries.ts';
import { loadErrorText } from '../api/client.ts';

/** `isoWeekKey` works for any date within a week, not only its Monday (T32). */
function isoWeekNumber(date: string): number {
  return Number(isoWeekKey(date).split('-W')[1]);
}

export default function ShoppingListDetailPage() {
  const params = useParams<{ id: string }>();
  const id = Number(params.id);
  const { data, isPending, error } = useShoppingListDetail(id);

  if (isPending) {
    return <p className="page text-ink-muted">Laster …</p>;
  }

  if (!data) {
    return <p className="page">{loadErrorText(error, 'Fant ikke handlelisten.')}</p>;
  }

  // The editable list lives at "/"; this page is the read-only look-back at a completed one.
  if (data.status === 'open') {
    return <Navigate to="/" replace />;
  }

  return (
    <div className="page">
      <div className="stack">
        <h1 className="page-title">Handleliste uke {isoWeekNumber(data.weekStart)}</h1>
        {data.completedAt !== null && (
          <p className="text-ink-muted">
            Fullført {formatDateWithRelative(todayInOslo(new Date(data.completedAt)))}
          </p>
        )}
      </div>

      <ul>
        {data.items.map((item) => (
          <li key={item.id} className="py-2">
            <p className="truncate">{item.name}</p>
            <div className="meta flex gap-2">
              {item.quantityText !== null && <span>{item.quantityText}</span>}
              {item.checked && <span>Avkrysset</span>}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
