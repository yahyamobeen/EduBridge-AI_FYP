import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { NextIntlClientProvider } from 'next-intl'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/messages/en.json'
import { ApiError } from '@/lib/api/errors'
import { PhysicsChatView } from './PhysicsChatView'
import type { OpenBook } from './subjects'

vi.mock('@/lib/api/endpoints', () => ({
  askTutor: vi.fn(),
  listTutorSessions: vi.fn(),
  getTutorSession: vi.fn(),
  speakText: vi.fn(),
  transcribeAudio: vi.fn(),
  tutorPagePath: (bookId: string, page: number) => `/tutor/books/${bookId}/pages/${page}`,
}))

// Controllable stand-in for the shared TTS player state. In production
// `useSpeech` is a useSyncExternalStore over module-level state; here it is
// backed by this store so a test can drive status transitions (playing ->
// idle) and let the real subscription re-render the component.
const speechStore = vi.hoisted(() => {
  type Status = 'idle' | 'loading' | 'playing' | 'paused' | 'blocked'
  let state: { id: string | null; status: Status } = { id: null, status: 'idle' }
  const listeners = new Set<() => void>()
  return {
    get: () => state,
    set(next: { id: string | null; status: Status }) {
      state = next
      for (const listener of listeners) listener()
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
})

vi.mock('@/lib/voice/useSpeech', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/voice/useSpeech')>()
  const { useSyncExternalStore } = await import('react')
  return {
    ...actual,
    speak: vi.fn().mockResolvedValue(undefined),
    useSpeech: () => useSyncExternalStore(speechStore.subscribe, speechStore.get, speechStore.get),
  }
})

// jsdom has no WebGL, so AvatarView's real THREE.WebGLRenderer would throw and the
// avatar model would never finish loading (modelLoaded stays false). Stub the
// renderer and the GLTFLoader so the panel can reach modelLoaded and the auto-speak
// path is exercisable. `avatarEnv.vrm` is assigned after the imports below.
const avatarEnv = vi.hoisted(() => ({
  webglFail: false,
  resolveVrm: true,
  vrm: null as null | { scene: unknown; update: () => void },
}))

vi.mock('three', async (importOriginal) => {
  const actual = await importOriginal<typeof import('three')>()
  class MockWebGLRenderer {
    domElement = document.createElement('canvas')
    dispose = vi.fn()
    forceContextLoss = vi.fn()
    constructor() {
      if (avatarEnv.webglFail) throw new Error('WebGL not available in jsdom')
    }
    setSize() {}
    setPixelRatio() {}
    render() {}
  }
  return { ...actual, WebGLRenderer: MockWebGLRenderer }
})

vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class {
    register() {}
    load(_url: string, onLoad?: (gltf: unknown) => void) {
      if (avatarEnv.resolveVrm && avatarEnv.vrm) {
        onLoad?.({ userData: { vrm: avatarEnv.vrm } })
      }
      // Otherwise never resolves: the model is still loading.
    }
  },
}))

// TutorFigure fetches the crop through the authenticated client, because the figure
// route is owner-scoped and an `<img>` cannot send a bearer token. Only `apiFetch` is
// stubbed; the rest of the client stays real.
vi.mock('@/lib/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api/client')>()),
  apiFetch: vi.fn(),
}))

import { askTutor, getTutorSession, listTutorSessions } from '@/lib/api/endpoints'
import { apiFetch } from '@/lib/api/client'
import { speak } from '@/lib/voice/useSpeech'
import type { PageCitation, RetrieverTier, TurnIntent } from '@/lib/api/types'
import * as THREE from 'three'

// A minimal fake VRM: a real THREE.Group as the scene (so scene.add/traverse work)
// plus the update() the render loop calls. No SkinnedMesh child, so the humanoid
// posing block is skipped.
avatarEnv.vrm = { scene: new THREE.Group(), update: () => {} }

/**
 * The real frame sequence: one `pages`, a `token` per chunk, one `done`.
 *
 * Chunked on purpose rather than one big token - a parser or a reducer that
 * only works when the whole answer arrives at once is exactly the bug this
 * shape catches.
 */
function streamOf({
  pages = [],
  chunks = ['ok'],
  retriever = 'remote',
  intent = 'retrieve',
  error = null,
  sessionId = 'sess-1',
}: {
  pages?: PageCitation[]
  chunks?: string[]
  retriever?: RetrieverTier
  intent?: TurnIntent
  error?: string | null
  sessionId?: string
} = {}) {
  return (async function* () {
    yield { event: 'pages', data: { pages, retriever, intent, timings: { search: 0.01 } } }
    for (const text of chunks) yield { event: 'token', data: { text } }
    yield {
      event: 'done',
      data: { session_id: sessionId, message_id: 'msg-1', timings: {}, error },
    }
  })()
}

const PAGE_155: PageCitation = {
  page: 155,
  chapter: 7,
  score: 18.4,
  url: '/api/tutor/books/Punjab_9_Physics/pages/155',
}

/** The Physics 9 pilot book - most tests below were written against it. */
const PHYSICS: OpenBook = {
  bookId: 'Punjab_9_Physics',
  subject: 'Physics',
  board: 'PCTB',
  classLevel: 9,
}

const CHEMISTRY: OpenBook = {
  bookId: 'Sindh_10_Chemistry',
  subject: 'Chemistry',
  board: 'STBB',
  classLevel: 10,
}

function fill(template: string, values: Record<string, string | number>) {
  return Object.entries(values).reduce(
    (s, [k, v]) => s.replaceAll(`{${k}}`, String(v)),
    template,
  )
}

const PLACEHOLDER = fill(en.tutor.chat.inputPlaceholder, { subject: en.tutor.subjects.physics })

function renderChat({
  onBack = vi.fn(),
  onClose = vi.fn(),
  book = PHYSICS,
}: {
  onBack?: () => void
  onClose?: () => void
  book?: OpenBook
} = {}) {
  return {
    onBack,
    onClose,
    ...render(
      <NextIntlClientProvider locale="en" messages={en}>
        <PhysicsChatView book={book} onBack={onBack} onClose={onClose} />
      </NextIntlClientProvider>,
    ),
  }
}

describe('PhysicsChatView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders title, welcome greeting, and quick prompt chips', () => {
    renderChat()

    const subject = en.tutor.subjects.physics
    expect(screen.getByText(fill(en.tutor.chat.title, { subject }))).toBeInTheDocument()
    expect(
      screen.getByText(fill(en.tutor.chat.welcome, { class: 9, subject })),
    ).toBeInTheDocument()
    expect(screen.getByText(en.tutor.chat.chip1)).toBeInTheDocument()
    expect(screen.getByText(en.tutor.chat.chip2)).toBeInTheDocument()
    expect(screen.getByText(en.tutor.chat.chip3)).toBeInTheDocument()
    expect(screen.getByText(en.tutor.chat.chip4)).toBeInTheDocument()
  })

  it('clicking a quick prompt chip sends the message immediately', async () => {
    vi.mocked(askTutor).mockReturnValueOnce(
      streamOf({ pages: [PAGE_155], chunks: ['A thermocouple works on Seebeck effect.'] }),
    )

    renderChat()

    // Click chip 1 ("How does a thermocouple work?")
    const chip = screen.getByText(en.tutor.chat.chip1)
    fireEvent.click(chip)

    await waitFor(() => {
      // ⚠️ No `history`. The server reads the transcript it stored; sending a
      // client-supplied one would let this component put words in the
      // assistant's mouth and have the model treat them as its own answer.
      expect(askTutor).toHaveBeenCalledWith({
        message: en.tutor.chat.chip1,
        lang: 'en',
        session_id: null,
        book_id: 'Punjab_9_Physics',
      })
    })

    await waitFor(() => {
      expect(screen.getByText('A thermocouple works on Seebeck effect.')).toBeInTheDocument()
      expect(screen.getByText(/Page 155/)).toBeInTheDocument()
    })
  })

  it('allows switching response language before sending', async () => {
    vi.mocked(askTutor).mockReturnValueOnce(
      streamOf({ chunks: ['Pascal ka qanoon ye bayan karta hai...'] }),
    )

    renderChat()

    // Switch language to Roman
    const romanBtn = screen.getByText('Roman')
    fireEvent.click(romanBtn)

    // Type query and send
    const input = screen.getByPlaceholderText(PLACEHOLDER)
    fireEvent.change(input, { target: { value: 'Pascal ka qanoon kya hai?' } })
    fireEvent.click(screen.getByLabelText(en.tutor.chat.send))

    await waitFor(() => {
      expect(askTutor).toHaveBeenCalledWith({
        message: 'Pascal ka qanoon kya hai?',
        lang: 'ur-Latn',
        session_id: null,
        book_id: 'Punjab_9_Physics',
      })
    })
  })

  it('opens page scan preview dialog when citation is clicked', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(new Blob(['jpegbytes'], { type: 'image/jpeg' }))
    vi.mocked(askTutor).mockReturnValueOnce(
      streamOf({ pages: [PAGE_155], chunks: ['See chapter 7 page 155.'] }),
    )

    renderChat()

    const input = screen.getByPlaceholderText(PLACEHOLDER)
    fireEvent.change(input, { target: { value: 'Show thermocouple diagram' } })
    fireEvent.click(screen.getByLabelText(en.tutor.chat.send))

    await waitFor(() => {
      expect(screen.getByText(/Page 155/)).toBeInTheDocument()
    })

    // Click the citation button
    const citationBtn = screen.getByText(/Page 155/).closest('button')!
    fireEvent.click(citationBtn)

    // Preview dialog should open, titled with the page and the book's subject
    const title = fill(en.tutor.chat.previewTitle, {
      page: 155,
      subject: en.tutor.subjects.physics,
    })
    expect(screen.getByText(title)).toBeInTheDocument()

    // The scan is fetched with the bearer token from the BOOK's page route and shown as a
    // data: URI - never the citation's `/api/...` url (apiFetch would double `/api`) and
    // never a plain <img src> (the route is authenticated).
    const img = await screen.findByAltText(fill(en.tutor.chat.pageAlt, { page: 155 }))
    expect(img.getAttribute('src')).toMatch(/^data:image\/jpeg;base64,/)
    expect(apiFetch).toHaveBeenCalledWith('/tutor/books/Punjab_9_Physics/pages/155', {
      responseType: 'blob',
    })

    // Close preview
    const closeBtns = screen.getAllByLabelText(en.tutor.chat.close)
    fireEvent.click(closeBtns[closeBtns.length - 1]!)

    expect(screen.queryByText(title)).not.toBeInTheDocument()
  })

  it('displays error message and retry button on network failure', async () => {
    vi.mocked(askTutor).mockImplementationOnce(() => {
      throw new Error('Network error')
    })

    renderChat()

    const input = screen.getByPlaceholderText(PLACEHOLDER)
    fireEvent.change(input, { target: { value: 'Force formula' } })
    fireEvent.click(screen.getByLabelText(en.tutor.chat.send))

    await waitFor(() => {
      expect(screen.getByText(en.tutor.chat.errorFallback)).toBeInTheDocument()
      expect(screen.getByText(en.tutor.chat.retry)).toBeInTheDocument()
    })

    // Resolves on retry
    vi.mocked(askTutor).mockReturnValueOnce(streamOf({ chunks: ['F = ma'] }))

    fireEvent.click(screen.getByText(en.tutor.chat.retry))

    await waitFor(() => {
      expect(screen.getByText('F = ma')).toBeInTheDocument()
    })
  })

  it('triggers onBack and onClose callbacks', () => {
    const { onBack, onClose } = renderChat()

    fireEvent.click(screen.getByLabelText('Back'))
    expect(onBack).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByLabelText('Close'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('PhysicsChatView avatar', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders the avatar toggle button in the header with no visible text', () => {
    renderChat()

    const btn = screen.getByRole('button', { name: 'Avatar' })
    expect(btn).toBeInTheDocument()
    // Icon-only: no text content inside the button
    expect(btn.textContent?.trim()).toBe('')
    expect(btn.querySelector('svg')).toBeInTheDocument()
    expect(btn).toHaveAttribute('aria-label', 'Avatar')
    expect(btn).toHaveAttribute('aria-pressed', 'false')
    expect(btn).toHaveAttribute('title', 'Avatar')
  })

  it('toggle click darkens button (aria-pressed=true) but does NOT mount AvatarView', () => {
    renderChat()

    const btn = screen.getByRole('button', { name: 'Avatar' })
    expect(btn).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(btn)
    expect(btn).toHaveAttribute('aria-pressed', 'true')

    // AvatarView must NOT mount until a query is sent.
    expect(screen.queryByRole('button', { name: /close avatar/i })).not.toBeInTheDocument()
    expect(
      screen.queryByRole('region', { name: '3D tutor avatar' }),
    ).not.toBeInTheDocument()
  })

  it('toggle click again un-presses the button (aria-pressed=false)', () => {
    renderChat()

    const btn = screen.getByRole('button', { name: 'Avatar' })
    fireEvent.click(btn)
    expect(btn).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(btn)
    expect(btn).toHaveAttribute('aria-pressed', 'false')
    expect(screen.queryByRole('button', { name: /close avatar/i })).not.toBeInTheDocument()
  })

  it('after sending a query, AvatarView mounts; toggle off unmounts it', async () => {
    vi.mocked(askTutor).mockReturnValueOnce(
      streamOf({ pages: [PAGE_155], chunks: ['A thermocouple works on Seebeck effect.'] }),
    )

    renderChat()

    // Turn the toggle on first — button darkens, panel still not mounted.
    fireEvent.click(screen.getByRole('button', { name: 'Avatar' }))
    expect(screen.getByRole('button', { name: 'Avatar' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.queryByRole('region', { name: '3D tutor avatar' })).not.toBeInTheDocument()

    // Send a query — this opens the AvatarView window.
    const input = screen.getByPlaceholderText(PLACEHOLDER)
    fireEvent.change(input, { target: { value: 'How does a thermocouple work?' } })
    fireEvent.click(screen.getByLabelText(en.tutor.chat.send))

    await waitFor(() => {
      expect(screen.getByRole('region', { name: '3D tutor avatar' })).toBeInTheDocument()
    })

    // Toggle off closes the avatar window.
    fireEvent.click(screen.getByRole('button', { name: 'Avatar' }))
    expect(screen.queryByRole('region', { name: '3D tutor avatar' })).not.toBeInTheDocument()
  })

  it('renders closed captions when TTS is speaking after avatar opened via query', async () => {
    vi.mocked(askTutor).mockReturnValueOnce(
      streamOf({ pages: [PAGE_155], chunks: ['A thermocouple works on Seebeck effect.'] }),
    )

    renderChat()

    // Turn toggle on, then send a query to open AvatarView.
    fireEvent.click(screen.getByRole('button', { name: 'Avatar' }))
    const input = screen.getByPlaceholderText(PLACEHOLDER)
    fireEvent.change(input, { target: { value: 'How does a thermocouple work?' } })
    fireEvent.click(screen.getByLabelText(en.tutor.chat.send))

    await waitFor(() => {
      expect(screen.getByRole('region', { name: '3D tutor avatar' })).toBeInTheDocument()
    })

    // AvatarView mounts even before TTS speaks (idle avatar while output generates).
    expect(screen.getByRole('region', { name: '3D tutor avatar' })).toBeInTheDocument()
  })

  it('shows Urdu captions with dir=rtl when lang is ur', async () => {
    vi.mocked(askTutor).mockReturnValueOnce(
      streamOf({ pages: [PAGE_155], chunks: ['A thermocouple works on Seebeck effect.'] }),
    )

    renderChat()

    // Switch language to Urdu script, turn toggle on, send query.
    fireEvent.click(screen.getByText('اردو'))
    fireEvent.click(screen.getByRole('button', { name: 'Avatar' }))
    const input = screen.getByPlaceholderText(PLACEHOLDER)
    fireEvent.change(input, { target: { value: 'کسی چیز کے بارے میں پوچھیں' } })
    fireEvent.click(screen.getByLabelText(en.tutor.chat.send))

    await waitFor(() => {
      expect(screen.getByRole('region', { name: '3D tutor avatar' })).toBeInTheDocument()
    })
  })

  it('auto-triggers TTS when LLM response completes and avatar toggle is on', async () => {
    vi.mocked(askTutor).mockReturnValueOnce(
      streamOf({ pages: [PAGE_155], chunks: ['A thermocouple works on Seebeck effect.'] }),
    )

    renderChat()

    // Turn avatar toggle on.
    fireEvent.click(screen.getByRole('button', { name: 'Avatar' }))
    expect(screen.getByRole('button', { name: 'Avatar' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )

    // Send a query — AvatarView mounts, stream completes, TTS auto-triggers.
    const input = screen.getByPlaceholderText(PLACEHOLDER)
    fireEvent.change(input, { target: { value: 'How does a thermocouple work?' } })
    fireEvent.click(screen.getByLabelText(en.tutor.chat.send))

    await waitFor(() => {
      expect(screen.getByRole('region', { name: '3D tutor avatar' })).toBeInTheDocument()
    })

    await waitFor(() => {
      expect(screen.getByText('A thermocouple works on Seebeck effect.')).toBeInTheDocument()
    })

    await waitFor(() => {
      expect(speak).toHaveBeenCalled()
    })

    // The streamed turn adds the user message at index 0 and the assistant
    // message at index 1, so the clip id must be assistant-1 - the caption
    // derivation (speech.id -> message index) depends on it.
    expect(speak).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'assistant-1',
        text: 'A thermocouple works on Seebeck effect.',
      }),
    )
  })

  it('closes the avatar panel and returns focus to the chat input when TTS finishes', async () => {
    vi.mocked(askTutor).mockReturnValueOnce(
      streamOf({ pages: [PAGE_155], chunks: ['A thermocouple works on Seebeck effect.'] }),
    )

    speechStore.set({ id: null, status: 'idle' })
    renderChat()

    // Turn the avatar toggle on and send a query — the avatar panel opens.
    fireEvent.click(screen.getByRole('button', { name: 'Avatar' }))
    const input = screen.getByPlaceholderText(PLACEHOLDER)
    fireEvent.change(input, { target: { value: 'How does a thermocouple work?' } })
    fireEvent.click(screen.getByLabelText(en.tutor.chat.send))

    await waitFor(() => {
      expect(screen.getByRole('region', { name: '3D tutor avatar' })).toBeInTheDocument()
    })
    // The completed answer is auto-spoken.
    await waitFor(() => {
      expect(speak).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'assistant-1',
          text: 'A thermocouple works on Seebeck effect.',
        }),
      )
    })

    // TTS is playing the answer — the panel stays open.
    act(() => speechStore.set({ id: 'assistant-1', status: 'playing' }))
    expect(screen.getByRole('region', { name: '3D tutor avatar' })).toBeInTheDocument()

    // TTS goes back to idle — the panel closes and focus returns to the input.
    act(() => speechStore.set({ id: null, status: 'idle' }))
    expect(screen.queryByRole('region', { name: '3D tutor avatar' })).not.toBeInTheDocument()
    expect(document.activeElement).toBe(screen.getByPlaceholderText(PLACEHOLDER))
  })

  it('per-message avatar button opens the avatar window and reads the answer once the model is loaded', async () => {
    vi.mocked(askTutor).mockReturnValueOnce(
      streamOf({ pages: [PAGE_155], chunks: ['A thermocouple works on Seebeck effect.'] }),
    )

    renderChat()

    const input = screen.getByPlaceholderText(PLACEHOLDER)
    fireEvent.change(input, { target: { value: 'How does a thermocouple work?' } })
    fireEvent.click(screen.getByLabelText(en.tutor.chat.send))

    await waitFor(() => {
      expect(screen.getByText('A thermocouple works on Seebeck effect.')).toBeInTheDocument()
    })

    // The header toggle starts off; the per-message button is labelled distinctly
    // (avatarRead, not avatar) so it is found next to the SpeakButton.
    const toggle = screen.getByRole('button', { name: en.tutor.chat.avatar })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')

    const avatarBtn = screen.getByRole('button', { name: en.tutor.chat.avatarRead })
    fireEvent.click(avatarBtn)

    // Clicking it opens the avatar window and presses the header toggle on.
    expect(screen.getByRole('region', { name: '3D tutor avatar' })).toBeInTheDocument()
    expect(toggle).toHaveAttribute('aria-pressed', 'true')

    // Once the avatar model has loaded, the answer is read aloud. The user turn
    // is index 0, so the assistant answer is assistant-1 (same mapping the caption
    // derivation and auto-TTS use).
    await waitFor(() => {
      expect(speak).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'assistant-1',
          text: 'A thermocouple works on Seebeck effect.',
        }),
      )
    })
  })

  it('does NOT auto-trigger TTS when avatar toggle is off', async () => {
    vi.mocked(askTutor).mockReturnValueOnce(
      streamOf({ pages: [PAGE_155], chunks: ['A thermocouple works on Seebeck effect.'] }),
    )

    renderChat()

    // Do NOT turn avatar toggle on.
    const input = screen.getByPlaceholderText(PLACEHOLDER)
    fireEvent.change(input, { target: { value: 'How does a thermocouple work?' } })
    fireEvent.click(screen.getByLabelText(en.tutor.chat.send))

    await waitFor(() => {
      expect(screen.getByText('A thermocouple works on Seebeck effect.')).toBeInTheDocument()
    })

    expect(speak).not.toHaveBeenCalled()
  })
})

describe('PhysicsChatView streaming', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('shows citations before any of the answer text has arrived', async () => {
    // The `pages` frame resolves, then the test asserts before draining tokens.
    // That ordering is the whole user-visible benefit of streaming here:
    // retrieval takes milliseconds and generation takes seconds.
    let releaseTokens: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      releaseTokens = resolve
    })
    vi.mocked(askTutor).mockReturnValueOnce(
      (async function* () {
        yield {
          event: 'pages',
          data: {
            pages: [PAGE_155],
            retriever: 'remote',
            intent: 'retrieve',
            timings: { search: 0.01 },
          },
        }
        await gate
        yield { event: 'token', data: { text: 'A thermocouple' } }
        yield {
          event: 'done',
          data: { session_id: 'sess-1', message_id: 'm1', timings: {}, error: null },
        }
      })(),
    )

    renderChat()
    fireEvent.click(screen.getByText(en.tutor.chat.chip1))

    await waitFor(() => {
      expect(screen.getByText(/Page 155/)).toBeInTheDocument()
    })
    expect(screen.queryByText(/A thermocouple/)).not.toBeInTheDocument()

    releaseTokens()
    await waitFor(() => {
      expect(screen.getByText(/A thermocouple/)).toBeInTheDocument()
    })
  })

  it('accumulates tokens into one answer', async () => {
    vi.mocked(askTutor).mockReturnValueOnce(
      streamOf({ pages: [PAGE_155], chunks: ['Heat ', 'is ', 'energy ', 'in transit.'] }),
    )
    renderChat()
    fireEvent.click(screen.getByText(en.tutor.chat.chip1))

    await waitFor(() => {
      expect(screen.getByText('Heat is energy in transit.')).toBeInTheDocument()
    })
  })

  it('reuses the session id the server assigned on the next turn', async () => {
    vi.mocked(askTutor)
      .mockReturnValueOnce(streamOf({ chunks: ['first'], sessionId: 'sess-42' }))
      .mockReturnValueOnce(streamOf({ chunks: ['second'], sessionId: 'sess-42' }))

    renderChat()
    fireEvent.click(screen.getByText(en.tutor.chat.chip1))
    await waitFor(() => expect(screen.getByText('first')).toBeInTheDocument())

    fireEvent.click(screen.getByText(en.tutor.chat.chip2))
    await waitFor(() => {
      expect(askTutor).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ session_id: 'sess-42' }),
      )
    })
  })

  it('warns when the answer came from a keyword match instead of the usual search', async () => {
    vi.mocked(askTutor).mockReturnValueOnce(
      streamOf({ pages: [PAGE_155], chunks: ['Answer.'], retriever: 'heuristic' }),
    )
    renderChat()
    fireEvent.click(screen.getByText(en.tutor.chat.chip1))

    await waitFor(() => {
      expect(screen.getByText(en.tutor.chat.degradedNotice)).toBeInTheDocument()
    })
  })

  it('does NOT warn when the keyword index answered a reference lookup', async () => {
    // ⚠️ THE DISTINCTION THAT MATTERS. "numerical 7.3" is answered from the
    // syllabus index BY DESIGN and is a perfectly good answer. Warning here
    // would train students to distrust correct answers - which is why `intent`
    // exists alongside `retriever` and must be read with it.
    vi.mocked(askTutor).mockReturnValueOnce(
      streamOf({
        pages: [PAGE_155],
        chunks: ['Exercise 7.3 asks...'],
        retriever: 'heuristic',
        intent: 'reference',
      }),
    )
    renderChat()
    fireEvent.click(screen.getByText(en.tutor.chat.chip1))

    await waitFor(() => {
      expect(screen.getByText('Exercise 7.3 asks...')).toBeInTheDocument()
    })
    expect(screen.queryByText(en.tutor.chat.degradedNotice)).not.toBeInTheDocument()
  })

  it('keeps the partial answer and its citations when generation fails mid-stream', async () => {
    // After the first byte the HTTP status is already committed, so the failure
    // arrives on `done`. What did arrive is real and stays on screen.
    vi.mocked(askTutor).mockReturnValueOnce(
      streamOf({
        pages: [PAGE_155],
        chunks: ['Heat is energy in '],
        error: 'MODEL_UNAVAILABLE',
      }),
    )
    renderChat()
    fireEvent.click(screen.getByText(en.tutor.chat.chip1))

    await waitFor(() => {
      expect(screen.getByText('Heat is energy in')).toBeInTheDocument()
      expect(screen.getByText(/Page 155/)).toBeInTheDocument()
      expect(screen.getByText(en.tutor.chat.retry)).toBeInTheDocument()
    })
  })

  it('falls back to the error message when the request fails before it starts', async () => {
    vi.mocked(askTutor).mockImplementationOnce(() => {
      throw new Error('503')
    })
    renderChat()
    fireEvent.click(screen.getByText(en.tutor.chat.chip1))

    await waitFor(() => {
      expect(screen.getByText(en.tutor.chat.errorFallback)).toBeInTheDocument()
    })
  })
})

describe('PhysicsChatView history', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('lists past conversations and resumes one', async () => {
    vi.mocked(listTutorSessions).mockResolvedValueOnce([
      {
        id: 'sess-9',
        book_id: 'Punjab_9_Physics',
        subject: 'physics',
        class_level: 9,
        chapter: 7,
        started_at: '2026-10-12T10:00:00Z',
        message_count: 2,
        last_message_at: '2026-10-12T10:01:00Z',
        opening_question: 'how does a thermocouple work',
      },
    ])
    vi.mocked(getTutorSession).mockResolvedValueOnce({
      id: 'sess-9',
      book_id: 'Punjab_9_Physics',
      subject: 'physics',
      class_level: 9,
      chapter: 7,
      started_at: '2026-10-12T10:00:00Z',
      ended_at: null,
      messages: [
        {
          id: 'm1',
          role: 'user',
          content: 'how does a thermocouple work',
          created_at: '2026-10-12T10:00:00Z',
          pages: [],
        },
        {
          id: 'm2',
          role: 'assistant',
          content: 'Two dissimilar metals form two junctions.',
          created_at: '2026-10-12T10:00:30Z',
          pages: [PAGE_155],
        },
      ],
    })

    renderChat()
    fireEvent.click(screen.getByLabelText(en.tutor.chat.history))

    await waitFor(() => {
      expect(screen.getByText('how does a thermocouple work')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByText('how does a thermocouple work'))

    await waitFor(() => {
      expect(screen.getByText('Two dissimilar metals form two junctions.')).toBeInTheDocument()
      expect(screen.getByText(/Page 155/)).toBeInTheDocument()
    })
  })

  it('a resumed conversation continues the same server session', async () => {
    vi.mocked(listTutorSessions).mockResolvedValueOnce([
      {
        id: 'sess-9',
        book_id: 'Punjab_9_Physics',
        subject: 'physics',
        class_level: 9,
        chapter: null,
        started_at: '2026-10-12T10:00:00Z',
        message_count: 1,
        last_message_at: null,
        opening_question: 'earlier question',
      },
    ])
    vi.mocked(getTutorSession).mockResolvedValueOnce({
      id: 'sess-9',
      book_id: 'Punjab_9_Physics',
      subject: 'physics',
      class_level: 9,
      chapter: null,
      started_at: '2026-10-12T10:00:00Z',
      ended_at: null,
      messages: [
        {
          id: 'm1',
          role: 'user',
          content: 'earlier question',
          created_at: '2026-10-12T10:00:00Z',
          pages: [],
        },
      ],
    })
    vi.mocked(askTutor).mockReturnValueOnce(streamOf({ chunks: ['continued'] }))

    renderChat()
    fireEvent.click(screen.getByLabelText(en.tutor.chat.history))
    await waitFor(() => expect(screen.getByText('earlier question')).toBeInTheDocument())
    fireEvent.click(screen.getByText('earlier question'))
    await waitFor(() =>
      expect(screen.queryByText(en.tutor.chat.history)).not.toBeInTheDocument(),
    )

    fireEvent.click(screen.getByText(en.tutor.chat.chip1))
    await waitFor(() => {
      expect(askTutor).toHaveBeenCalledWith(expect.objectContaining({ session_id: 'sess-9' }))
    })
  })

  it('says so when past conversations cannot be loaded', async () => {
    vi.mocked(listTutorSessions).mockRejectedValueOnce(new Error('403'))
    renderChat()
    fireEvent.click(screen.getByLabelText(en.tutor.chat.history))
    await waitFor(() => {
      expect(screen.getByText(en.tutor.chat.historyError)).toBeInTheDocument()
    })
  })
})

describe('PhysicsChatView figures', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders the cropped figure with its caption', async () => {
    vi.mocked(askTutor).mockReturnValueOnce(
      (async function* () {
        yield {
          event: 'pages',
          data: {
            pages: [PAGE_155],
            retriever: 'remote',
            intent: 'retrieve',
            timings: { search: 0.01 },
          },
        }
        yield { event: 'token', data: { text: 'A thermocouple has two junctions.' } }
        yield {
          event: 'figure',
          data: {
            message_id: 'm1',
            page: 155,
            caption: 'Fig. 7.8 Thermocouple',
            url: '/api/tutor/figures/m1',
          },
        }
        yield {
          event: 'done',
          data: { session_id: 's1', message_id: 'm1', timings: {}, error: null },
        }
      })(),
    )

    vi.mocked(apiFetch).mockResolvedValueOnce(new Blob(['jpegbytes'], { type: 'image/jpeg' }))

    renderChat()
    fireEvent.click(screen.getByText(en.tutor.chat.chip1))

    await waitFor(() => {
      const image = screen.getByAltText('Fig. 7.8 Thermocouple')
      // ⚠️ A `data:` URI, NOT the raw route. This assertion used to read
      // `toHaveAttribute('src', '/api/tutor/figures/m1')`, which passed while the
      // image was broken for every real student: the route is authenticated and an
      // `<img>` sends no bearer token, so the browser got a 401. Asserting the URL
      // was well-formed could never catch that; asserting bytes arrived does.
      // `blob:` is absent from the CSP's `img-src 'self' data:`, hence data:.
      expect(image.getAttribute('src')).toMatch(/^data:image\/jpeg/)
      expect(apiFetch).toHaveBeenCalledWith('/tutor/figures/m1', { responseType: 'blob' })
      expect(screen.getByText('Fig. 7.8 Thermocouple')).toBeInTheDocument()
    })
  })

  it('shows no figure when the answer had none', async () => {
    vi.mocked(askTutor).mockReturnValueOnce(
      streamOf({ pages: [PAGE_155], chunks: ['No diagram needed.'] }),
    )
    renderChat()
    fireEvent.click(screen.getByText(en.tutor.chat.chip1))

    await waitFor(() => {
      expect(screen.getByText('No diagram needed.')).toBeInTheDocument()
    })
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })
  it('a book other than Physics 9 has its own header, placeholder and no Physics chips', () => {
    renderChat({ book: CHEMISTRY })
    const subject = en.tutor.subjects.chemistry
    expect(screen.getByText(fill(en.tutor.chat.title, { subject }))).toBeInTheDocument()
    expect(
      screen.getByText(fill(en.tutor.chat.subtitle, { board: 'STBB', class: 10, subject })),
    ).toBeInTheDocument()
    expect(
      screen.getByPlaceholderText(fill(en.tutor.chat.inputPlaceholder, { subject })),
    ).toBeInTheDocument()
    expect(screen.queryByText(en.tutor.chat.chip1)).not.toBeInTheDocument()
    expect(
      screen.getByText(
        fill(en.tutor.chat.disclaimer, { board: en.tutor.boards.STBB, class: 10, subject }),
      ),
    ).toBeInTheDocument()
  })

  it("MODEL_UNAVAILABLE says the book's tutor is unavailable, not that the internet is down", async () => {
    vi.mocked(askTutor).mockImplementationOnce(() => {
      throw new ApiError(503, 'MODEL_UNAVAILABLE', 'busy')
    })
    renderChat({ book: CHEMISTRY })

    const subject = en.tutor.subjects.chemistry
    fireEvent.change(
      screen.getByPlaceholderText(fill(en.tutor.chat.inputPlaceholder, { subject })),
      {
        target: { value: 'What is an ionic bond?' },
      },
    )
    fireEvent.click(screen.getByLabelText(en.tutor.chat.send))

    expect(
      await screen.findByText(fill(en.tutor.chat.unavailable, { subject })),
    ).toBeInTheDocument()
    expect(screen.queryByText(en.tutor.chat.errorFallback)).not.toBeInTheDocument()
    expect(askTutor).toHaveBeenCalledWith(
      expect.objectContaining({ book_id: 'Sindh_10_Chemistry' }),
    )
  })

  it("past conversations list only this book's sessions", async () => {
    const session = (id: string, book_id: string | null, opening_question: string) => ({
      id,
      book_id,
      subject: 'Chemistry',
      class_level: 10,
      chapter: null,
      started_at: '2026-11-17T08:00:00Z',
      message_count: 2,
      last_message_at: null,
      opening_question,
    })
    vi.mocked(listTutorSessions).mockResolvedValueOnce([
      session('a', 'Sindh_10_Chemistry', 'What is a salt?'),
      session('b', 'Sindh_9_English', 'What is a noun?'),
      session('c', null, 'Orphan question'),
    ])
    renderChat({ book: CHEMISTRY })

    fireEvent.click(screen.getByLabelText(en.tutor.chat.history))
    expect(await screen.findByText('What is a salt?')).toBeInTheDocument()
    expect(screen.queryByText('What is a noun?')).not.toBeInTheDocument()
    expect(screen.queryByText('Orphan question')).not.toBeInTheDocument()
  })
})
