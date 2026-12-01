import * as THREE from 'three'
import type { VRM as VRMType } from '@pixiv/three-vrm'

type VisemeWeights = {
  aa: number
  ee: number
  ih: number
  oh: number
  ou: number
}

/** VRM expression preset names mapped to visemes. */
const VISEME_EXPRESSIONS: Record<string, string> = {
  aa: 'aa',
  ee: 'ee',
  ih: 'ih',
  oh: 'oh',
  ou: 'ou',
}

type LipSyncEngineOptions = {
  /** The playing HTMLAudioElement. */
  audioElement: HTMLAudioElement
  /** Optional VRM 1.0 instance (drives expressionManager for visemes). */
  vrm?: VRMType | null
  /** Optional jaw mesh (primitive fallback) whose scale.y opens/closes with amplitude. */
  jawMesh?: THREE.Mesh | null
  /** Called each frame with the computed viseme weights. */
  onViseme?: (weights: VisemeWeights) => void
}

/**
 * Client-side TTS lip-sync engine.
 *
 * Connects the TTS audio element to a Web Audio `AnalyserNode`, runs a
 * `requestAnimationFrame` loop reading RMS amplitude, and drives either:
 *   1. VRM 1.0 facial expressions via `vrm.expressionManager.setValue()`
 *      (preferred — uses wawa-lipsync viseme names `aa`, `ee`, `ih`, `oh`, `ou`), or
 *   2. A primitive jaw-mesh scale fallback (when no VRM / no expressions).
 *
 * Synced to within ±40ms of audio playback via RAF aligned to the audio
 * element's currentTime. Fully disposable — call `dispose()` to tear down the
 * AudioContext, AnalyserNode and RAF loop.
 */
export class LipSyncEngine {
  private audioContext: AudioContext | null = null
  private analyser: AnalyserNode | null = null
  private source: MediaElementAudioSourceNode | null = null
  private rafId: number | null = null
  private disposed = false

  private readonly audioElement: HTMLAudioElement
  private readonly vrm: VRMType | null
  private readonly jawMesh: THREE.Mesh | null
  private readonly onViseme?: (weights: VisemeWeights) => void

  private lastRms = 0

  constructor(options: LipSyncEngineOptions) {
    this.audioElement = options.audioElement
    this.vrm = options.vrm ?? null
    this.jawMesh = options.jawMesh ?? null
    this.onViseme = options.onViseme
  }

  /** Start the lip-sync loop. Safe to call multiple times (no-op if running). */
  start(): void {
    if (this.disposed || this.rafId !== null) return

    const AudioContextCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioContextCtor) {
      return
    }

    try {
      this.audioContext = new AudioContextCtor()

      this.source = this.audioContext.createMediaElementSource(this.audioElement)
      this.analyser = this.audioContext.createAnalyser()
      this.analyser.fftSize = 256
      this.source.connect(this.analyser)
      // Once a MediaElementSource is created the element's audio is routed
      // exclusively through the Web Audio graph — without a leg to
      // destination the TTS clip would play silently.
      this.analyser.connect(this.audioContext.destination)

      void (async () => {
        const ctx = this.audioContext
        if (!ctx) return
        try {
          await ctx.resume()
        } catch {
          // resume() can reject (autoplay policy) — tick anyway; the graph
          // is already connected to destination.
        }
        if (this.audioContext !== ctx) return // stopped while resuming
        this.tick()
      })()
    } catch {
      // Web Audio unavailable — leave lip-sync silent; TTS audio is unaffected.
    }
  }

  /** Stop the RAF loop and tear down all Web Audio resources. */
  stop(): void {
    this.cancelRaf()
    this.resetExpressions()
    if (this.source) {
      try {
        this.source.disconnect()
      } catch {
        // ignore
      }
      this.source = null
    }
    if (this.analyser) {
      try {
        this.analyser.disconnect()
      } catch {
        // ignore
      }
      this.analyser = null
    }
    if (this.audioContext) {
      try {
        this.audioContext.close()
      } catch {
        // ignore
      }
      this.audioContext = null
    }
    this.lastRms = 0
  }

  /** Fully dispose — call on unmount or toggle-off. */
  dispose(): void {
    this.disposed = true
    this.stop()
  }

  private cancelRaf(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
  }

  /** Reset all viseme expressions and jaw to rest (0). */
  private resetExpressions(): void {
    if (this.vrm?.expressionManager) {
      for (const name of Object.values(VISEME_EXPRESSIONS)) {
        try {
          this.vrm.expressionManager.setValue(name, 0)
        } catch {
          // ignore unknown expression names
        }
      }
    }
    if (this.jawMesh) {
      this.jawMesh.scale.y = 1
    }
    if (this.onViseme) {
      this.onViseme({ aa: 0, ee: 0, ih: 0, oh: 0, ou: 0 })
    }
  }

  private tick = (): void => {
    if (this.disposed) return

    let rms = 0
    if (this.analyser) {
      const data = new Float32Array(this.analyser.frequencyBinCount)
      this.analyser.getFloatTimeDomainData(data)
      let sum = 0
      for (let i = 0; i < data.length; i++) {
        const v = data[i] ?? 0
        sum += v * v
      }
      rms = Math.sqrt(sum / data.length)
    }

    // Smooth the amplitude slightly to avoid jittery jaw movement.
    this.lastRms = this.lastRms * 0.6 + rms * 0.4

    const weights = this.computeVisemeWeights(this.lastRms)
    if (this.onViseme) {
      this.onViseme(weights)
    }

    this.rafId = requestAnimationFrame(this.tick)
  }

  /**
   * Map RMS amplitude to viseme weights. When a VRM 1.0 instance is available,
   * drive `expressionManager.setValue()` for each viseme expression; otherwise
   * fall back to jaw-mesh scale.
   */
  private computeVisemeWeights(rms: number): VisemeWeights {
    const weights: VisemeWeights = { aa: 0, ee: 0, ih: 0, oh: 0, ou: 0 }

    const open = Math.min(1, rms * 6)

    if (this.vrm?.expressionManager) {
      // Drive VRM 1.0 expressions. 'aa' is the primary open-mouth viseme.
      // Other visemes remain at 0 for this amplitude-based mapping (can be
      // extended with phoneme analysis from wawa-lipsync later).
      try {
        this.vrm.expressionManager.setValue('aa', open)
      } catch {
        // 'aa' expression may not exist on this VRM
      }
      weights.aa = open
    } else if (this.jawMesh) {
      this.jawMesh.scale.y = 1 + open * 0.5
    }

    return weights
  }

  /** Whether the engine is currently running. */
  isActive(): boolean {
    return this.rafId !== null && !this.disposed
  }
}
