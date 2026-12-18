import type { CSSProperties, InputHTMLAttributes } from 'react';
import { cx } from './cx';
import { sliderPercent } from './logic';
import './Slider.css';

type SliderProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type' | 'min' | 'max'> & {
  value: number;
  onValueChange: (value: number) => void;
  /** Accessible name. */
  label: string;
  min?: number;
  max?: number;
  step?: number;
  /** Spoken value, like "72 percent". */
  valueText?: string;
};

/** Horizontal fader: a native range input drawn as the design's Slider. */
export function Slider({
  value,
  onValueChange,
  label,
  min = 0,
  max = 1,
  step = 0.01,
  valueText,
  className,
  style,
  ...rest
}: SliderProps) {
  return (
    <input
      type="range"
      className={cx('k-slider', className)}
      aria-label={label}
      aria-valuetext={valueText}
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(event) => onValueChange(Number(event.target.value))}
      style={{ ...style, '--k-slider-pct': `${sliderPercent(value, min, max)}%` } as CSSProperties}
      {...rest}
    />
  );
}
