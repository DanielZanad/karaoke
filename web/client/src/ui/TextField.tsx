import { CircleAlert, type LucideIcon } from 'lucide-react';
import { useId, type InputHTMLAttributes, type ReactNode, type Ref } from 'react';
import { cx } from './cx';
import './TextField.css';

type TextFieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> & {
  label: string;
  hint?: ReactNode;
  /** Replaces the hint, turns the field red and sets `aria-invalid`. */
  error?: ReactNode;
  icon?: LucideIcon;
  /** Reaches the <input>, e.g. to focus it. */
  ref?: Ref<HTMLInputElement>;
};

/** Labelled text input with an optional leading icon, hint and error (the design's Input). */
export function TextField({ label, hint, error, icon: Icon, id, className, disabled, ...rest }: TextFieldProps) {
  const fallbackId = useId();
  const inputId = id ?? fallbackId;
  const noteId = `${inputId}-note`;
  const note = error ?? hint;
  return (
    <div className={cx('k-field', error ? 'k-field--error' : null, disabled && 'k-field--disabled', className)}>
      <label className="k-field__label" htmlFor={inputId}>
        {label}
      </label>
      <div className="k-field__control">
        {Icon && <Icon className="k-field__icon" size={16} aria-hidden />}
        <input
          id={inputId}
          className="k-field__input"
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={note ? noteId : undefined}
          {...rest}
        />
        {error && <CircleAlert className="k-field__alert" size={16} aria-hidden />}
      </div>
      {note && (
        <p className="k-field__note" id={noteId}>
          {note}
        </p>
      )}
    </div>
  );
}
