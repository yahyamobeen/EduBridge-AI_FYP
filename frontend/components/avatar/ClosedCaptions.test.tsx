import { render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { NextIntlClientProvider } from 'next-intl'
import en from '@/messages/en.json'
import { ClosedCaptions } from './ClosedCaptions'

const { fakeAudio } = vi.hoisted(() => ({
  fakeAudio: { currentTime: 0, paused: false } as unknown as HTMLAudioElement,
}))

vi.mock('@/lib/voice/useSpeech', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/voice/useSpeech')>()),
  getCurrentAudioElement: () => fakeAudio,
}))

function renderCaptions({
  text = 'Hello. This is a test sentence.',
  lang = 'en',
  speaking = true,
} = {}) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ClosedCaptions text={text} lang={lang} speaking={speaking} />
    </NextIntlClientProvider>,
  )
}

describe('ClosedCaptions', () => {
  it('renders caption when speaking', () => {
    renderCaptions({ text: 'Hello world.' })

    expect(screen.getByText('Hello world.')).toBeInTheDocument()
  })

  it('does not render when not speaking', () => {
    renderCaptions({ speaking: false })

    expect(screen.queryByRole('region', { name: 'closed captions' })).not.toBeInTheDocument()
  })

  it('clears caption when text is empty', () => {
    renderCaptions({ text: '' })

    expect(screen.queryByRole('region', { name: 'closed captions' })).not.toBeInTheDocument()
  })

  it('renders English LTR without RTL attributes', () => {
    renderCaptions({ text: 'Hello.', lang: 'en' })

    const region = screen.getByRole('region', { name: 'closed captions' })
    expect(region).toHaveAttribute('dir', 'ltr')
  })

  it('renders Urdu RTL with dir=rtl', () => {
    renderCaptions({ text: 'سلام۔', lang: 'ur' })

    const region = screen.getByRole('region', { name: 'closed captions' })
    expect(region).toHaveAttribute('dir', 'rtl')
  })

  it('announces caption changes to screen readers via aria-live', () => {
    renderCaptions({ text: 'First sentence. Second sentence.' })

    const region = screen.getByRole('region', { name: 'closed captions' })
    expect(region).toHaveAttribute('aria-live', 'polite')
  })

  it('advances captions from the shared audio element currentTime, not wall clock', async () => {
    fakeAudio.currentTime = 0
    renderCaptions({ text: 'First sentence here. Second sentence here.' })

    expect(screen.getByText('First sentence here.')).toBeInTheDocument()

    // 'First sentence here.' is 20 chars ≈ 1.43s at 14 chars/sec; 3.5s of
    // audio position lands on the next real sentence without waiting any
    // wall-clock time.
    fakeAudio.currentTime = 3.5
    await waitFor(() =>
      expect(screen.getByText('Second sentence here.')).toBeInTheDocument(),
    )
    fakeAudio.currentTime = 0
  })
})
