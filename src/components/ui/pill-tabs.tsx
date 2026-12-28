import { useEffect, useRef, useState } from 'react'
import { cn } from '@/lib/utils'

interface PillTabsOption {
  value: string
  label: string
}

interface PillTabsProps {
  options: PillTabsOption[]
  value: string
  onChange: (value: string) => void
  className?: string
}

/**
 * A tab group where the active background is one shared pill that glides
 * to the clicked tab instead of each button getting its own flat
 * highlight — used for the few small, fixed-option view switchers in this
 * app (list/grid, month/week/list) rather than every button pair, since
 * the glide only reads as an improvement when the options sit in one row
 * with a shared track.
 */
export function PillTabs({ options, value, onChange, className }: PillTabsProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const buttonRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const [pillStyle, setPillStyle] = useState<{ left: number; width: number } | null>(null)

  useEffect(() => {
    const btn = buttonRefs.current[value]
    const container = containerRef.current
    if (btn && container) {
      setPillStyle({ left: btn.offsetLeft, width: btn.offsetWidth })
    }
  }, [value, options])

  return (
    <div
      ref={containerRef}
      className={cn('relative inline-flex gap-1 bg-background-dark border border-border rounded-md p-1 w-fit', className)}
    >
      {pillStyle && (
        <span
          className="absolute top-1 bottom-1 bg-primary rounded transition-[left,width] duration-300 ease-out"
          style={{ left: pillStyle.left, width: pillStyle.width }}
          aria-hidden="true"
        />
      )}
      {options.map((opt) => (
        <button
          key={opt.value}
          ref={(el) => {
            buttonRefs.current[opt.value] = el
          }}
          type="button"
          onClick={() => onChange(opt.value)}
          className={cn(
            'relative z-10 px-3 py-1.5 rounded-md text-sm transition-colors duration-200',
            value === opt.value ? 'text-primary-foreground' : 'text-text-secondary hover:text-primary'
          )}
        >
          {opt.label}
        </button>
      ))}
    </div>
  )
}
