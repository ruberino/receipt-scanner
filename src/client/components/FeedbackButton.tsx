import { useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useLocation } from 'react-router';
import { FEEDBACK_MAX } from '../../shared/usage.ts';
import { sendFeedback } from '../lib/usage.ts';
import { useToast } from './Toast.tsx';

export default function FeedbackButton() {
  const [isOpen, setIsOpen] = useState(false);
  const [text, setText] = useState('');
  const [failed, setFailed] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const { pathname } = useLocation();
  const { showToast } = useToast();
  // Moves on every open and close, so a send can tell whether its dialog is still the one shown.
  const dialogRef = useRef(0);

  function open() {
    dialogRef.current += 1;
    setIsOpen(true);
  }

  function close() {
    dialogRef.current += 1;
    setIsOpen(false);
    // A text still on its way is kept, in case the send fails.
    if (!isSending) {
      setText('');
    }
    setIsSending(false);
    setFailed(false);
    triggerRef.current?.focus();
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (isSending) {
      return;
    }
    const dialog = dialogRef.current;
    setIsSending(true);
    setFailed(false);
    try {
      await sendFeedback(text.trim(), pathname);
    } catch {
      if (dialogRef.current === dialog) {
        setIsSending(false);
        setFailed(true);
      }
      return;
    }
    showToast('Takk, notert');
    if (dialogRef.current === dialog) {
      setIsOpen(false);
      setText('');
      setIsSending(false);
      triggerRef.current?.focus();
    } else if (dialogRef.current === dialog + 1) {
      setText('');
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key === 'Escape') {
      close();
      return;
    }
    if (event.key !== 'Tab') {
      return;
    }
    const focusable = event.currentTarget.querySelectorAll<HTMLElement>(
      'textarea, button:not(:disabled)',
    );
    const edge = event.shiftKey ? focusable[0] : focusable[focusable.length - 1];
    if (document.activeElement === edge) {
      event.preventDefault();
      (event.shiftKey ? focusable[focusable.length - 1] : focusable[0])?.focus();
    }
  }

  return (
    <div className="flex justify-center px-5 pb-4">
      <button
        ref={triggerRef}
        type="button"
        onClick={open}
        className="btn btn-quiet text-meta text-ink-muted"
      >
        Dette irriterte meg
      </button>
      {isOpen && (
        // Anchored to the top, so the phone keyboard does not cover it.
        <div className="fixed inset-0 z-20 flex items-start justify-center overflow-y-auto bg-ink/40 px-4 pt-6">
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby="feedback-label"
            onSubmit={(event) => void handleSubmit(event)}
            onKeyDown={handleKeyDown}
            className="stack w-full max-w-md rounded-2xl bg-paper p-5 shadow-lg"
          >
            <label id="feedback-label" htmlFor="feedback-text" className="label">
              Hva irriterte deg?
            </label>
            <textarea
              id="feedback-text"
              autoFocus
              rows={3}
              maxLength={FEEDBACK_MAX}
              value={text}
              onChange={(event) => setText(event.target.value)}
              className="field"
            />
            {failed && (
              <p role="alert" className="text-danger">
                Fikk ikke sendt. Teksten står her, prøv igjen.
              </p>
            )}
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={text.trim() === ''}
                // Not `disabled` while sending: that would drop the focus out of the dialog.
                aria-disabled={isSending}
                className="btn btn-primary aria-disabled:opacity-50"
              >
                Send
              </button>
              <button type="button" onClick={close} className="btn btn-secondary">
                Avbryt
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
