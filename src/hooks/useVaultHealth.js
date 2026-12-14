import { useEffect, useState } from 'react'
import { tauri } from '../lib/tauri.js'

export function useVaultHealth(categories, unlocked) {
  const [analysis, setAnalysis] = useState(null)
  useEffect(() => {
    let current = true
    if (!unlocked) {
      setAnalysis(null)
      return
    }
    tauri.invoke('analyser_coffre').then(report => {
      if (!report?.indicators || !Array.isArray(report.pairs)) throw new Error('Analyse incomplète.')
      if (current) setAnalysis({ categories, report })
    }).catch(() => {
      if (current) setAnalysis({ categories, report: { error: true } })
    })
    return () => { current = false }
  }, [categories, unlocked])
  return unlocked && analysis?.categories === categories ? analysis.report : null
}
