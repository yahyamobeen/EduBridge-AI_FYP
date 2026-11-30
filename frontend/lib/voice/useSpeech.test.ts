import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api/endpoints', () => ({
  speakText: vi.fn(),
}))

import { speakText } from '@/lib/api/endpoints'
import {
  getCurrentAudioElement,
  resumeSpeech,
  speak,
  stopSpeech,
  useSpeech,
} from './useSpeech'

const speakTextMock = vi.mocked(speakText)

class FakeAudio {
  static instances: FakeAudio[] = []
  /** When set, every instance's play() rejects with this error. */
  static playError: Error | null = null

  src: string
  crossOrigin: string | null = null
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  play: ReturnType<typeof vi.fn>
  pause = vi.fn()

  constructor(src: string) {
    this.src = src
    this.play = vi.fn(() =>
      FakeAudio.playError ? Promise.reject(FakeAudio.playError) : Promise.resolve(),
    )
    FakeAudio.instances.push(this)
  }
}

const originalCreateObjectURL = URL.createObjectURL
const originalRevokeObjectURL = URL.revokeObjectURL

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  stopSpeech()
  FakeAudio.instances = []
  FakeAudio.playError = null
  speakTextMock.mockReset()
  speakTextMock.mockResolvedValue(new Blob(['audio']))
  vi.stubGlobal('Audio', FakeAudio)
  URL.createObjectURL = vi.fn(() => 'blob:mock-url')
  URL.revokeObjectURL = vi.fn()
})

afterEach(() => {
  stopSpeech()
  vi.unstubAllGlobals()
  URL.createObjectURL = originalCreateObjectURL
  URL.revokeObjectURL = originalRevokeObjectURL
})

describe('speak() text length', () => {
  it('sends text under 1500 chars unchanged', async () => {
    await speak({ id: 'x', text: 'short answer' })
    expect(speakTextMock).toHaveBeenCalledOnce()
    expect(speakTextMock.mock.calls[0]?.[0]).toBe('short answer')
  })

  it('hard-cuts text beyond 1500 chars when there is no sentence boundary', async () => {
    await speak({ id: 'x', text: 'a'.repeat(2000) })
    expect(speakTextMock).toHaveBeenCalledOnce()
    const sent = speakTextMock.mock.calls[0]?.[0]
    expect(sent?.length).toBeLessThanOrEqual(1500)
    expect(sent).toBe('a'.repeat(1500))
  })

  it('cuts at the last sentence boundary within the first 1500 chars', async () => {
    const text = `First sentence. Second sentence! ${'b'.repeat(2000)}`
    await speak({ id: 'x', text })
    const sent = speakTextMock.mock.calls[0]?.[0]
    expect(sent).toBe('First sentence. Second sentence!')
    expect(sent?.length).toBeLessThanOrEqual(1500)
  })

  it('recognises Urdu and Devanagari sentence endings', async () => {
    const text = `، سوال ختم۔ ${'c'.repeat(2000)}`
    await speak({ id: 'x', text })
    const sent = speakTextMock.mock.calls[0]?.[0]
    expect(sent).toBe('، سوال ختم۔')
  })
})

describe('play() rejection (NotAllowedError)', () => {
  it('sets status blocked and keeps the audio element instead of stopping', async () => {
    FakeAudio.playError = Object.assign(new Error('play() failed'), {
      name: 'NotAllowedError',
    })
    const { result } = renderHook(() => useSpeech())
    await act(async () => {
      await speak({ id: 'msg-1', text: 'hello' })
    })
    expect(result.current.status).toBe('blocked')
    expect(result.current.id).toBe('msg-1')
    expect(getCurrentAudioElement()).not.toBeNull()
  })

  it('resumeSpeech() recovers from blocked when play() resolves', async () => {
    FakeAudio.playError = Object.assign(new Error('play() failed'), {
      name: 'NotAllowedError',
    })
    const { result } = renderHook(() => useSpeech())
    await act(async () => {
      await speak({ id: 'msg-1', text: 'hello' })
    })
    expect(result.current.status).toBe('blocked')

    FakeAudio.playError = null
    await act(async () => {
      resumeSpeech()
      await flush()
    })
    expect(result.current.status).toBe('playing')
    expect(result.current.id).toBe('msg-1')
  })

  it('resumeSpeech() stays blocked when play() rejects again', async () => {
    FakeAudio.playError = Object.assign(new Error('play() failed'), {
      name: 'NotAllowedError',
    })
    const { result } = renderHook(() => useSpeech())
    await act(async () => {
      await speak({ id: 'msg-1', text: 'hello' })
    })
    expect(result.current.status).toBe('blocked')

    await act(async () => {
      resumeSpeech()
      await flush()
    })
    expect(result.current.status).toBe('blocked')
    expect(result.current.id).toBe('msg-1')
    expect(getCurrentAudioElement()).not.toBeNull()
  })
})

describe('other failures', () => {
  it('still stops (idle) when the synthesis request itself fails', async () => {
    speakTextMock.mockRejectedValue(new Error('network down'))
    const { result } = renderHook(() => useSpeech())
    await act(async () => {
      await speak({ id: 'msg-1', text: 'hello' })
    })
    expect(result.current.status).toBe('idle')
    expect(result.current.id).toBeNull()
    expect(getCurrentAudioElement()).toBeNull()
  })
})
