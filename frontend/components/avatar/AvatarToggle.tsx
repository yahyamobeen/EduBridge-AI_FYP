'use client'

import { AvatarIcon } from '@/components/ui/Icon'

type Props = {
  /** Tooltip / accessible label shown on hover and to screen readers. */
  label: string
  /** Whether the avatar panel is currently open. */
  isOpen: boolean
  /** Callback fired when the toggle is clicked. */
  onToggle: () => void
}

/**
 * Icon-only avatar toggle button. No visible text — the AvatarIcon is
 * self-explanatory. When the avatar panel is open the button turns dark
 * (primary background) to indicate avatar mode is enabled.
 *
 * Accessibility is provided via aria-label, aria-pressed and a title tooltip.
 */
export function AvatarToggle({ label, isOpen, onToggle }: Props) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={label}
      aria-pressed={isOpen}
      title={label}
      className={`flex h-9 w-9 items-center justify-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2 ${
        isOpen
          ? 'bg-primary text-on-primary'
          : 'bg-surface text-on-surface-variant hover:bg-surface-variant'
      }`}
    >
      <AvatarIcon className="h-5 w-5" aria-hidden="true" />
    </button>
  )
}
