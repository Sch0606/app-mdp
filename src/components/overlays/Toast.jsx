import { CheckCircle2 } from '../ui/icons.js'
import { SwipeToast } from '../ui/index.js'

// Notification éphémère : SwipeToast (React Bits). Se ferme seule, au glissé ou avec Échap.
export function Toast({ message, onDismiss }) {
  return (
    <div id="toast" className="toast-region" role="status" aria-live="polite" aria-atomic="true">
      {message && (
        <SwipeToast
          key={message}
          className="clave-toast"
          title={message}
          icon={<CheckCircle2 size={17} />}
          duration={2600}
          width={360}
          radius={16}
          background="var(--toast-bg)"
          color="var(--toast-ink)"
          fuseColor="var(--accent-text)"
          announce={false}
          onClose={onDismiss}
        />
      )}
    </div>
  )
}
