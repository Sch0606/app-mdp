import { useEffect, useRef } from 'react'

export function EntryConflictReview({ review, onChange }) {
  const heading = useRef(null)
  useEffect(() => {
    heading.current?.focus()
  }, [review.reference])

  function choose(field, value) {
    onChange({ ...review, choices: { ...review.choices, [field]: value } })
  }

  return (
    <section className="edit-review" aria-labelledby="edit-review-heading">
      <h3 id="edit-review-heading" tabIndex={-1} ref={heading}>Modifications simultanées</h3>
      <p>Choisissez la version à garder pour chaque champ. Les autres modifications seront réunies.</p>
      <p>Si vous fermez la fiche ou verrouillez Clave avant de valider, le brouillon sera perdu.</p>
      {review.fields.map(field => (
        <fieldset key={field}>
          <legend>{field}</legend>
          <label><input type="radio" name={field} checked={review.choices[field] === 'coffre'} onChange={() => choose(field, 'coffre')} /> Version du coffre</label>
          <label><input type="radio" name={field} checked={review.choices[field] === 'brouillon'} onChange={() => choose(field, 'brouillon')} /> Mon brouillon</label>
        </fieldset>
      ))}
    </section>
  )
}
