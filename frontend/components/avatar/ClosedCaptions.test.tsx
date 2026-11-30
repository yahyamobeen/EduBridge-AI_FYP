import { render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { NextIntlClientProvider } from 'next-intl'
import en from '@/messages/en.json'
import { ClosedCaptions } from './ClosedCaptions'

const { fakeAudio } = vi.hoisted(() => ({
  fakeAudio: {
    currentTime: 0,
    paused: false,
    duration: Number.NaN,
  } as { currentTime: number; paused: boolean; duration: number },
}))

vi.mock('@/lib/voice/useSpeech', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/voice/useSpeech')>()),
  getCurrentAudioElement: () => fakeAudio as unknown as HTMLAudioElement,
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

  it('normalizes caption timing to the real audio duration (halfway through a long clip shows the middle sentence)', async () => {
    fakeAudio.currentTime = 0
    fakeAudio.duration = 12 // real clip is much longer than the ~3.2s char estimate
    renderCaptions({ text: 'Aaa bbb. Ccc ddd. Eee fff.' })

    expect(screen.getByText('Aaa bbb.')).toBeInTheDocument()

    // Halfway through the real 12s audio -> halfway through the estimated
    // timeline -> a middle sentence, NOT the last one (old code showed the
    // last sentence here because 6s > the whole 3.2s estimate).
    fakeAudio.currentTime = 6
    await waitFor(() =>
      expect(screen.getByText('Ccc ddd.')).toBeInTheDocument(),
    )
    expect(screen.queryByText('Eee fff.')).not.toBeInTheDocument()

    // Near the end of the real clip -> last sentence.
    fakeAudio.currentTime = 11.5
    await waitFor(() =>
      expect(screen.getByText('Eee fff.')).toBeInTheDocument(),
    )
    fakeAudio.currentTime = 0
    fakeAudio.duration = Number.NaN
  })

  it('falls back to the raw estimate when audio duration is not finite', async () => {
    fakeAudio.currentTime = 0
    fakeAudio.duration = Number.NaN
    renderCaptions({ text: 'First sentence here. Second sentence here.' })

    fakeAudio.currentTime = 3.5 // raw estimate path (no scaling)
    await waitFor(() =>
      expect(screen.getByText('Second sentence here.')).toBeInTheDocument(),
    )
    fakeAudio.currentTime = 0
  })

  it('keeps a single sentence visible for the whole clip', async () => {
    fakeAudio.currentTime = 0
    fakeAudio.duration = 10
    renderCaptions({ text: 'Only one sentence here.' })

    fakeAudio.currentTime = 9
    await waitFor(() =>
      expect(screen.getByText('Only one sentence here.')).toBeInTheDocument(),
    )
    fakeAudio.currentTime = 0
    fakeAudio.duration = Number.NaN
  })
})
