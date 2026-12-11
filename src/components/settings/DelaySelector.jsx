import { Select } from '../ui/index.js'

export function DelaySelector({ name, className, value, options, onChange, ariaLabel }) {
  return (
    <div className={`delay-select ${className}`} data-name={name} data-value={value}>
      <Select ariaLabel={ariaLabel} options={options} value={value} onChange={onChange} />
    </div>
  )
}
