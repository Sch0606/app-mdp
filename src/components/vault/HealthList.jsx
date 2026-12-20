import { useLayoutEffect, useRef, useState } from 'react'

const PAGE_SIZE = 5

export function HealthList({ items, className, noun, children }) {
  const [page, setPage] = useState(0)
  const list = useRef(null)
  const lastPage = Math.max(0, Math.ceil(items.length / PAGE_SIZE) - 1)
  const current = Math.min(page, lastPage)
  const start = current * PAGE_SIZE
  const remaining = items.length - start - PAGE_SIZE
  const plural = remaining > 1 ? 's' : ''
  const previous = useRef(current)

  useLayoutEffect(() => {
    if (page !== current) setPage(current)
    if (previous.current !== current) {
      list.current.querySelector('button')?.focus()
      previous.current = current
    }
  }, [page, current])

  return (
    <div className={className} ref={list}>
      {items.slice(start, start + PAGE_SIZE).map(children)}
      {lastPage > 0 && (
        <small className="health-pages">
          {current > 0 && <button type="button" onClick={() => setPage(current - 1)}>Précédentes</button>}
          {remaining > 0 && (
            <button type="button" onClick={() => setPage(current + 1)}>
              {remaining} autre{plural} {noun}{plural}
            </button>
          )}
        </small>
      )}
    </div>
  )
}
