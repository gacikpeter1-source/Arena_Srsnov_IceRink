import { useState } from 'react'
import { Search } from 'lucide-react'
import { Input } from './input'
import { cn } from '@/lib/utils'

interface SearchExpandInputProps {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  className?: string
}

/**
 * A narrow search field that widens on focus (or once it holds a value)
 * instead of always claiming full width in a filter row shared with other
 * fields — collapses back once blurred and empty so it doesn't crowd its
 * siblings when not in use.
 */
export function SearchExpandInput({ value, onChange, placeholder, className }: SearchExpandInputProps) {
  const [focused, setFocused] = useState(false)
  const expanded = focused || value.length > 0

  return (
    <div className={cn('relative transition-[max-width] duration-300 ease-out', expanded ? 'max-w-full' : 'max-w-[9rem]', className)}>
      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" />
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        placeholder={placeholder}
        className="bg-background-dark border-border text-white pl-8 w-full"
      />
    </div>
  )
}
