// La fenêtre ne prend jamais le focus : selon le système, le clic complet
// n’arrive pas toujours. L’action part donc dès l’appui du bouton principal ;
// le tactile attend le clic pour permettre le défilement de la liste.
export function pressHandlers(action) {
  return {
    onPointerDown: (event) => {
      if (event.button !== 0 || !event.isPrimary || event.pointerType === 'touch') return
      event.preventDefault()
      action()
    },
    onClick: (event) => {
      if (event.detail === 0 || event.nativeEvent.pointerType === 'touch') action()
    },
  }
}
