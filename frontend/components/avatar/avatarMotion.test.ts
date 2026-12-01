import { describe, expect, it } from 'vitest'
import { applyIdlePose, applySpeakingGesture, computeChestUpFraming } from './avatarMotion'

describe('computeChestUpFraming', () => {
  it('frames a known box at head/chest with a distance framing ~55% of model height', () => {
    const f = computeChestUpFraming({ x: 0, y: 0, z: 0 }, { x: 0.4, y: 1.6, z: 0.3 }, 45)
    // Target near head/chest: upper 30% down from the top of a 1.6-tall box.
    expect(f.target.y).toBeGreaterThan(0.9)
    expect(f.target.y).toBeLessThan(1.3)
    expect(f.target.x).toBeCloseTo(0.2)
    expect(f.target.z).toBeCloseTo(0.15)
    // frameH = 0.55 * 1.6 = 0.88; distance = 0.44 / tan(22.5deg) ~= 1.06
    const distance = f.cameraPosition.z - f.target.z
    expect(distance).toBeGreaterThan(0.8)
    expect(distance).toBeLessThan(3)
  })

  it('keeps the top of the bounding box (hair) inside the frame with headroom', () => {
    const boxMin = { x: 0, y: 0, z: 0 }
    const boxMax = { x: 0.4, y: 1.6, z: 0.3 }
    const fovDeg = 45
    const f = computeChestUpFraming(boxMin, boxMax, fovDeg)
    const height = boxMax.y - boxMin.y
    const distance = f.cameraPosition.z - f.target.z
    const frameTop = f.target.y + distance * Math.tan((fovDeg * Math.PI) / 180 / 2)
    const frameBottom = f.target.y - distance * Math.tan((fovDeg * Math.PI) / 180 / 2)
    // Hair (box top) plus at least 5% of height headroom must be inside the frame.
    expect(frameTop).toBeGreaterThanOrEqual(boxMax.y + 0.05 * height - 1e-9)
    // Still chest-up: the frame bottom must not reach below the waist (35% up from the feet).
    expect(frameBottom).toBeLessThanOrEqual(boxMin.y + 0.35 * height + 1e-9)
  })

  it('is monotonic: a taller box needs a larger camera distance', () => {
    const shortBox = computeChestUpFraming({ x: 0, y: 0, z: 0 }, { x: 0.4, y: 1.2, z: 0.3 }, 45)
    const tallBox = computeChestUpFraming({ x: 0, y: 0, z: 0 }, { x: 0.4, y: 2.0, z: 0.3 }, 45)
    const shortDist = shortBox.cameraPosition.z - shortBox.target.z
    const tallDist = tallBox.cameraPosition.z - tallBox.target.z
    expect(tallDist).toBeGreaterThan(shortDist)
  })

  it('returns defaults for a degenerate (zero-height) box, with no NaN', () => {
    const f = computeChestUpFraming({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 45)
    expect(f.target.y).toBe(1.2)
    expect(f.cameraPosition.z - f.target.z).toBeCloseTo(1.5)
    for (const v of [f.target, f.cameraPosition]) {
      expect(Number.isNaN(v.x)).toBe(false)
      expect(Number.isNaN(v.y)).toBe(false)
      expect(Number.isNaN(v.z)).toBe(false)
    }
  })

  it('returns defaults for an empty bounding box (infinities), with no NaN', () => {
    const f = computeChestUpFraming(
      { x: Infinity, y: Infinity, z: Infinity },
      { x: -Infinity, y: -Infinity, z: -Infinity },
      45,
    )
    expect(f.target.y).toBe(1.2)
    for (const v of [f.target, f.cameraPosition]) {
      expect(Number.isFinite(v.x)).toBe(true)
      expect(Number.isFinite(v.y)).toBe(true)
      expect(Number.isFinite(v.z)).toBe(true)
    }
  })
})

describe('applyIdlePose', () => {
  const makeBone = () => ({
    rotation: { x: 0, y: 0, z: 0 },
    position: { x: 0, y: 0, z: 0 },
  })

  it('moves head (sway), spine (breathing) and arms between two times', () => {
    const bonesA = {
      head: makeBone(),
      spine: makeBone(),
      leftArm: makeBone(),
      rightArm: makeBone(),
    }
    const bonesB = {
      head: makeBone(),
      spine: makeBone(),
      leftArm: makeBone(),
      rightArm: makeBone(),
    }
    const base = { left: -1.1, right: 1.1 }

    applyIdlePose(0, bonesA, base)
    applyIdlePose(3000, bonesB, base)

    // Head sway on y differs between the two times.
    expect(bonesA.head!.rotation.y).not.toBeCloseTo(bonesB.head!.rotation.y, 6)
    // Spine breathing on position.y differs.
    expect(bonesA.spine!.position.y).not.toBeCloseTo(bonesB.spine!.position.y, 6)
    // Left arm rests near its base z and drifts between the two times.
    expect(bonesB.leftArm!.rotation.z).toBeGreaterThanOrEqual(-1.1 - 0.04 - 1e-9)
    expect(bonesB.leftArm!.rotation.z).toBeLessThanOrEqual(-1.1 + 0.04 + 1e-9)
    expect(bonesA.leftArm!.rotation.z).not.toBeCloseTo(bonesB.leftArm!.rotation.z, 6)
    // Right arm mirrors around its base.
    expect(bonesB.rightArm!.rotation.z).toBeGreaterThanOrEqual(1.1 - 0.04 - 1e-9)
    expect(bonesB.rightArm!.rotation.z).toBeLessThanOrEqual(1.1 + 0.04 + 1e-9)
  })

  it('is null-safe: missing bones are skipped without throwing', () => {
    expect(() => applyIdlePose(1000, {}, { left: -1.1, right: 1.1 })).not.toThrow()
    expect(() => applyIdlePose(1000, { head: null, spine: null }, undefined)).not.toThrow()
    const onlyHead = { head: makeBone() }
    applyIdlePose(1000, onlyHead, undefined)
    expect(Number.isFinite(onlyHead.head!.rotation.y)).toBe(true)
  })

  it('moves forearms (hand motion) and head pitch between two times', () => {
    const bonesA = { head: makeBone(), leftForearm: makeBone(), rightForearm: makeBone() }
    const bonesB = { head: makeBone(), leftForearm: makeBone(), rightForearm: makeBone() }

    applyIdlePose(0, bonesA)
    applyIdlePose(3000, bonesB)

    // Forearms oscillate on rotation.x (hand movement).
    expect(bonesA.leftForearm!.rotation.x).not.toBeCloseTo(bonesB.leftForearm!.rotation.x, 6)
    expect(Math.abs(bonesB.leftForearm!.rotation.x)).toBeLessThanOrEqual(0.05 + 1e-9)
    expect(bonesA.rightForearm!.rotation.x).not.toBeCloseTo(bonesB.rightForearm!.rotation.x, 6)
    // Head pitch (rotation.x) drifts in addition to the y/z sway.
    expect(bonesA.head!.rotation.x).not.toBeCloseTo(bonesB.head!.rotation.x, 6)
    expect(Math.abs(bonesB.head!.rotation.x)).toBeLessThanOrEqual(0.04 + 1e-9)
  })
})

describe('applySpeakingGesture', () => {
  const makeBone = () => ({
    rotation: { x: 0, y: 0, z: 0 },
    position: { x: 0, y: 0, z: 0 },
  })

  it('alternately raises one forearm every ~4s with a smooth pulse, touching only arm bones', () => {
    const base = { left: -1.1, right: 1.1 }
    const at = () => ({
      leftArm: makeBone(),
      rightArm: makeBone(),
      leftForearm: makeBone(),
      rightForearm: makeBone(),
      head: makeBone(),
      spine: makeBone(),
    })

    const early = at() // within first pulse (period 4000ms, pulse 1200ms)
    applySpeakingGesture(600, early, base)
    const mid = at() // between pulses
    applySpeakingGesture(2600, mid, base)
    const late = at() // second pulse, other side
    applySpeakingGesture(4600, late, base)

    // First pulse raises the left forearm; upper arms stay at their base pose.
    expect(early.leftForearm!.rotation.x).toBeLessThan(-0.2)
    expect(early.rightForearm!.rotation.x).toBeCloseTo(0, 6)
    expect(early.leftArm!.rotation.z).toBeCloseTo(-1.1, 6)
    // Between pulses both forearms are back at rest.
    expect(mid.leftForearm!.rotation.x).toBeCloseTo(0, 6)
    expect(mid.rightForearm!.rotation.x).toBeCloseTo(0, 6)
    // Second pulse raises the right forearm (alternating sides).
    expect(late.rightForearm!.rotation.x).toBeLessThan(-0.2)
    expect(late.leftForearm!.rotation.x).toBeCloseTo(0, 6)
    // Head and spine are never touched by the gesture.
    expect(late.head!.rotation.x).toBe(0)
    expect(late.head!.rotation.y).toBe(0)
    expect(late.spine!.position.y).toBe(0)
  })

  it('is null-safe: missing bones are skipped without throwing', () => {
    expect(() => applySpeakingGesture(600, {}, { left: -1.1, right: 1.1 })).not.toThrow()
    expect(() => applySpeakingGesture(600, { leftForearm: null }, undefined)).not.toThrow()
  })
})
