# Avatar Body Language + Hair Visibility Fix — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** (1) Richer body language — hand/forearm movements, stronger head movement, and a speaking gesture; (2) fix the hair being cropped at the top of the avatar viewport after the chest-up framing change.

**Architecture:** Both changes live in the pure, jsdom-testable helper module `frontend/components/avatar/avatarMotion.ts`, wired into the existing render loop in `AvatarView.tsx`. Task 2 changes `computeChestUpFraming` so the framed region always includes the top of the bounding box (hair) with headroom; Task 1 extends `applyIdlePose` with forearm/hand bones and adds a speaking-gesture function.

**Tech Stack:** three ^0.187.0, @pixiv/three-vrm ^3.6.0, Vitest/jsdom. Same as prior rounds.

**Spec:** `docs/superpowers/plans/2026-11-25-avatar-window-tweaks.md` (Tasks 3–4 introduced these helpers). Current anchors: `avatarMotion.ts:14` `computeChestUpFraming`, `avatarMotion.ts:57` `applyIdlePose`, `AvatarView.tsx:330` framing applied, `AvatarView.tsx:511-528` idle pose + nod in the render loop, refs `headRef`/`baseArmZRef`/`leftUpperArmRef`/`rightUpperArmRef`/`spineRef` (~:55-66).

## Global Constraints

- Helpers stay pure and unit-testable (jsdom has no WebGL); no new dependencies; plain TS, no React changes.
- Verify: `cd frontend && npm test && npm run build`. Report real output.
- Update mandate: `frontend/Architecture/architecture.md` (AVATAR-001) + `Claude/HISTORY.md` in the same change. No commits by the agent — owner commits.

## Review Focus

1. **Hair still cropped when the model leans/animates** — bounding box is static; add margin so head sway doesn't push hair out of frame. → Task 2 test asserts margin ≥ 5% of height above `boxMax.y`.
2. **Missing forearm/hand bones on some VRMs** — every new bone must be optional and skipped when absent (primitive fallback has none). → Task 1 null-safety test.
3. **Gesture must not fight lip-sync** — speaking gesture only moves arms/hands, never the jaw/expressionManager. → Task 1 test asserts only arm bones touched when `speaking=true`.
4. **Degenerate/tiny bounding boxes** — framing must not produce NaN or a camera inside the model. → Task 2 degenerate-case test (already exists; extend).
5. **RTL/locale** — no UI text changes; nothing to test beyond the existing suite staying green.

---

## Tasks

### Task 1: richer body language (hands, head, speaking gesture)
**Files:**
- Modify: `frontend/components/avatar/avatarMotion.ts` (extend `IdleBones`, `applyIdlePose`, add `applySpeakingGesture`)
- Modify: `frontend/components/avatar/AvatarView.tsx` (grab forearm refs in VRM onLoad ~:300-325; call gesture in render loop ~:511-528)
- Test: `frontend/components/avatar/avatarMotion.test.ts`, `frontend/components/avatar/AvatarView.test.tsx`

**Interfaces:**
- `IdleBones` gains optional `leftForearm?`, `rightForearm?` (`IdleBone`).
- New: `export function applySpeakingGesture(nowMs: number, bones: IdleBones, baseArmZ?: BaseArmZ): void` — every ~4 s, alternately raise one forearm slightly (`forearm.rotation.x = -0.35 * pulse` where pulse = smooth 0→1→0 over ~1.2 s) while keeping upper-arm base pose; touches only arm/forearm bones.
- Produces: render loop calls both each frame.

- [ ] **Step 1: Failing test** in `avatarMotion.test.ts`: `applyIdlePose` with forearm bones — at two times, `leftForearm.rotation.x` differs (small oscillation ±0.05); head gets a slow `rotation.x` drift too (±0.04) in addition to existing y/z sway. `applySpeakingGesture(0, bones)` vs `applySpeakingGesture(5000, bones)` → exactly one forearm raised at each, alternating sides across a 8 s span; with `{}` → no throw; assert jaw/expression untouched (function takes no expressionManager — assert by signature: it only receives bones).
- [ ] **Step 2: Run** `npx vitest run components/avatar/avatarMotion.test.ts` → FAIL (functions/fields don't exist).
- [ ] **Step 3: Implement** in `avatarMotion.ts`: extend `IdleBones` with `leftForearm?/rightForearm?`; in `applyIdlePose` add `forearm.rotation.x = sin(t*0.0011 + phase)*0.05` and head `rotation.x = sin(t*0.0004)*0.04`; add `applySpeakingGesture(nowMs, bones, baseArmZ)` as specified (period 4000 ms, pulse window 1200 ms, alternate left/right, restore base when not gesturing).
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Wire in `AvatarView.tsx`:** in VRM onLoad add `leftForearmRef`/`rightForearmRef` via `humanoid.getNormalizedBoneNode('leftLowerArm'/'rightLowerArm')` (raw fallback); pass into `applyIdlePose` call at :511; in the render loop, when `captionSpeaking`, also call `applySpeakingGesture(now, {...}, baseArmZRef.current)`. Reset new refs in `dispose()` (~:154-156).
- [ ] **Step 6: Run** `npx vitest run components/avatar components/tutor` → ALL PASS; add an AvatarView.test that fake-vrm onLoad sets the forearm refs (mock humanoid with lower-arm bones).

### Task 2: hair no longer cropped (framing headroom)
**Files:**
- Modify: `frontend/components/avatar/avatarMotion.ts` (`computeChestUpFraming`)
- Test: `frontend/components/avatar/avatarMotion.test.ts`

**Interfaces:** signature unchanged: `computeChestUpFraming(boxMin, boxMax, fovDeg): ChestUpFraming`.

- [ ] **Step 1: Failing test:** for box min(0,0,0) max(0.4,1.6,0.3), fov 45 — compute frameTop = target.y + (frameH/2) where frameH implied by camera distance: assert `target.y + (distance * tan(fov/2)) >= boxMax.y + 0.05 * height` (hair + 5% headroom inside frame), and frameBottom ≤ boxMin.y + 0.35*height (still chest-up, not full body). Current code fails this (frameTop = boxMax.y − 0.025h).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement:** set `frameH = 0.75 * height`, `frameTop = boxMax.y + 0.06 * height`, `ty = frameTop - frameH/2`, `distance = frameH/2 / tan(fov/2)`, camera at `(tx, ty + 0.05*height, tz + distance)` (keep). Degenerate box → same defaults as today.
- [ ] **Step 4: Run** avatarMotion.test.ts → PASS (update the two existing assertions that pinned the old target.y range to the new expected range, keeping the monotonic and degenerate tests).
- [ ] **Step 5:** Run full `npm test` + `npm run build` → green.

### Task 3: verify + docs
- [ ] `cd frontend && npm test` (report counts) and `npm run build` (✓ Compiled successfully).
- [ ] Manual `npm run dev` pass: hair fully visible with headroom while idle and speaking; hands/forearms move; gesture plays while TTS speaks.
- [ ] Update `frontend/Architecture/architecture.md` AVATAR-001 (framing headroom + gesture description) and append `Claude/HISTORY.md`. No commit — owner commits.