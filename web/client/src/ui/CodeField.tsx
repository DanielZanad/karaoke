import { useState, type InputHTMLAttributes } from 'react';
import { cx } from './cx';
import { codeCells, normalizeCode, PARTY_CODE_LENGTH } from './logic';
import './CodeField.css';

type CodeFieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type' | 'size'> & {
  value: string;
  /** Receives the code normalized: uppercase, code characters only, at most `length`. */
  onValueChange: (value: string) => void;
  /** Accessible name of the input. */
  label: string;
  length?: number;
  error?: boolean;
};

/**
 * One box per character of a party code (the design's Code Cell). A single
 * real input sits over the boxes, so typing, pasting, autofill and screen
 * readers work as with any text field.
 */
export function CodeField({
  value,
  onValueChange,
  label,
  length = PARTY_CODE_LENGTH,
  error = false,
  className,
  onFocus,
  onBlur,
  ...rest
}: CodeFieldProps) {
  const [focused, setFocused] = useState(false);
  return (
    <div className={cx('k-code', className)}>
      <input
        className="k-code__input"
        type="text"
        inputMode="text"
        autoCapitalize="characters"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        maxLength={length + 4}
        aria-label={label}
        aria-invalid={error || undefined}
        value={value}
        onChange={(event) => onValueChange(normalizeCode(event.target.value, length))}
        onFocus={(event) => {
          setFocused(true);
          onFocus?.(event);
        }}
        onPointerUp={(event) => {
          // The text is invisible, so a tap anywhere puts the caret after the last character.
          const end = event.currentTarget.value.length;
          event.currentTarget.setSelectionRange(end, end);
        }}
        onBlur={(event) => {
          setFocused(false);
          onBlur?.(event);
        }}
        {...rest}
      />
      <div className="k-code__cells" aria-hidden>
        {codeCells(value, length, { focused, error }).map((cell, index) => (
          <span key={index} className={`k-code__cell k-code__cell--${cell.state}`}>
            {cell.char || '·'}
          </span>
        ))}
      </div>
    </div>
  );
}
