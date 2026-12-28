import { Button, type ButtonProps } from './button'
import { cn } from '@/lib/utils'

interface ProgressButtonProps extends ButtonProps {
  loading?: boolean
  loadingLabel?: string
}

/**
 * The main booking submit button previously just swapped its own label to
 * a "booking..." string while disabled, with no other feedback that
 * something is actually happening — a thin sweeping bar along the bottom
 * edge gives the wait a visible sense of progress (indeterminate, since
 * there's no real percentage to report: the write is a single Firestore
 * transaction, not a multi-step upload).
 */
export function ProgressButton({ loading, loadingLabel, disabled, children, className, ...props }: ProgressButtonProps) {
  return (
    <Button disabled={disabled || loading} className={cn('relative overflow-hidden', className)} {...props}>
      {loading ? loadingLabel ?? children : children}
      {loading && (
        <span className="absolute bottom-0 left-0 h-[3px] w-1/3 bg-white/70 animate-progress-sweep" aria-hidden="true" />
      )}
    </Button>
  )
}
