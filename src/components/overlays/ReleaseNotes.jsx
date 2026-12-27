// Les notes GitHub restent du texte. Seuls les titres et les puces sont mis en forme.
export function ReleaseNotes({ releases }) {
  const lines = releases.filter(item => item.notes).flatMap(({ version, notes }) => [
    ...(releases.length > 1 ? [`## Version ${version}`] : []),
    ...notes.split(/\r?\n/).map(line => line.trim()).filter(Boolean),
  ])
  return (
    <div className="release-notes" tabIndex={0} role="region" aria-label="Notes de version">
      {lines.map((line, index) => {
        const text = line.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\*\*|`/g, '')
        if (/^#{1,6} /.test(text)) return <h3 key={index}>{text.replace(/^#+ /, '')}</h3>
        const bullet = /^(?:[-*+•]|\d+\.)\s+/
        return <p key={index} className={bullet.test(text) ? 'release-item' : undefined}>{text.replace(bullet, '')}</p>
      })}
    </div>
  )
}
