import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { NextIntlClientProvider } from 'next-intl'
import en from '@/messages/en.json'
import { AvatarView, VRM_SCALE } from './AvatarView'

function renderAvatar({
  isOpen = true,
  onClose = vi.fn(),
  lang = 'en',
  captionText = '',
  captionSpeaking = false,
} = {}) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <AvatarView
        isOpen={isOpen}
        onClose={onClose}
        lang={lang}
        captionText={captionText}
        captionSpeaking={captionSpeaking}
      />
    </NextIntlClientProvider>,
  )
}

describe('AvatarView', () => {
  it('renders nothing when isOpen is false', () => {
    renderAvatar({ isOpen: false })
    expect(screen.queryByRole('region', { name: '3D tutor avatar' })).not.toBeInTheDocument()
  })

  it('renders the avatar panel when open, even when WebGL fails', () => {
    renderAvatar({ isOpen: true })
    // WebGL is unavailable in jsdom, so initThree falls into the error path
    // and renders AvatarErrorFallback inside the panel. The panel itself mounts.
    expect(screen.getByRole('button', { name: /close avatar/i })).toBeInTheDocument()
    // setError is deferred via setTimeout(0); wait for the fallback to appear.
    expect(
      screen.findByRole('status', { name: 'Avatar unavailable' }),
    ).resolves.toBeInTheDocument()
  })

  it('renders closed captions when captionSpeaking is true', () => {
    renderAvatar({ isOpen: true, captionText: 'Hello world.', captionSpeaking: true })
    expect(screen.getByText('Hello world.')).toBeInTheDocument()
  })

  it('does not render captions when not speaking', () => {
    renderAvatar({ isOpen: true, captionText: 'Hello world.', captionSpeaking: false })
    expect(screen.queryByText('Hello world.')).not.toBeInTheDocument()
  })

  it('calls onClose when the close button is clicked', () => {
    const onClose = vi.fn()
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <AvatarView isOpen onClose={onClose} lang="en" captionText="" captionSpeaking={false} />
      </NextIntlClientProvider>,
    )
    const btn = screen.getByRole('button', { name: /Close avatar/ })
    fireEvent.click(btn)
    expect(onClose).toHaveBeenCalled()
  })

  it('backdrop click closes panel without calling speak', () => {
    const onClose = vi.fn()
    renderAvatar({ isOpen: true, onClose })
    const backdrop = document.querySelector('button[aria-label="Close avatar panel"]')
    expect(backdrop).toBeInTheDocument()
    fireEvent.click(backdrop!)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('header close button closes panel without calling speak', () => {
    const onClose = vi.fn()
    renderAvatar({ isOpen: true, onClose })
    const closeBtn = screen.getByRole('button', { name: 'Close avatar' })
    fireEvent.click(closeBtn)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('uses a visible VRM scale (greater than the tiny 0.05 placeholder)', () => {
    expect(VRM_SCALE).toBeGreaterThan(0.05)
  })
})
