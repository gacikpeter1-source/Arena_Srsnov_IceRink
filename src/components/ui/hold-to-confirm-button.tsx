import { useCallback, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'

interface HoldToConfirmButtonProps {
  onConfirm: () => void | Promise<void>
  label: string
  holdingLabel?: string
  holdMs?: number
  disabled?: boolean
  className?: string
  size?: 'default' | 'sm'
  fullWidth?: boolean
}

/**
 * A destructive action (cancelling a booking) that previously fired on a
 * single click with no confirmation step at all — this replaces that with
 * a press-and-hold instead of a blocking window.confirm() dialog: the fill
 * sweeping across the button IS the confirmation, so there's no separate
 * "are you sure?" popup to dismiss. Releasing early or dragging off the
 * button cancels with no action taken.
 */
export function HoldToConfirmButton({
  onConfirm,
  label,
  holdingLabel,
  holdMs = 900,
  disabled,
  className,
  size = 'default',
  fullWidth = true
}: HoldToConfirmButtonProps) {
  const { t } = useTranslation()
  const [holding, setHolding] = useState(false)
  const [done, setDone] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clear = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    setHolding(false)
  }, [])

  const start = useCallback(() => {
    if (disabled || done) return
    setHolding(true)
    timerRef.current = setTimeout(() => {
      setDone(true)
      setHolding(false)
      void onConfirm()
    }, holdMs)
  }, [disabled, done, holdMs, onConfirm])

  return (
    <button
      type="button"
      disabled={disabled || done}
      onPointerDown={start}
      onPointerUp={clear}
      onPointerLeave={clear}
      onPointerCancel={clear}
      onKeyDown={(e) => {
        if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) start()
      }}
      onKeyUp={(e) => {
        if (e.key === 'Enter' || e.key === ' ') clear()
      }}
      className={cn(
        'relative overflow-hidden rounded-md bg-destructive font-medium',
        'text-destructive-foreground select-none touch-none',
        'disabled:opacity-60',
        fullWidth && 'w-full',
        size === 'sm' ? 'px-3 py-1.5 text-xs' : 'px-4 py-2.5 text-sm',
        className
      )}
    >
      <span
        className="absolute inset-0 bg-white/25 origin-left"
        style={{
          transform: `scaleX(${holding ? 1 : 0})`,
          transition: holding ? `transform ${holdMs}ms linear` : 'transform 150ms ease-out'
        }}
        aria-hidden="true"
      />
      <span className="relative">{holding ? holdingLabel ?? t('common.holdToConfirm') : label}</span>
    </button>
  )
}
