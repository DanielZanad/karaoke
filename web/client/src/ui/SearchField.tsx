import { LoaderCircle, Search, X, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, type InputHTMLAttributes } from 'react';
import { cx } from './cx';
import './SearchField.css';

type SearchFieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type' | 'size'> & {
  value: string;
  onValueChange: (value: string) => void;
  /** Accessible name of the input. */
  label: string;
  loading?: boolean;
  /** Small chip naming where results come from, like "YouTube" or "Library". */
  source?: { label: string; icon?: LucideIcon };
  /** A key that focuses the field from anywhere on the page; `null` turns it off. */
  shortcut?: string | null;
};

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

/** The large search box: shortcut key when empty, clear button once something is typed. */
export function SearchField({
  value,
  onValueChange,
  label,
  loading = false,
  source,
  shortcut = '/',
  className,
  placeholder,
  ...rest
}: SearchFieldProps) {
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!shortcut) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== shortcut || event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return;
      event.preventDefault();
      input.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shortcut]);

  const SourceIcon = source?.icon;
  return (
    <div className={cx('k-search', loading && 'k-search--loading', className)}>
      {loading ? (
        <LoaderCircle className="k-search__icon k-spin" size={20} aria-hidden />
      ) : (
        <Search className="k-search__icon" size={20} aria-hidden />
      )}
      <input
        ref={input}
        type="search"
        className="k-search__input"
        aria-label={label}
        aria-busy={loading || undefined}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && value) {
            event.preventDefault();
            onValueChange('');
          }
        }}
        {...rest}
      />
      {source && (
        <span className="k-search__source">
          {SourceIcon && <SourceIcon size={14} aria-hidden />}
          {source.label}
        </span>
      )}
      {value ? (
        <button
          type="button"
          className="k-search__clear"
          aria-label="Clear the search"
          onClick={() => {
            onValueChange('');
            input.current?.focus();
          }}
        >
          <X size={16} aria-hidden />
        </button>
      ) : (
        shortcut && (
          <kbd className="k-search__key" title={`Press ${shortcut} to search`}>
            {shortcut}
          </kbd>
        )
      )}
    </div>
  );
}
