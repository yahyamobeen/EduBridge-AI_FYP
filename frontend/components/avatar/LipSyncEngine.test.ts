import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import * as THREE from 'three'
import type { VRM as ImportedVRM } from '@pixiv/three-vrm'
import { LipSyncEngine } from './LipSyncEngine'

// Mock Web Audio API for jsdom.
const mockConnect = vi.fn()
const mockDisconnect = vi.fn()
const mockResume = vi.fn().mockResolvedValue(undefined)
const mockClose = vi.fn().mockResolvedValue(undefined)

class MockAnalyserNode {
  fftSize = 256
  frequencyBinCount = 128
  connect = mockConnect
  disconnect = mockDisconnect
  getFloatTimeDomainData = vi.fn((data: Float32Array) => {
    for (let i = 0; i < data.length; i++) data[i] = 0.5
  })
}

class MockAudioContext {
  state = 'running'
  sampleRate = 44100
  createAnalyser = vi.fn(() => new MockAnalyserNode())
  createMediaElementSource = vi.fn(() => ({
    connect: mockConnect,
    disconnect: mockDisconnect,
  }))
  resume = mockResume
  close = mockClose
}

let rafId = 0
const mockRAF = vi.fn(() => {
  rafId += 1
  return rafId
})
const mockCancelRAF = vi.fn()

beforeEach(() => {
  vi.stubGlobal('AudioContext', MockAudioContext as unknown as typeof AudioContext)
  vi.stubGlobal('webkitAudioContext', undefined)
  vi.stubGlobal('requestAnimationFrame', mockRAF as unknown as FrameRequestCallback)
  vi.stubGlobal('cancelAnimationFrame', mockCancelRAF as unknown as (id: number) => void)
  vi.clearAllMocks()
  rafId = 0
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function makeAudioElement(): HTMLAudioElement {
  return new Audio() as HTMLAudioElement
}

/** Flush pending microtasks (e.g. an awaited resume()) plus one macrotask. */
async function flush(): Promise<void> {
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * Builds a Web Audio mock with distinct source/analyser node mocks and an
 * explicit destination, so tests can assert the exact connection graph:
 * source -> analyser -> audioContext.destination.
 */
function makeWebAudioMock(state: 'running' | 'suspended') {
  const source = { connect: vi.fn(), disconnect: vi.fn() }
  const analyser = {
    connect: vi.fn(),
    disconnect: vi.fn(),
    fftSize: 0,
    frequencyBinCount: 128,
    getFloatTimeDomainData: vi.fn(),
  }
  const destination = {}
  const resume = vi.fn().mockResolvedValue(undefined)
  class Ctx {
    state = state
    destination = destination
    createMediaElementSource = vi.fn(() => source)
    createAnalyser = vi.fn(() => analyser)
    resume = resume
    close = vi.fn().mockResolvedValue(undefined)
  }
  return { Ctx: Ctx as unknown as typeof AudioContext, source, analyser, destination, resume }
}

describe('LipSyncEngine', () => {
  it('starts and stops the RAF loop', async () => {
    const el = makeAudioElement()
    const engine = new LipSyncEngine({ audioElement: el })
    engine.start()
    await flush()
    expect(engine.isActive()).toBe(true)
    expect(mockRAF).toHaveBeenCalled()
    engine.stop()
    expect(engine.isActive()).toBe(false)
    expect(mockCancelRAF).toHaveBeenCalled()
  })

  it('routes audio source -> analyser -> destination and resumes the context', async () => {
    const mock = makeWebAudioMock('running')
    vi.stubGlobal('AudioContext', mock.Ctx)
    const el = makeAudioElement()
    const engine = new LipSyncEngine({ audioElement: el })
    engine.start()
    await flush()
    // Without the analyser -> destination leg, a MediaElementSource plays silently.
    expect(mock.source.connect).toHaveBeenCalledWith(mock.analyser)
    expect(mock.analyser.connect).toHaveBeenCalledWith(mock.destination)
    expect(mock.resume).toHaveBeenCalled()
    expect(engine.isActive()).toBe(true)
    engine.dispose()
  })

  it('begins the tick only after resume() resolves on a suspended context', async () => {
    const mock = makeWebAudioMock('suspended')
    vi.stubGlobal('AudioContext', mock.Ctx)
    const el = makeAudioElement()
    const engine = new LipSyncEngine({ audioElement: el })
    engine.start()
    // Tick must not start while the context is still suspended.
    expect(engine.isActive()).toBe(false)
    await flush()
    expect(mock.resume).toHaveBeenCalled()
    expect(engine.isActive()).toBe(true)
    // The graph is connected to destination regardless of resume timing.
    expect(mock.source.connect).toHaveBeenCalledWith(mock.analyser)
    expect(mock.analyser.connect).toHaveBeenCalledWith(mock.destination)
    engine.dispose()
  })

  it('disposes and stops being active', () => {
    const el = makeAudioElement()
    const engine = new LipSyncEngine({ audioElement: el })
    engine.start()
    engine.dispose()
    expect(engine.isActive()).toBe(false)
    expect(mockClose).toHaveBeenCalled()
  })

  it('computes viseme weights from amplitude', () => {
    const el = makeAudioElement()
    const engine = new LipSyncEngine({ audioElement: el })
    const weights = (
      engine as unknown as { computeVisemeWeights: (r: number) => Record<string, number> }
    ).computeVisemeWeights(0.5)
    expect(weights).toHaveProperty('aa')
    expect(weights).toHaveProperty('ee')
    expect(weights).toHaveProperty('ih')
    expect(weights).toHaveProperty('oh')
    expect(weights).toHaveProperty('ou')
    expect(weights.aa).toBeGreaterThanOrEqual(0)
    expect(weights.aa).toBeLessThanOrEqual(1)
  })

  it('clamps viseme weights to [0, 1]', () => {
    const el = makeAudioElement()
    const engine = new LipSyncEngine({ audioElement: el })
    const weights = (
      engine as unknown as { computeVisemeWeights: (r: number) => Record<string, number> }
    ).computeVisemeWeights(10)
    expect(weights.aa).toBeLessThanOrEqual(1)
    const weights2 = (
      engine as unknown as { computeVisemeWeights: (r: number) => Record<string, number> }
    ).computeVisemeWeights(-1)
    expect(weights2.aa).toBeGreaterThanOrEqual(0)
  })

  it('drives jaw mesh scale on primitive fallback when no VRM mesh', () => {
    const el = makeAudioElement()
    const jawGeo = new THREE.BoxGeometry(0.2, 0.2, 0.2)
    const jawMat = new THREE.MeshBasicMaterial()
    const jaw = new THREE.Mesh(jawGeo, jawMat)
    jaw.scale.y = 1

    const engine = new LipSyncEngine({ audioElement: el, jawMesh: jaw })
    ;(engine as unknown as { computeVisemeWeights: (r: number) => void }).computeVisemeWeights(
      0.5,
    )
    expect(jaw.scale.y).toBeGreaterThan(1)

    engine.dispose()
  })

  it('applies viseme to VRM expressionManager when available', () => {
    const el = makeAudioElement()
    const setValue = vi.fn()
    const vrm = {
      expressionManager: { setValue },
    } as unknown as { expressionManager: { setValue: (name: string, value: number) => void } }

    const engine = new LipSyncEngine({ audioElement: el, vrm: vrm as unknown as ImportedVRM })
    ;(
      engine as unknown as { computeVisemeWeights: (r: number) => Record<string, number> }
    ).computeVisemeWeights(0.5)
    expect(setValue).toHaveBeenCalledWith('aa', expect.any(Number))

    engine.dispose()
  })

  it('does not crash when AudioContext is unavailable', () => {
    const original: typeof AudioContext | undefined = globalThis.AudioContext
    ;(globalThis as unknown as { AudioContext?: typeof AudioContext }).AudioContext = undefined
    const el = makeAudioElement()
    const engine = new LipSyncEngine({ audioElement: el })
    expect(() => engine.start()).not.toThrow()
    expect(engine.isActive()).toBe(false)
    ;(globalThis as unknown as { AudioContext?: typeof AudioContext }).AudioContext = original
  })
})
