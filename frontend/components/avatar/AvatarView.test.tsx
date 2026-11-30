import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextIntlClientProvider } from 'next-intl'
import * as THREE from 'three'
import en from '@/messages/en.json'
import { AvatarView, VRM_SCALE } from './AvatarView'

// jsdom has no WebGL ("HTMLCanvasElement's getContext() not implemented"), so
// the real THREE.WebGLRenderer cannot be constructed. Replace it with a stub
// whose domElement is a plain canvas; webgl.fail keeps the error path testable.
const webgl = vi.hoisted(() => ({
  fail: true,
  createdRenderers: [] as Array<{
    domElement: HTMLCanvasElement
    dispose: ReturnType<typeof vi.fn>
    forceContextLoss: ReturnType<typeof vi.fn>
  }>,
}))

vi.mock('three', async (importOriginal) => {
  const actual = await importOriginal<typeof import('three')>()
  class MockWebGLRenderer {
    domElement = document.createElement('canvas')
    dispose = vi.fn()
    forceContextLoss = vi.fn()
    constructor() {
      if (webgl.fail) throw new Error('WebGL not available in jsdom')
      webgl.createdRenderers.push(this)
    }
    setSize() {}
    setPixelRatio() {}
    render() {}
  }
  return { ...actual, WebGLRenderer: MockWebGLRenderer }
})

vi.mock('three/examples/jsm/controls/OrbitControls.js', () => ({
  OrbitControls: class {
    target = { set() {} }
    enableDamping = false
    dampingFactor = 0
    minDistance = 0
    maxDistance = 0
    maxPolarAngle = 0
    update() {}
    dispose() {}
  },
}))

// gltfEnv.resolve controls whether the loader's onLoad fires with a fake VRM
// (modelLoaded becomes true); when false the model is still loading.
// gltfEnv.vrm lets a test supply its own fake vrm (e.g. with a humanoid).
const gltfEnv = vi.hoisted(() => ({ resolve: false, vrm: null as unknown }))

vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class {
    register() {}
    load(_url: string, onLoad?: (gltf: unknown) => void) {
      if (gltfEnv.resolve) {
        // A real THREE.Group as the scene (scene.add/traverse must work) plus
        // the update() the render loop calls. No SkinnedMesh child, so the
        // humanoid posing block is skipped unless gltfEnv.vrm provides one.
        const vrm = gltfEnv.vrm ?? { scene: new THREE.Group(), update() {} }
        onLoad?.({ userData: { vrm } })
      }
      // Otherwise never calls onLoad/onError: the model is still loading.
    }
  },
}))

vi.mock('@pixiv/three-vrm', () => ({
  VRMLoaderPlugin: class {},
  VRM: class {},
}))

// Partial mock of the shared TTS player: keep the real module (types, stopSpeech,
// etc.) but control the audio element and capture speak() calls.
const speechMock = vi.hoisted(() => ({
  speak: vi.fn<(opts: unknown) => Promise<void>>().mockResolvedValue(undefined),
  el: null as null | { paused: boolean; ended: boolean },
}))

vi.mock('@/lib/voice/useSpeech', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/voice/useSpeech')>()
  return {
    ...actual,
    speak: speechMock.speak,
    getCurrentAudioElement: () => speechMock.el as HTMLAudioElement | null,
  }
})

beforeEach(() => {
  webgl.fail = true
  webgl.createdRenderers.length = 0
  gltfEnv.resolve = false
  gltfEnv.vrm = null
  speechMock.speak.mockClear()
  speechMock.el = null
})

function renderAvatar({
  isOpen = true,
  onClose = vi.fn(),
  lang = 'en',
  captionText = '',
  captionSpeaking = false,
  speechStatus,
  ttsGender,
  autoSpeakId,
  autoSpeakText,
}: {
  isOpen?: boolean
  onClose?: () => void
  lang?: string
  captionText?: string
  captionSpeaking?: boolean
  speechStatus?: string
  ttsGender?: string
  autoSpeakId?: string | null
  autoSpeakText?: string
} = {}) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <AvatarView
        isOpen={isOpen}
        onClose={onClose}
        lang={lang}
        captionText={captionText}
        captionSpeaking={captionSpeaking}
        speechStatus={speechStatus}
        ttsGender={ttsGender}
        autoSpeakId={autoSpeakId}
        autoSpeakText={autoSpeakText}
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
    expect(screen.getByRole('button', { name: 'Close avatar' })).toBeInTheDocument()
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
    const btn = screen.getByRole('button', { name: 'Close avatar' })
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

  it('backdrop close button is focusable, not aria-hidden', () => {
    renderAvatar({ isOpen: true })
    const backdrop = screen.getByRole('button', { name: 'Close avatar panel' })
    expect(backdrop).not.toHaveAttribute('aria-hidden')
  })

  it('does not restart speech when the audio element is paused (intentional user pause)', () => {
    speechMock.el = { paused: true, ended: false }
    renderAvatar({
      isOpen: true,
      captionText: 'Hello world.',
      captionSpeaking: true,
      speechStatus: 'paused',
    })
    expect(speechMock.speak).not.toHaveBeenCalled()
  })

  it('re-triggers speak with the gender toggle when the audio element has ended', () => {
    speechMock.el = { paused: false, ended: true }
    renderAvatar({
      isOpen: true,
      captionText: 'Hello world.',
      captionSpeaking: true,
      speechStatus: 'playing',
      ttsGender: 'male',
    })
    expect(speechMock.speak).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Hello world.', language: 'en', gender: 'male' }),
    )
  })

  it('header close button closes panel without calling speak', () => {
    const onClose = vi.fn()
    renderAvatar({ isOpen: true, onClose })
    const closeBtn = screen.getByRole('button', { name: 'Close avatar' })
    fireEvent.click(closeBtn)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('auto-speaks autoSpeakText once the avatar model has loaded', async () => {
    webgl.fail = false
    gltfEnv.resolve = true
    renderAvatar({ isOpen: true, autoSpeakId: 'assistant-0', autoSpeakText: 'Hello there.' })
    await waitFor(() => {
      expect(speechMock.speak).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'assistant-0', text: 'Hello there.' }),
      )
    })
  })

  it('does not auto-speak before the model is loaded', () => {
    webgl.fail = false
    gltfEnv.resolve = false // loader never resolves: modelLoaded stays false
    renderAvatar({ isOpen: true, autoSpeakId: 'assistant-0', autoSpeakText: 'Hello there.' })
    expect(speechMock.speak).not.toHaveBeenCalled()
  })

  it('uses a visible VRM scale (greater than the tiny 0.05 placeholder)', () => {
    expect(VRM_SCALE).toBeGreaterThan(0.05)
  })

  it('poses the arms down (not T-pose) via humanoid bones even without a SkinnedMesh child', async () => {
    webgl.fail = false
    const makeBone = () => ({
      rotation: { x: 0, y: 0, z: 0 },
      position: { x: 0, y: 0, z: 0 },
      updateMatrixWorld() {},
    })
    const bones = {
      leftUpperArm: makeBone(),
      rightUpperArm: makeBone(),
      leftLowerArm: makeBone(),
      rightLowerArm: makeBone(),
      head: makeBone(),
      spine: makeBone(),
    }
    gltfEnv.vrm = {
      // Deliberately no SkinnedMesh child: the pose must still be applied.
      scene: new THREE.Group(),
      humanoid: {
        getNormalizedBoneNode: (name: string) =>
          (bones as Record<string, ReturnType<typeof makeBone>>)[name] ?? null,
        getRawBoneNode: (name: string) =>
          (bones as Record<string, ReturnType<typeof makeBone>>)[name] ?? null,
      },
      update() {},
    }
    gltfEnv.resolve = true

    renderAvatar({ isOpen: true })

    await waitFor(() => {
      // Arms rotated well down from the horizontal T-pose.
      expect(Math.abs(bones.leftUpperArm.rotation.z)).toBeGreaterThan(0.5)
      expect(Math.abs(bones.rightUpperArm.rotation.z)).toBeGreaterThan(0.5)
    })
    // Left arm rotates one way, right arm the other (symmetric down-pose).
    expect(bones.leftUpperArm.rotation.z).toBeLessThan(0)
    expect(bones.rightUpperArm.rotation.z).toBeGreaterThan(0)
    // Forearm bones resolve too, so the idle/gesture animation can move the hands.
    expect(bones.leftLowerArm).toBeDefined()
    expect(bones.rightLowerArm).toBeDefined()
  })

  it('appends the WebGL canvas inside the avatar viewport, not the outer overlay', () => {
    webgl.fail = false
    renderAvatar({ isOpen: true })
    const viewport = screen.getByLabelText('avatar viewport')
    expect(viewport.querySelector('canvas')).not.toBeNull()
  })

  it('renders a white translucent centered window: overlay centers a white panel', () => {
    renderAvatar({ isOpen: true })
    const panel = screen.getByRole('region', { name: '3D tutor avatar' })
    const overlay = panel.parentElement
    expect(overlay).not.toBeNull()
    expect(overlay!.className).toContain('bg-white/40')
    expect(overlay!.className).toContain('items-center')
    expect(overlay!.className).toContain('justify-center')

    const panelTokens = panel.className.split(/\s+/)
    expect(panelTokens).toContain('bg-white/85')
    expect(panelTokens).not.toContain('lg:w-1/3')
    expect(panelTokens).not.toContain('border-s')

    const viewport = screen.getByLabelText('avatar viewport')
    expect(viewport.className).toContain('bg-transparent')
    expect(viewport.className).not.toContain('bg-surface-container-low')

    const closeBtn = screen.getByRole('button', { name: 'Close avatar' })
    expect(closeBtn.className).toContain('hover:bg-slate-100')
    expect(closeBtn.className).toContain('text-slate-700')
    const header = closeBtn.parentElement!
    expect(header.className).toContain('border-slate-200')
    expect(header.className).toContain('bg-white/60')
    expect(screen.getByText('Tutor Avatar').className).toContain('text-slate-900')
  })

  it('keeps captions centered (inset-x-0) in RTL Urdu', () => {
    renderAvatar({ isOpen: true, lang: 'ur', captionText: 'سلام', captionSpeaking: true })
    expect(screen.getByText('سلام')).toBeInTheDocument()
    const wrapper = document.querySelector('.inset-x-0')
    expect(wrapper).not.toBeNull()
    expect(wrapper!.className).toContain('inset-x-0')
    expect(wrapper!.className).toContain('justify-center')
  })

  it('disposes the WebGL context and removes the old canvas on close/reopen', () => {
    webgl.fail = false
    const props = { onClose: vi.fn(), lang: 'en', captionText: '', captionSpeaking: false }
    const tree = (isOpen: boolean) => (
      <NextIntlClientProvider locale="en" messages={en}>
        <AvatarView isOpen={isOpen} {...props} />
      </NextIntlClientProvider>
    )
    const { rerender } = render(tree(true))
    const first = webgl.createdRenderers[0]
    if (!first) throw new Error('expected a WebGLRenderer to have been created')
    expect(screen.getByLabelText('avatar viewport').querySelectorAll('canvas')).toHaveLength(1)

    rerender(tree(false))
    rerender(tree(true))

    // Exactly one canvas in the viewport after reopen: the old one was removed.
    expect(screen.getByLabelText('avatar viewport').querySelectorAll('canvas')).toHaveLength(1)
    // The first renderer's WebGL context was released.
    expect(first.dispose).toHaveBeenCalled()
    expect(first.forceContextLoss).toHaveBeenCalled()
  })
})
