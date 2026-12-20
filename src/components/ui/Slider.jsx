import ElasticSlider from './reactbits/ElasticSlider/ElasticSlider.jsx'
import { Minus, Plus } from './icons.js'

// Curseur de Clave : ElasticSlider (React Bits), élastique en bout de course.
export function Slider({ id, value, min, max, step = 1, onChange, ariaLabel, formatValue, decreaseLabel, increaseLabel }) {
  return (
    <ElasticSlider
      id={id}
      className="clave-slider"
      ariaLabel={ariaLabel}
      leftIcon={
        <button
          type="button"
          className="icon-button"
          disabled={value <= min}
          aria-label={decreaseLabel || 'Diminuer'}
          aria-controls={id}
          onClick={() => onChange(Math.max(min, value - step))}
        >
          <Minus size={16} />
        </button>
      }
      rightIcon={
        <button
          type="button"
          className="icon-button"
          disabled={value >= max}
          aria-label={increaseLabel || 'Augmenter'}
          aria-controls={id}
          onClick={() => onChange(Math.min(max, value + step))}
        >
          <Plus size={16} />
        </button>
      }
      value={value}
      startingValue={min}
      maxValue={max}
      isStepped
      stepSize={step}
      valuePosition="none"
      formatValue={formatValue}
      thickness={6}
      activeThickness={10}
      rangeColor="var(--accent)"
      trackColor="var(--surface-3)"
      iconColor="var(--text-3)"
      onChange={(next) => onChange(Math.round(next))}
    />
  )
}
