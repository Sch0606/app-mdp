import { createContext, useContext } from 'react'

export const TagColorsContext = createContext({})

export function useTagColor(tag) {
  const colors = useContext(TagColorsContext)
  return tag && Object.hasOwn(colors, tag) ? colors[tag] : null
}
