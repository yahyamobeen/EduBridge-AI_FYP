'use client'

import { AlertCircleIcon } from '@/components/ui/Icon'

type Props = {
  /** Human-readable explanation of why the avatar could not load. */
  message: string
}

/**
 * Fallback UI rendered when WebGL is unavailable or the avatar model fails
 * to load. TTS audio playback continues uninterrupted — the fallback only
 * replaces the 3D visual, never the audio.
 */
export function AvatarErrorFallback({ message }: Props) {
  return (
    <div
      role="status"
      aria-label="Avatar unavailable"
      className="flex flex-col items-center justify-center gap-2 p-4 rounded-xl border border-outline-variant/40 bg-surface-container-low"
    >
      <AlertCircleIcon className="h-6 w-6 text-on-surface-variant" />
      <p className="text-body-sm text-on-surface-variant text-center">{message}</p>
    </div>
  )
}
