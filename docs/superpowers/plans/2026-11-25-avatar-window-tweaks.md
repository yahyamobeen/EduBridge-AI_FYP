# Avatar Window Tweaks — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Five UX tweaks to the 3D avatar tutor window: (1) a per-answer "open avatar" button next to the TTS SpeakButton that opens the avatar window and starts reading once the avatar is loaded; (2) white translucent window centered on screen instead of docked left; (3) chest-up framing with zoom; (4) idle expressions/body language instead of a static avatar; (5) fix the T-pose arms.

**Architecture:** All changes in `frontend/components/tutor/PhysicsChatView.tsx` (new button + auto-speak wiring) and `frontend/components/avatar/AvatarView.tsx` (panel styling, camera framing, pose, idle animation). Pure helpers (framing math, idle pose) go in a new `frontend/components/avatar/avatarMotion.ts` so they are unit-testable in jsdom — jsdom has no WebGL, so anything visual (tasks 2, 3, 5) is verified by unit tests on the helpers plus a manual dev-server check.

**Tech Stack:** Next.js 16 + React 19 + TypeScript + Tailwind + three ^0.187.0 + @pixiv/three-vrm ^3.6.0 + Vitest/jsdom. Same as the fix round.

**Spec:** `docs/superpowers/plans/2026-11-25-avatar-visibility-tts-captions-fix.md` (the fix round this builds on). Current anchors: `AvatarView.tsx` panel at :489-507, viewport :535-539, camera/controls :202-215, VRM arm pose :268-287, render loop ~:400-450; `PhysicsChatView.tsx` SpeakButton per message :866, AvatarView render :1080, avatar state :91-92.

## Global Constraints

- Plain `useState`; no react-hook-form/zod. Logical Tailwind properties only (i18n-rules test fails the build on physical classes).
- Any new message key must be added to all three locale files (`en`, `ur`, `ur-Latn`) keeping key parity; tests use real `messages/en.json` and query by role/label.
- Verify: `cd frontend && npm test && npm run build`. Report real output.
- Update mandate: touch `frontend/Architecture/architecture.md` + append `Claude/HISTORY.md` in the same change. No commits by the agent — owner commits.

## Review Focus

1. Clicking the per-message avatar button while another message is already being read — must switch speech to the clicked message (one-audio rule), not queue a second clip. → Task 1 test.
2. Avatar button clicked before the VRM finishes loading — speech must start exactly once the model is loaded, not twice (StrictMode double effects). → Task 1 test.
3. Primitive fallback (VRM fails/times out) — framing and idle animation must still work on the primitive head, not crash on missing humanoid bones. → Tasks 3/4 tests.
4. Panel centered on mobile (narrow width) — must not overflow or become unreachable; backdrop click still closes. → Task 2 test.
5. RTL locales — captions and header must not shift when the panel is centered. → Task 2 test with lang="ur".

---

## Tasks

### Task 1: per-answer avatar button next to SpeakButton
**Files:** Modify `frontend/components/tutor/PhysicsChatView.tsx` (:860-880 render area, :1080 AvatarView render, state :91-92); Modify `frontend/components/avatar/AvatarView.tsx` (Props + one effect); Test `frontend/components/tutor/PhysicsChatView.test.tsx`, `frontend/components/avatar/AvatarView.test.tsx`; locales `frontend/messages/{en,ur,ur-Latn}.json` if a new key is needed (reuse existing `tutor.chat.avatar` if sufficient).

- [ ] Failing test (PhysicsChatView.test.tsx): render chat, stream one answer, await the assistant bubble; assert a button with accessible name matching the avatar label exists adjacent to the SpeakButton (`assistant-0` region); click it → assert `speak` called with `{ id: 'assistant-0', text: <answer> }` and the avatar region appears.
- [ ] Run → FAIL (no such button today).
- [ ] Implement: render a small icon button (reuse `AvatarIcon` from `components/ui/Icon`) next to `<SpeakButton>` at :866 with `aria-label={t('avatar')}`, onClick: `setAvatarToggleOpen(true); setAvatarViewOpen(true); setAvatarAutoSpeak({ id: `assistant-${index}`, text: msg.content })`. Pass `autoSpeakId`/`autoSpeakText` + existing props to `<AvatarView>`. In AvatarView, add an effect on `[modelLoaded, autoSpeakId]`: when `isOpen && modelLoaded && autoSpeakId && speech.id !== autoSpeakId` → `void speak({ id: autoSpeakId, text: autoSpeakText, language: lang, gender: ttsGender })` (guard against double-fire with a ref of last spoken id; the shared player already enforces one clip). This makes reading start once the avatar is loaded, and captions/lip-sync attach automatically via the existing `captionSpeaking` wiring.
- [ ] Run both test files → PASS. `npm test` full → green.

### Task 2: white translucent, centered window
**Files:** Modify `frontend/components/avatar/AvatarView.tsx` (:489-539, scene background :199).

- [ ] Failing test (AvatarView.test.tsx): render open; assert the overlay root has `bg-white/40` (white translucent backdrop) and centers its child (assert `items-center`/`justify-center` on overlay, and panel no longer has `lg:w-1/3`/`border-s`); assert panel uses a white translucent bg (`bg-white/85`-style) with dark text tokens; with `lang="ur"` assert captions wrapper still `inset-x-0` centered (no RTL shift).
- [ ] Run → FAIL.
- [ ] Implement: `panelClass` → `fixed inset-0 z-50 flex items-center justify-center bg-white/40 backdrop-blur-sm`; panel div → `relative z-20 flex h-full w-full max-w-md lg:h-[80vh] lg:rounded-2xl bg-white/85 shadow-2xl border border-slate-200 flex-col` (drop `lg:w-1/3`, `border-s`, dark surface tokens; header text `text-slate-900`, borders `border-slate-200`, close button `hover:bg-slate-100`). Viewport `bg-transparent`; `scene.background = null` (renderer already `alpha: true`) so the white panel shows through. Keep role/aria-label structure identical so existing tests keep passing.
- [ ] Run → PASS; full `npm test` green.

### Task 3: chest-up framing with zoom
**Files:** Create `frontend/components/avatar/avatarMotion.ts` (pure helpers); Modify `AvatarView.tsx` (apply after VRM load + for primitive); Test `frontend/components/avatar/avatarMotion.test.ts`.

- [ ] Failing test: `computeChestUpFraming(boxMin, boxMax, fovDeg)` with a known box (e.g. min(0,0,0) max(0.4,1.6,0.3), fov 45) → returns target near head/chest (target.y within upper 40% of height) and camera distance that frames ~55% of model height; monotonic: taller box → larger distance.
- [ ] Run → FAIL (file doesn't exist).
- [ ] Implement helper; in the VRM onLoad, after adding `vrm.scene`: `const box = new THREE.Box3().setFromObject(vrm.scene); const f = computeChestUpFraming(box.min, box.max, camera.fov); controls.target.copy(f.target); camera.position.copy(f.cameraPosition); camera.lookAt(f.target); controls.minDistance = 0.6; controls.maxDistance = 3; controls.update()`. For the primitive fallback set target (0, 0.15, 0), camera (0, 0.9, 1.8).
- [ ] Run unit tests → PASS; `npm test` green. Manual check in `npm run dev` (jsdom can't render WebGL).

### Task 4: idle expressions and body language
**Files:** `frontend/components/avatar/avatarMotion.ts` (add `applyIdlePose(now, bones)`), Modify `AvatarView.tsx` render loop (~:400-450) to call it; Test `avatarMotion.test.ts`.

- [ ] Failing test: `applyIdlePose(now, { head, spine, leftArm, rightArm })` with mock Object3D-like objects — at now=0 vs now=3000 the head rotation.y differs (sway), spine position.y differs (breathing), arm rotation differs slightly from base pose; all bones optional (null-safe).
- [ ] Run → FAIL.
- [ ] Implement: head sway `rotation.y = sin(t*0.6)*0.08`, slight `rotation.z = sin(t*0.23)*0.03`; keep spine breathing; arms: base ±1.1 plus `sin(t*0.8+phase)*0.04`; while speaking (`captionSpeaking`), add a gentle nod `head.rotation.x = 0.06 + sin(t*2)*0.02`. Store base arm rotations in refs when posing (Task 5). Keep blink logic as-is.
- [ ] Run → PASS; full suite green.

### Task 5: fix T-pose arms
**Files:** Modify `AvatarView.tsx` VRM onLoad (:259-288); Test `AvatarView.test.tsx`.

- [ ] Failing test: with the mocked GLTFLoader calling onLoad with a fake vrm whose `humanoid.getNormalizedBoneNode('leftUpperArm'|'rightUpperArm'|'head'|'spine')` returns mock bones — assert the arm bones receive a down-pose rotation (not the current raw-only ±1.1 on possibly-null nodes) and refs are set.
- [ ] Run → FAIL.
- [ ] Implement: check `vrm.humanoid` exists and which API (`getNormalizedBoneNode` for three-vrm 3.x); set arms to a natural down/A-pose via normalized bones (small outward angle, e.g. rotation.z ≈ ∓0.15 in normalized space, tuned visually — verify in dev since the current raw-bone ±1.1 evidently leaves a T-pose, likely because the skinned mesh was found but `humanoid.getRawBoneNode` returned null or the axis is wrong for this model's bind pose). Fall back to raw bones + axis x if z has no visible effect. Store the applied base rotations for Task 4. Also scale `vrm.scene` (not just the SkinnedMesh) if the model renders too small after chest-up framing.
- [ ] Run → PASS. Manual visual verification in dev required (T-pose is not observable in jsdom).

### Task 6: verify + docs
- [ ] `cd frontend && npm test` → report real counts; `npm run build` → succeeded.
- [ ] Manual smoke in `npm run dev`: per-answer avatar button opens centered white window, reads after load; chest-up framing; idle sway; arms down.
- [ ] Update `frontend/Architecture/architecture.md` (AVATAR section) + append `Claude/HISTORY.md`; locale parity if a new key was added. No commit — owner commits.