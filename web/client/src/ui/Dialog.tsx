import type { LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { Button } from './Button';
import { cx } from './cx';
import './Dialog.css';

type DialogProps = {
  open: boolean;
  title: string;
  children: ReactNode;
  icon?: LucideIcon;
  /** `danger` for destructive actions: red icon and confirm button. */
  tone?: 'default' | 'danger';
  confirmLabel: string;
  confirmIcon?: LucideIcon;
  /** Null when there is nothing to cancel, only something to read. */
  cancelLabel?: string | null;
  onConfirm: () => void;
  /** Called for the cancel button, Escape and a click outside the panel. */
  onCancel: () => void;
  /** Keeps the dialog open with a spinner while the action runs. */
  busy?: boolean;
};

/**
 * Confirmation dialog on the native `<dialog>` element: it traps focus, closes
 * on Escape and returns focus to what opened it. Focus starts on Cancel, the
 * safe choice.
 */
export function Dialog({
  open,
  title,
  children,
  icon: Icon,
  tone = 'default',
  confirmLabel,
  confirmIcon,
  cancelLabel = 'Cancel',
  onConfirm,
  onCancel,
  busy = false,
}: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const bodyId = useId();

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);

  return (
    <dialog
      ref={dialog}
      className={cx('k-dialog', `k-dialog--${tone}`)}
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
    >
      {open && (
        <div className="k-dialog__panel">
          <div className="k-dialog__top">
            {Icon && (
              <span className="k-dialog__icon" aria-hidden>
                <Icon size={18} />
              </span>
            )}
            <div className="k-dialog__text">
              <h2 className="k-dialog__title" id={titleId}>
                {title}
              </h2>
              <div className="k-dialog__body" id={bodyId}>
                {children}
              </div>
            </div>
          </div>
          <div className="k-dialog__actions">
            {cancelLabel !== null && (
              <Button tone="secondary" onClick={onCancel} disabled={busy} autoFocus>
                {cancelLabel}
              </Button>
            )}
            <Button
              tone={tone === 'danger' ? 'danger' : 'primary'}
              className="k-dialog__confirm"
              icon={confirmIcon}
              loading={busy}
              onClick={onConfirm}
            >
              {confirmLabel}
            </Button>
          </div>
        </div>
      )}
    </dialog>
  );
}
