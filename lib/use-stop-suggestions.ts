'use client'

import { useEffect, useRef, useState } from 'react'

const DEBOUNCE_MS = 300

async function fetchStopSuggestions(query: string, area: string, signal: AbortSignal): Promise<string[]> {
  const res = await fetch(
    `/api/stops/search?q=${encodeURIComponent(query)}&area=${encodeURIComponent(area)}`,
    { signal }
  )
  const json: { success: boolean; data?: { stopName: string }[] } = await res.json()
  return json.success ? (json.data ?? []).map((s) => s.stopName) : []
}

/** バス停の入力候補。入力が変わったら前の要求は中断し、遅れて届いた応答で今の候補を上書きしない */
export function useStopSuggestions(area: string) {
  const [data, setData] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const pending = useRef<AbortController | null>(null)

  useEffect(() => () => pending.current?.abort(), [])

  /** 検索せずに候補を置き換える */
  const show = (names: string[]) => {
    pending.current?.abort()
    setData(names)
    setLoading(false)
  }

  const search = (query: string) => {
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    setLoading(true)
    const timer = setTimeout(async () => {
      const names = await fetchStopSuggestions(query, area, controller.signal).catch(() => [])
      if (controller.signal.aborted) return
      setData(names)
      setLoading(false)
    }, DEBOUNCE_MS)
    controller.signal.addEventListener('abort', () => clearTimeout(timer))
  }

  return { data, loading, show, search }
}
