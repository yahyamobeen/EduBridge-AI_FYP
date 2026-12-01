'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { VRMLoaderPlugin, VRM } from '@pixiv/three-vrm'
import { LipSyncEngine } from './LipSyncEngine'
import { ClosedCaptions } from './ClosedCaptions'
import { AvatarErrorFallback } from './AvatarErrorFallback'
import { applyIdlePose, applySpeakingGesture, computeChestUpFraming } from './avatarMotion'
import { getCurrentAudioElement, speak } from '@/lib/voice/useSpeech'

/** Scale applied to the loaded VRM skinned mesh. Tuned so the model is visible
 *  at the camera distance; 0.05 was too small for the Avatar.vrm asset. */
export const VRM_SCALE = 0.2

type Props = {
  /** Whether the avatar panel is currently open. */
  isOpen: boolean
  /** Callback to close the avatar panel. */
  onClose: () => void
  /** Current TTS language ('en' | 'ur' | 'ur-Latn') for caption direction. */
  lang: string
  /** Full text of the message currently being spoken (for captions). */
  captionText: string
  /** Whether TTS is currently playing/paused. */
  captionSpeaking: boolean
  /** Shared TTS player status ('idle' | 'loading' | 'playing' | 'paused' | 'blocked'). */
  speechStatus?: string
  /** TTS voice gender, forwarded to speak() so re-triggered clips match the toggle. */
  ttsGender?: string
  /** Message id the avatar should read aloud once the model is loaded (per-answer button). */
  autoSpeakId?: string | null
  /** Text of the message `autoSpeakId` refers to. */
  autoSpeakText?: string
}

/**
 * 3D Avatar container. Renders a collapsible panel (desktop side panel /
 * mobile top-pinned drawer) containing a Three.js canvas with either the
 * Avatar.vrm model or a stylized primitive head/face fallback.
 *
 * Lip-sync is driven by the TTS audio element via Web Audio AnalyserNode.
 * Closed captions render at the bottom-center of the viewport in sync with
 * speech.
 *
 * Full WebGL disposal on unmount / close. Graceful error fallback if WebGL
 * or the model fails to load — TTS audio continues uninterrupted.
 */
export function AvatarView({
  isOpen,
  onClose,
  lang,
  captionText,
  captionSpeaking,
  speechStatus,
  ttsGender,
  autoSpeakId,
  autoSpeakText,
}: Props) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null)
  const sceneRef = useRef<THREE.Scene | null>(null)
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null)
  const controlsRef = useRef<OrbitControls | null>(null)
  const vrmRef = useRef<VRM | null>(null)
  const vrmMeshRef = useRef<THREE.SkinnedMesh | null>(null)
  const jawMeshRef = useRef<THREE.Mesh | null>(null)
  const leftUpperArmRef = useRef<THREE.Object3D | null>(null)
  const rightUpperArmRef = useRef<THREE.Object3D | null>(null)
  const leftForearmRef = useRef<THREE.Object3D | null>(null)
  const rightForearmRef = useRef<THREE.Object3D | null>(null)
  const headRef = useRef<THREE.Object3D | null>(null)
  const spineRef = useRef<THREE.Object3D | null>(null)
  // Resting arm rotations applied in the VRM onLoad (Task 5 down-pose); the
  // idle animation drifts around these bases instead of resetting them.
  const baseArmZRef = useRef<{ left: number; right: number }>({ left: -1.1, right: 1.1 })
  const lipSyncRef = useRef<LipSyncEngine | null>(null)
  const rafRef = useRef<number | null>(null)
  const blinkTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [modelLoaded, setModelLoaded] = useState(false)
  const [hasVrm, setHasVrm] = useState(false)
  const [isInitializing, setIsInitializing] = useState(false)
  const primitiveHeadRef = useRef<THREE.Group | null>(null)
  const audioElementRef = useRef<HTMLAudioElement | null>(null)
  const vrmLoadTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Last message id the auto-speak path has read, so StrictMode's double effect
  // (or a re-render while loading) cannot fire the same clip twice.
  const lastAutoSpokeRef = useRef<string | null>(null)

  const stopLipSync = useCallback(() => {
    lipSyncRef.current?.dispose()
    lipSyncRef.current = null
  }, [])

  const resetVrmExpressions = useCallback(() => {
    const vrm = vrmRef.current
    if (!vrm?.expressionManager) return
    for (const name of ['aa', 'ee', 'ih', 'oh', 'ou']) {
      try {
        vrm.expressionManager.setValue(name, 0)
      } catch {
        // ignore unknown expression names
      }
    }
  }, [])

  // Build a stylized primitive head/face fallback when no .vrm is available.
  const buildPrimitiveHead = useCallback((): { head: THREE.Group; jaw: THREE.Mesh } => {
    const group = new THREE.Group()

    const headGeo = new THREE.SphereGeometry(1, 32, 32)
    const headMat = new THREE.MeshStandardMaterial({ color: 0xe0ac69, roughness: 0.8 })
    const head = new THREE.Mesh(headGeo, headMat)
    group.add(head)

    const jawGeo = new THREE.SphereGeometry(0.7, 24, 24, 0, Math.PI * 2, 0, Math.PI / 2)
    const jawMat = new THREE.MeshStandardMaterial({ color: 0xe0ac69, roughness: 0.8 })
    const jaw = new THREE.Mesh(jawGeo, jawMat)
    jaw.position.set(0, -0.35, 0.3)
    jaw.rotation.x = -Math.PI / 2
    group.add(jaw)

    const eyeGeo = new THREE.SphereGeometry(0.15, 16, 16)
    const eyeMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1a })
    const lEye = new THREE.Mesh(eyeGeo, eyeMat)
    lEye.position.set(-0.35, 0.15, 0.7)
    const rEye = new THREE.Mesh(eyeGeo, eyeMat)
    rEye.position.set(0.35, 0.15, 0.7)
    group.add(lEye, rEye)

    const mouthGeo = new THREE.TorusGeometry(0.18, 0.02, 8, 32, Math.PI)
    const mouthMat = new THREE.MeshStandardMaterial({ color: 0x4a1a1a })
    const mouth = new THREE.Mesh(mouthGeo, mouthMat)
    mouth.position.set(0, -0.25, 0.72)
    mouth.rotation.x = Math.PI / 2
    group.add(mouth)

    return { head: group as THREE.Group, jaw }
  }, [])

  const dispose = useCallback(() => {
    stopLipSync()
    if (blinkTimeoutRef.current !== null) {
      clearTimeout(blinkTimeoutRef.current)
      blinkTimeoutRef.current = null
    }
    if (vrmLoadTimeoutRef.current !== null) {
      clearTimeout(vrmLoadTimeoutRef.current)
      vrmLoadTimeoutRef.current = null
    }
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    if (controlsRef.current) {
      controlsRef.current.dispose()
      controlsRef.current = null
    }
    vrmRef.current = null
    vrmMeshRef.current = null
    leftUpperArmRef.current = null
    rightUpperArmRef.current = null
    leftForearmRef.current = null
    rightForearmRef.current = null
    headRef.current = null
    spineRef.current = null
    baseArmZRef.current = { left: -1.1, right: 1.1 }
    jawMeshRef.current = null
    primitiveHeadRef.current = null

    const renderer = rendererRef.current
    if (renderer) {
      const scene = sceneRef.current
      if (scene) {
        scene.traverse((obj: THREE.Object3D) => {
          if (obj instanceof THREE.Mesh) {
            obj.geometry.dispose()
            if (Array.isArray(obj.material)) {
              obj.material.forEach((m) => m.dispose())
            } else if (obj.material) {
              obj.material.dispose()
            }
          }
        })
      }
      // Release the WebGL context and detach the canvas: without this, every
      // close/reopen leaks a context (browsers cap ~16) and stacks canvases.
      renderer.dispose()
      renderer.forceContextLoss()
      if (renderer.domElement.parentNode) {
        renderer.domElement.remove()
      }
      rendererRef.current = null
    }
    sceneRef.current = null
    cameraRef.current = null
    setModelLoaded(false)
    setHasVrm(false)
    setIsInitializing(false)
    primitiveHeadRef.current = null
  }, [stopLipSync])

  const initThree = useCallback(
    () => {
      const viewport = viewportRef.current
      if (!viewport || !isOpen) return

      let active = true

      try {
        setIsInitializing(true)
        setError(null)

        // Guard against zero-size viewport (not laid out yet) so the canvas is never 0x0.
        const width = viewport.clientWidth || 400
        const height = viewport.clientHeight || 300

        const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
        renderer.setSize(width, height)
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
        viewport.appendChild(renderer.domElement)
        rendererRef.current = renderer

        const scene = new THREE.Scene()
        // Transparent canvas: the white translucent panel shows through (renderer alpha: true).
        scene.background = null
        sceneRef.current = scene

        const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 100)
        camera.position.set(0, 0.9, 1.8)
        camera.lookAt(0, 0.15, 0)
        cameraRef.current = camera

        const controls = new OrbitControls(camera, renderer.domElement)
        controls.target.set(0, 0.15, 0)
        controls.enableDamping = true
        controls.dampingFactor = 0.05
        controls.minDistance = 2.5
        controls.maxDistance = 8
        controls.maxPolarAngle = Math.PI / 2 - 0.1 // prevent flipping over
        controls.update()
        controlsRef.current = controls

        const ambient = new THREE.AmbientLight(0xffffff, 0.5)
        scene.add(ambient)
        const key = new THREE.DirectionalLight(0xffffff, 1)
        key.position.set(2, 3, 2)
        scene.add(key)
        const fill = new THREE.DirectionalLight(0x7788ff, 0.4)
        fill.position.set(-2, 1, 1)
        scene.add(fill)

        // Fallback primitive head (renders while VRM loads, or if VRM fails).
        const fallback = buildPrimitiveHead()
        scene.add(fallback.head)
        jawMeshRef.current = fallback.jaw
        primitiveHeadRef.current = fallback.head

        // Try loading Avatar.vrm via VRMLoaderPlugin.
        const loader = new GLTFLoader()
        loader.register((parser) => new VRMLoaderPlugin(parser))

        // Timeout: if VRM doesn't load within 10s, keep primitive fallback.
        const VRM_LOAD_TIMEOUT_MS = 10_000
        vrmLoadTimeoutRef.current = setTimeout(() => {
          if (!active || hasVrm || modelLoaded) return
          setModelLoaded(true)
          setError(null)
          setIsInitializing(false)
        }, VRM_LOAD_TIMEOUT_MS)

        loader.load(
          '/Avatar.vrm',
          (gltf) => {
            if (!active) return
            if (vrmLoadTimeoutRef.current) {
              clearTimeout(vrmLoadTimeoutRef.current)
              vrmLoadTimeoutRef.current = null
            }
            try {
              const vrm = gltf.userData.vrm as VRM | undefined
              if (vrm) {
                scene.add(vrm.scene)
                vrmRef.current = vrm

                const skinned = vrm.scene.children.find(
                  (c: THREE.Object3D): c is THREE.SkinnedMesh => c.type === 'SkinnedMesh',
                )
                if (skinned) {
                  vrmMeshRef.current = skinned
                  skinned.position.set(0, 0, 0)
                  skinned.scale.setScalar(VRM_SCALE)
                  skinned.updateMatrixWorld()
                } else {
                  // No SkinnedMesh child found by the heuristic: scale the whole
                  // vrm.scene so the model is still sized for the camera distance.
                  vrm.scene.scale.setScalar(VRM_SCALE)
                  vrm.scene.updateMatrixWorld()
                }

                // Resting pose: rotate the upper arms down out of the T-pose into
                // a natural slight A-pose. Runs whenever a humanoid exists — NOT
                // only inside the skinned-mesh branch (that left the model in a
                // T-pose whenever the heuristic missed the mesh). Prefer the
                // normalized bones of three-vrm 3.x; fall back to raw bones.
                const humanoid = vrm.humanoid
                if (humanoid) {
                  const hasNormalized = typeof humanoid.getNormalizedBoneNode === 'function'
                  const bone = (
                    name:
                      | 'leftUpperArm'
                      | 'rightUpperArm'
                      | 'leftLowerArm'
                      | 'rightLowerArm'
                      | 'head'
                      | 'spine',
                  ) =>
                    (hasNormalized ? humanoid.getNormalizedBoneNode(name) : null) ??
                    humanoid.getRawBoneNode(name)
                  // Normalized space takes a large z rotation to bring the arms
                  // down (~77°); raw bones of a VRM 0.x model use ~83°.
                  const down = hasNormalized ? (Math.PI / 2) * 0.85 : 1.45
                  const leftArm = bone('leftUpperArm')
                  const rightArm = bone('rightUpperArm')
                  const head = bone('head')
                  const spine = bone('spine')
                  if (leftArm) {
                    leftUpperArmRef.current = leftArm
                    leftArm.rotation.z = -down
                    leftArm.updateMatrixWorld()
                  }
                  if (rightArm) {
                    rightUpperArmRef.current = rightArm
                    rightArm.rotation.z = down
                    rightArm.updateMatrixWorld()
                  }
                  const leftForearm = bone('leftLowerArm')
                  if (leftForearm) leftForearmRef.current = leftForearm
                  const rightForearm = bone('rightLowerArm')
                  if (rightForearm) rightForearmRef.current = rightForearm
                  if (head) {
                    headRef.current = head
                  }
                  if (spine) {
                    spineRef.current = spine
                  }
                  baseArmZRef.current = { left: -down, right: down }
                }

                // Chest-up framing: aim at head/chest and zoom so ~55% of the
                // (scaled) model height fills the view. Box is measured after the
                // VRM_SCALE was applied so the distance matches the visible size.
                const box = new THREE.Box3().setFromObject(vrm.scene)
                const framing = computeChestUpFraming(box.min, box.max, camera.fov)
                controls.target.set(framing.target.x, framing.target.y, framing.target.z)
                camera.position.set(
                  framing.cameraPosition.x,
                  framing.cameraPosition.y,
                  framing.cameraPosition.z,
                )
                camera.lookAt(controls.target)
                controls.minDistance = 0.6
                controls.maxDistance = 3.0
                controls.update()

                // Remove primitive head now that VRM is loaded.
                const primitive = primitiveHeadRef.current
                if (primitive && primitive.parent) {
                  primitive.parent.remove(primitive)
                  primitive.traverse((obj: THREE.Object3D) => {
                    if (obj instanceof THREE.Mesh) {
                      obj.geometry.dispose()
                      if (Array.isArray(obj.material)) {
                        obj.material.forEach((m) => m.dispose())
                      } else if (obj.material) {
                        obj.material.dispose()
                      }
                    }
                  })
                  primitiveHeadRef.current = null
                }

                setHasVrm(true)
                setModelLoaded(true)
                setError(null)
                setIsInitializing(false)
              } else {
                setModelLoaded(true)
                setIsInitializing(false)
              }
            } catch {
              if (!active) return
              setModelLoaded(true)
              setIsInitializing(false)
            }
          },
          undefined,
          () => {
            if (!active) return
            if (vrmLoadTimeoutRef.current) {
              clearTimeout(vrmLoadTimeoutRef.current)
              vrmLoadTimeoutRef.current = null
            }
            setModelLoaded(true)
            setIsInitializing(false)
          },
        )

        return () => {
          active = false
        }
      } catch (err) {
        if (!active) return
        setIsInitializing(false)
        setTimeout(() => {
          setError(err instanceof Error ? err.message : 'WebGL initialization failed')
        }, 0)
      }
    },
    // hasVrm/modelLoaded are deliberately excluded: including them recreates
    // initThree on every VRM load state change, causing a dispose/re-init loop
    // that makes the avatar vanish. They are read as stale values in the timeout
    // fallback, which is acceptable — the timeout is a last-resort fallback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isOpen, buildPrimitiveHead],
  )

  // Initialize Three.js when the panel opens; dispose when it closes/unmounts.
  useEffect(() => {
    if (!isOpen) return
    const cleanupInit = initThree()
    return () => {
      cleanupInit?.()
      dispose()
    }
  }, [isOpen, initThree, dispose])

  // Recreate lip-sync engine when the audio element changes (new TTS clip).
  // Reads getCurrentAudioElement() directly inside the effect so it always
  // connects to the latest Audio element created by speak().
  useEffect(() => {
    // A hidden panel must never attach a MediaElementSource to the shared
    // TTS audio element — that would route its audio into this graph only.
    if (!isOpen || !captionSpeaking) {
      stopLipSync()
      audioElementRef.current = null
      return
    }

    const el = getCurrentAudioElement()
    if (!el) return

    // Reconnect only if the audio element changed (new TTS clip started).
    if (el === audioElementRef.current && lipSyncRef.current) return

    stopLipSync()
    audioElementRef.current = el
    lipSyncRef.current = new LipSyncEngine({
      audioElement: el,
      vrm: vrmRef.current ?? null,
      jawMesh: jawMeshRef.current ?? null,
    })
    lipSyncRef.current.start()
  }, [isOpen, captionSpeaking, captionText, modelLoaded, stopLipSync])

  // When the panel opens with caption text, trigger TTS playback (unlocks AudioContext
  // on first user gesture so browsers don't silently block audio).
  useEffect(() => {
    if (!isOpen || !captionText.trim() || !captionSpeaking) return
    // A paused element is an intentional user pause — never restart under a
    // different id, which would break the assistant-N caption mapping.
    if (speechStatus === 'paused') return
    const el = getCurrentAudioElement()
    if (!el || el.ended) {
      void speak({
        id: 'avatar-panel',
        text: captionText,
        language: lang,
        gender: ttsGender,
      }).catch((err) => {
        console.error('Avatar TTS playback failed:', err)
      })
    }
  }, [isOpen, captionText, captionSpeaking, lang, speechStatus, ttsGender])

  // Auto-speak: when the chat asks the avatar to read a specific message (the
  // per-answer avatar button), start reading once the avatar model is loaded.
  // The ref guard makes this fire exactly once per message id; the shared
  // player's one-clip rule means a different message simply replaces the audio.
  useEffect(() => {
    if (!isOpen || !modelLoaded || !autoSpeakId || !autoSpeakText?.trim()) return
    if (lastAutoSpokeRef.current === autoSpeakId) return
    lastAutoSpokeRef.current = autoSpeakId
    void speak({
      id: autoSpeakId,
      text: autoSpeakText,
      language: lang,
      gender: ttsGender,
    }).catch((err) => {
      console.error('Avatar auto-speak failed:', err)
    })
  }, [isOpen, modelLoaded, autoSpeakId, autoSpeakText, lang, ttsGender])

  // Main render loop: Three.js render + vrm.update + idle animation.
  useEffect(() => {
    if (!isOpen || !rendererRef.current || !sceneRef.current || !cameraRef.current) return
    let lastTime = performance.now()
    let id: number | null = null

    const render = (now: number) => {
      id = requestAnimationFrame(render)
      const delta = (now - lastTime) / 1000
      lastTime = now

      const vrm = vrmRef.current
      if (vrm) {
        vrm.update(delta)

        // Periodic blinking via VRM expression manager.
        if (blinkTimeoutRef.current === null && Math.random() < 0.002) {
          try {
            vrm.expressionManager?.setValue('blink', 1)
            blinkTimeoutRef.current = setTimeout(() => {
              try {
                vrm.expressionManager?.setValue('blink', 0)
              } catch {
                // ignore
              }
              blinkTimeoutRef.current = null
            }, 150)
          } catch {
            // blink expression may not exist on this VRM
          }
        }
      }

      // Idle body language: head sway, spine breathing, arm drift around the
      // resting pose. Null-safe, so it is a no-op until the VRM bones resolve.
      applyIdlePose(
        now,
        {
          head: headRef.current,
          spine: spineRef.current,
          leftArm: leftUpperArmRef.current,
          rightArm: rightUpperArmRef.current,
          leftForearm: leftForearmRef.current,
          rightForearm: rightForearmRef.current,
        },
        baseArmZRef.current,
      )
      // Speaking gesture: alternating forearm lift while captions play.
      // Composes with the nod below — it only moves arm/forearm bones.
      if (captionSpeaking) {
        applySpeakingGesture(
          now,
          {
            leftArm: leftUpperArmRef.current,
            rightArm: rightUpperArmRef.current,
            leftForearm: leftForearmRef.current,
            rightForearm: rightForearmRef.current,
          },
          baseArmZRef.current,
        )
      }
      const head = headRef.current
      if (head) head.updateMatrixWorld()
      const spine = spineRef.current
      if (spine) spine.updateMatrixWorld()

      // While captions are being spoken, add a gentle nod on top of the idle
      // sway (rotation.x is untouched by applyIdlePose, so they compose).
      if (captionSpeaking && head) {
        head.rotation.x = 0.06 + Math.sin(now * 0.002) * 0.02
      }

      // Primitive fallback (no VRM): a slight bob keeps it from being static.
      const primitive = primitiveHeadRef.current
      if (primitive) {
        primitive.position.y = Math.sin(now * 0.002) * 0.02
      }

      const controls = controlsRef.current
      if (controls) controls.update()

      rendererRef.current!.render(sceneRef.current!, cameraRef.current!)
    }

    id = requestAnimationFrame(render)
    return () => {
      if (id !== null) cancelAnimationFrame(id)
    }
  }, [isOpen, captionSpeaking])

  // Handle window resize.
  useEffect(() => {
    if (!isOpen) return
    const onResize = () => {
      const viewport = viewportRef.current
      const camera = cameraRef.current
      const renderer = rendererRef.current
      const controls = controlsRef.current
      if (!viewport || !camera || !renderer) return
      camera.aspect = viewport.clientWidth / viewport.clientHeight
      camera.updateProjectionMatrix()
      renderer.setSize(viewport.clientWidth, viewport.clientHeight)
      controls?.update()
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [isOpen])

  // Stop lip-sync and reset VRM expressions when speech ends.
  useEffect(() => {
    if (!captionSpeaking) {
      stopLipSync()
      resetVrmExpressions()
    }
  }, [captionSpeaking, stopLipSync, resetVrmExpressions])

  const panelClass = `
    fixed inset-0 z-50 flex items-center justify-center bg-white/40 backdrop-blur-sm
  `

  return (
    <div className={panelClass} style={{ display: isOpen ? 'flex' : 'none' }}>
      {/* Backdrop click to close — closes the panel only, no TTS triggered */}
      <button
        type="button"
        onClick={onClose}
        className="absolute inset-0 z-10"
        aria-label="Close avatar panel"
      />

      <div
        className="relative z-20 flex h-full w-full max-w-md flex-col border border-slate-200 bg-white/85 shadow-2xl lg:h-[80vh] lg:rounded-2xl"
        role="region"
        aria-label="3D tutor avatar"
        aria-busy={isInitializing}
      >
        <div className="flex items-center justify-between border-b border-slate-200 bg-white/60 px-3 py-2">
          <span className="text-body-sm font-semibold text-slate-900">Tutor Avatar</span>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-full text-slate-700 hover:bg-slate-100"
            aria-label="Close avatar"
          >
            <svg
              viewBox="0 0 20 20"
              className="h-4 w-4"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
              aria-hidden="true"
            >
              <path d="m5 5 10 10M15 5 5 15" />
            </svg>
          </button>
        </div>

        <div
          ref={viewportRef}
          className="relative flex flex-1 items-center justify-center overflow-hidden bg-transparent"
          aria-label="avatar viewport"
        >
          {error ? (
            <AvatarErrorFallback message={error} />
          ) : (
            <>
              {isInitializing && (
                <div className="absolute inset-0 flex items-center justify-center text-on-surface-variant/40">
                  <div className="flex flex-col items-center gap-2">
                    <div className="h-8 w-8 animate-spin rounded-full border-4 border-current border-t-transparent" />
                    <span className="text-xs">Loading avatar…</span>
                  </div>
                </div>
              )}
              {!isInitializing && !hasVrm && modelLoaded && (
                <div className="absolute inset-0 flex items-center justify-center text-on-surface-variant/40">
                  <span className="text-xs">Avatar ready (primitive)</span>
                </div>
              )}
            </>
          )}
        </div>

        {/* YouTube-style captions at bottom-center */}
        {captionSpeaking ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-24 z-30 flex justify-center">
            <ClosedCaptions text={captionText} lang={lang} speaking={captionSpeaking} />
          </div>
        ) : null}
      </div>
    </div>
  )
}
