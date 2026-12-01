export type Vec3Like = { x: number; y: number; z: number }

export type ChestUpFraming = {
  target: Vec3Like
  cameraPosition: Vec3Like
}

/**
 * Chest-up camera framing for a loaded avatar: frame from the chest up to the
 * top of the bounding box PLUS headroom (6% of height), so the hair is never
 * cropped by the vertical FOV. The frame covers 75% of the model height.
 * Pure so it is unit-testable in jsdom (no WebGL there).
 */
export function computeChestUpFraming(
  boxMin: Vec3Like,
  boxMax: Vec3Like,
  fovDeg: number,
): ChestUpFraming {
  const height = boxMax.y - boxMin.y
  if (!Number.isFinite(height) || height <= 0) {
    return {
      target: { x: 0, y: 1.2, z: 0 },
      cameraPosition: { x: 0, y: 1.2, z: 1.5 },
    }
  }

  const tx = (boxMin.x + boxMax.x) / 2
  const tz = (boxMin.z + boxMax.z) / 2

  const frameH = 0.75 * height
  const frameTop = boxMax.y + 0.06 * height
  const ty = frameTop - frameH / 2

  const fovRad = (fovDeg * Math.PI) / 180
  const distance = frameH / 2 / Math.tan(fovRad / 2)

  return {
    target: { x: tx, y: ty, z: tz },
    cameraPosition: { x: tx, y: ty + 0.05 * height, z: tz + distance },
  }
}

export type IdleBone =
  | {
      rotation: { x: number; y: number; z: number }
      position: { x: number; y: number; z: number }
    }
  | null
  | undefined

export type IdleBones = {
  head?: IdleBone
  spine?: IdleBone
  leftArm?: IdleBone
  rightArm?: IdleBone
  leftForearm?: IdleBone
  rightForearm?: IdleBone
}

export type BaseArmZ = { left: number; right: number }

/**
 * Idle body language, applied every animation frame so the avatar is never
 * static: a slow head sway, spine breathing and a slight arm drift around the
 * resting arm pose. Pure (writes into the passed bone objects) so it is
 * unit-testable in jsdom; every bone is optional and skipped when missing.
 */
export function applyIdlePose(nowMs: number, bones: IdleBones, baseArmZ?: BaseArmZ): void {
  const t = nowMs

  const head = bones.head
  if (head) {
    head.rotation.y = Math.sin(t * 0.0006) * 0.08
    head.rotation.z = Math.sin(t * 0.00023) * 0.03
    head.rotation.x = Math.sin(t * 0.0004) * 0.04
  }

  const spine = bones.spine
  if (spine) {
    spine.position.y = Math.sin(t * 0.002) * 0.015
  }

  const baseLeft = baseArmZ?.left ?? 0
  const baseRight = baseArmZ?.right ?? 0
  const leftArm = bones.leftArm
  if (leftArm) {
    leftArm.rotation.z = baseLeft + Math.sin(t * 0.0008) * 0.04
  }
  const rightArm = bones.rightArm
  if (rightArm) {
    rightArm.rotation.z = baseRight + Math.sin(t * 0.0008 + Math.PI) * 0.04
  }

  // Forearms: a slow hand motion so the hands are never static.
  const leftForearm = bones.leftForearm
  if (leftForearm) {
    leftForearm.rotation.x = Math.sin(t * 0.0011) * 0.05
  }
  const rightForearm = bones.rightForearm
  if (rightForearm) {
    rightForearm.rotation.x = Math.sin(t * 0.0011 + Math.PI) * 0.05
  }
}

/** Gesture cycle: one forearm raised per period, alternating sides. */
const GESTURE_PERIOD_MS = 4000
const GESTURE_PULSE_MS = 1200
const GESTURE_LIFT = -0.35

/**
 * Speaking gesture: every ~4 s one forearm lifts in a smooth 0→1→0 pulse
 * (1.2 s) while the upper arms hold their resting pose. Touches only arm and
 * forearm bones — never the head, spine or any facial expression, so it
 * composes with lip-sync. Pure and null-safe like `applyIdlePose`.
 */
export function applySpeakingGesture(
  nowMs: number,
  bones: IdleBones,
  baseArmZ?: BaseArmZ,
): void {
  const baseLeft = baseArmZ?.left ?? 0
  const baseRight = baseArmZ?.right ?? 0
  const leftArm = bones.leftArm
  if (leftArm) leftArm.rotation.z = baseLeft
  const rightArm = bones.rightArm
  if (rightArm) rightArm.rotation.z = baseRight

  const phase = nowMs % GESTURE_PERIOD_MS
  const side = Math.floor(nowMs / GESTURE_PERIOD_MS) % 2 === 0 ? 'left' : 'right'
  let pulse = 0
  if (phase < GESTURE_PULSE_MS) {
    const u = phase / GESTURE_PULSE_MS
    pulse = Math.sin(u * Math.PI) // smooth 0→1→0
  }

  const leftForearm = bones.leftForearm
  if (leftForearm) {
    leftForearm.rotation.x = side === 'left' ? GESTURE_LIFT * pulse : 0
  }
  const rightForearm = bones.rightForearm
  if (rightForearm) {
    rightForearm.rotation.x = side === 'right' ? GESTURE_LIFT * pulse : 0
  }
}
