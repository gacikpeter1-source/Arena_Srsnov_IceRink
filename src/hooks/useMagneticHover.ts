import { useRef, useState, type MouseEvent } from 'react'

/**
 * A small cursor-follow pull for the hub's own service cards — these are
 * pure navigation (no form inputs, nothing the pull could get in the way
 * of), so a subtle magnetic tilt toward the pointer is a safe, decorative
 * touch. Clamped to a few pixels; a plain CSS transition handles snapping
 * back to rest on mouse-leave (no transition while actively following,
 * so the pull itself doesn't lag the cursor).
 */
export function useMagneticHover<T extends HTMLElement>(strength = 0.25, max = 10) {
  const ref = useRef<T>(null)
  const [style, setStyle] = useState<{ transform: string; transition?: string }>({ transform: 'translate(0, 0)' })

  const onMouseMove = (e: MouseEvent<T>) => {
    const el = ref.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const relX = e.clientX - (rect.left + rect.width / 2)
    const relY = e.clientY - (rect.top + rect.height / 2)
    const x = Math.max(-max, Math.min(max, relX * strength))
    const y = Math.max(-max, Math.min(max, relY * strength))
    setStyle({ transform: `translate(${x}px, ${y}px)`, transition: 'transform 80ms linear' })
  }

  const onMouseLeave = () => {
    setStyle({ transform: 'translate(0, 0)', transition: 'transform 300ms ease-out' })
  }

  return { ref, onMouseMove, onMouseLeave, style }
}
