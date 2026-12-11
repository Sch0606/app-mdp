import ElasticSlider from './reactbits/ElasticSlider/ElasticSlider.jsx'

// Curseur de Clave : ElasticSlider (React Bits), élastique en bout de course.
export function Slider({ value, min, max, step = 1, onChange, ariaLabel, formatValue }) {
  return (
    <ElasticSlider
      className="clave-slider"
      ariaLabel={ariaLabel}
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
