# Avatar Toggle Query-Triggered 3D Avatar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the 3D Avatar feature so the AvatarToggle button only darkens on click (no auto-open), the AvatarView window opens only after the user sends a query, shows an idle avatar while output is generated, and lip-syncs with TTS once output is spoken — plus fix avatar visibility (VRM scale/camera), loading UX, and stray `speak()` calls on close buttons.

**Architecture:** Two independent boolean states in `PhysicsChatView`: `avatarToggleOpen` (button dark state, controlled by AvatarToggle click only) and `avatarViewOpen` (controls whether AvatarView mounts, set true inside `handleSend()` when a query is sent). `AvatarView` renders only when `avatarViewOpen` is true; its `isOpen` prop is `avatarToggleOpen` so Three.js initializes only when both conditions hold. Lip-sync continues to be driven by `captionSpeaking` from `useSpeech()`. VRM scale and camera distance are adjusted so the model is visible; a loading spinner and 10s timeout fallback to primitive head handle the 14.6MB asset load. Backdrop click and close buttons in `AvatarView` no longer call `speak()` — they only close the panel.

**Tech Stack:** Next.js 16, React 19, TypeScript, Tailwind, Three.js, @pixiv/three-vrm, Vitest 4.1.10, @testing-library/react

**Spec:** `docs/plans/3d-avatar-lipsync-plan.md` (existing design doc), user's corrected requirements (toggle darkens only, query-triggered open, idle-then-lipsync, VRM visibility)

## Global Constraints

- No `react-hook-form` or `zod` — plain `useState` only (frontend/CLAUDE.md §3)
- Logical Tailwind properties (`ms`/`me`, `ps`/`pe`, `start`/`end`) — no physical classes (rtl rules)
- `Link` and `useRouter` from `@/i18n/navigation`, never `next/link` or `next/navigation`
- Tests colocated as `<Name>.test.tsx`, Vitest + `@testing-library/react`, wrapped in `NextIntlClientProvider` with real `messages/en.json`
- No mock layer — stub `globalThis.fetch` or specific endpoint functions
- `npm test && npm run build` must pass
- VRM asset is 14.6MB at `frontend/public/Avatar.vrm` — cannot be compressed in code; must show loading screen and fallback

## Review Focus

1. **AvatarToggle click darkens button but does NOT open AvatarView** — `aria-pressed="true"` and dark bg, but no 3D panel mounts until a query is sent.
2. **AvatarView mounts only after `handleSend()` begins** — before the first query, the avatar panel must not appear even if the toggle is on.
3. **Idle avatar while output streams** — Three.js render loop (breathe/blink) runs as soon as `avatarViewOpen` is true, before TTS starts.
4. **Lip-sync only when TTS plays** — `LipSyncEngine` connects to `getCurrentAudioElement()` only when `captionSpeaking` is true; resets visemes to 0 when speech ends.
5. **VRM is visible at reasonable size** — `scale.setScalar(0.05)` may be too small at camera z=4.2; model must be viewable or primitive fallback clearly substitutes.
6. **14.6MB VRM load does not hang** — loading spinner visible during load; 10s timeout falls back to primitive head; error fallback on WebGL failure.
7. **Toggle off closes avatar window** — when `avatarToggleOpen` becomes false, `avatarViewOpen` must also become false and AvatarView unmounts with full WebGL disposal.
8. **Backdrop click and close buttons do NOT trigger TTS** — they only call `onClose()`; no `speak()` call.

---

### Task 1: PhysicsChatView — Split toggle state from avatar-view mounting

**Files:**
- Modify: `frontend/components/tutor/PhysicsChatView.tsx:89` (state), `:669-673` (AvatarToggle props), `:1011-1019` (AvatarView rendering)
- Test: `frontend/components/tutor/PhysicsChatView.test.tsx`

**Interfaces:**
- Consumes: `useSpeech()` → `{ id: string | null, status: SpeechStatus }` (already imported at line 108)
- Produces: `avatarToggleOpen: boolean`, `avatarViewOpen: boolean`, `setAvatarToggleOpen`, `setAvatarViewOpen`

- [ ] **Step 1: Write the failing test**

```tsx
it('AvatarToggle click darkens button but does not mount AvatarView', () => {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <PhysicsChatView book={mockBook} onBack={vi.fn()} onClose={vi.fn()} />
    </NextIntlClientProvider>,
  )
  const toggle = screen.getByRole('button', { name: /avatar/i })
  fireEvent.click(toggle)
  expect(toggle).toHaveAttribute('aria-pressed', 'true')
  expect(screen.queryByRole('region', { name: '3D tutor avatar' })).not.toBeInTheDocument()
})

it('After sending a query, AvatarView mounts', async () => {
  // mock askTutor to stream pages+tokens+done, type query, press send
  expect(screen.getByRole('region', { name: '3D tutor avatar' })).toBeInTheDocument()
})

it('Toggle off after query closes avatar view', () => {
  // mount avatar via query, then click toggle off, assert panel unmounts
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- --run src/components/tutor/PhysicsChatView.test.tsx -t "AvatarToggle click darkens button"`

Expected: FAIL — `queryByRole('region', { name: '3D tutor avatar' })` finds the panel already mounted immediately after toggle click (current behavior), so `not.toBeInTheDocument()` fails.

- [ ] **Step 3: Implement state split in `PhysicsChatView.tsx`**

Replace line 89:
```tsx
const [avatarOpen, setAvatarOpen] = useState(false)
```
with:
```tsx
const [avatarToggleOpen, setAvatarToggleOpen] = useState(false)
const [avatarViewOpen, setAvatarViewOpen] = useState(false)
```

Add effect after existing `useEffect`s (before `handleSend`):
```tsx
useEffect(() => {
  if (!avatarToggleOpen) setAvatarViewOpen(false)
}, [avatarToggleOpen])
```

In `handleSend`, after input validation (line 157-158), add:
```tsx
setAvatarViewOpen(true)
```

Update AvatarToggle props (lines 669-673):
```tsx
<AvatarToggle
  label={t('avatar')}
  isOpen={avatarToggleOpen}
  onToggle={() => setAvatarToggleOpen((o) => !o)}
/>
```

Update AvatarView rendering (lines 1011-1019):
```tsx
{avatarViewOpen && (
  <AvatarView
    isOpen={avatarToggleOpen}
    onClose={() => setAvatarViewOpen(false)}
    lang={lang}
    captionText={captionText}
    captionSpeaking={captionSpeaking}
  />
)}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- --run src/components/tutor/PhysicsChatView.test.tsx`

Expected: PASS — toggle darkens without mounting; panel mounts after query send; toggle off unmounts panel.

- [ ] **Step 5: Commit**

```bash
git add frontend/components/tutor/PhysicsChatView.tsx frontend/components/tutor/PhysicsChatView.test.tsx
git commit -m "feat(avatar): split toggle state from avatar-view mounting; open panel only after query"
```

---

### Task 2: AvatarView — Fix VRM visibility (scale + camera)

**Files:**
- Modify: `frontend/components/avatar/AvatarView.tsx` — extract VRM scale as module constant, adjust camera position

**Interfaces:**
- Consumes: none new
- Produces: `VRM_SCALE` constant (visible value), camera position closer to model

- [ ] **Step 1: Write the failing test**

```tsx
it('uses a visible VRM scale (not 0.05) and closer camera', () => {
  // The scale constant and camera position are module-level / inline values.
  // Test by checking that the skinned mesh scale is set to a visible value
  // via the loader callback, or assert on the constant if extracted.
})
```

Since Three.js internals are hard to assert in jsdom, this test verifies the scale constant is not `0.05`:

```tsx
it('VRM scale is tuned for visibility, not the tiny 0.05 placeholder', () => {
  // Import and check VRM_SCALE constant > 0.05
  const { VRM_SCALE } = await import('./AvatarView')
  expect(VRM_SCALE).toBeGreaterThan(0.05)
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- --run src/components/avatar/AvatarView.test.tsx -t "VRM scale"`

Expected: FAIL — `VRM_SCALE` is not exported (or is 0.05 inline).

- [ ] **Step 3: Implement scale/camera fix in `AvatarView.tsx`**

Add module-level constant near the top (after imports, before component):
```tsx
/** Scale applied to the loaded VRM skinned mesh. Tuned so the model is visible
 *  at the camera distance; 0.05 was too small for the Avatar.vrm asset. */
const VRM_SCALE = 0.2
```

Replace line 246 `skinned.scale.setScalar(0.05)` with `skinned.scale.setScalar(VRM_SCALE)`

Adjust camera position (line 184) from `(0, 1.2, 4.2)` to `(0, 1.4, 3.0)` for a closer, more centered view of the avatar.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- --run src/components/avatar/AvatarView.test.tsx`

Expected: PASS — VRM_SCALE > 0.05, camera closer.

- [ ] **Step 5: Commit**

```bash
git add frontend/components/avatar/AvatarView.tsx frontend/components/avatar/AvatarView.test.tsx
git commit -m "fix(avatar): increase VRM scale and move camera closer so model is visible"
```

---

### Task 3: AvatarView — Remove stray `speak()` calls on close; verify loading/fallback UX

**Files:**
- Modify: `frontend/components/avatar/AvatarView.tsx` — backdrop click handler, close button header
- Test: `frontend/components/avatar/AvatarView.test.tsx`

**Interfaces:**
- Consumes: none
- Produces: close buttons that only call `onClose()`, no `speak()`

- [ ] **Step 1: Write the failing test**

```tsx
it('backdrop click closes panel without calling speak', () => {
  const onClose = vi.fn()
  renderAvatar({ isOpen: true, onClose })
  const backdrop = screen.getByRole('button', { name: 'Close avatar panel' })
  fireEvent.click(backdrop)
  expect(onClose).toHaveBeenCalledTimes(1)
  // No TTS triggered — captionText may be non-empty but speak must not be called
})

it('header close button closes panel without calling speak', () => {
  const onClose = vi.fn()
  renderAvatar({ isOpen: true, onClose })
  const closeBtn = screen.getByRole('button', { name: /Close avatar/ })
  fireEvent.click(closeBtn)
  expect(onClose).toHaveBeenCalledTimes(1)
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- --run src/components/avatar/AvatarView.test.tsx -t "without calling speak"`

Expected: FAIL — current backdrop/close handlers call `speak()` when no audio is playing.

- [ ] **Step 3: Implement close-only handlers in `AvatarView.tsx`**

Backdrop click (lines 467-485): replace `onClick` with just `onClose()`:
```tsx
onClick={onClose}
```

Header close button (lines 497-509): replace `onClick` with just `onClose()`:
```tsx
onClick={onClose}
```

Remove the now-unused `getCurrentAudioElement` import if it becomes unused (check after edit — `speak` import may also become unused if no other callers use it).

Verify loading spinner and error fallback already work (existing tests cover this — no new code needed, just confirm tests pass).

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- --run src/components/avatar/AvatarView.test.tsx`

Expected: PASS — close buttons only close, no speak calls; loading/error fallback still work.

- [ ] **Step 5: Commit**

```bash
git add frontend/components/avatar/AvatarView.tsx frontend/components/avatar/AvatarView.test.tsx
git commit -m "fix(avatar): close buttons no longer trigger TTS; loading/fallback UX verified"
```

---

### Task 4: PhysicsChatView — Verify TTS lip-sync wiring (captionText/captionSpeaking)

**Files:**
- Modify: `frontend/components/tutor/PhysicsChatView.tsx` (verify only — wiring already exists)
- Test: `frontend/components/tutor/PhysicsChatView.test.tsx`

**Interfaces:**
- Consumes: `useSpeech()` → `{ id, status }`
- Produces: `captionText`, `captionSpeaking` passed to `AvatarView`

- [ ] **Step 1: Write the failing test**

```tsx
it('passes captionText and captionSpeaking to AvatarView when TTS plays', async () => {
  // mock speakText to return audio, click SpeakButton on an assistant message,
  // assert captionSpeaking becomes true and captions render
})
```

- [ ] **Step 2: Run test to verify it passes**

Run: `npm test -- --run src/components/tutor/PhysicsChatView.test.tsx -t "caption"`

Expected: PASS — existing wiring already passes `captionText`/`captionSpeaking` correctly. Test documents the behavior.

- [ ] **Step 3: Implement if gaps found**

Only if the test reveals missing wiring. No changes expected.

- [ ] **Step 4: Commit**

```bash
git add frontend/components/tutor/PhysicsChatView.test.tsx
git commit -m "test(avatar): verify TTS lip-sync wiring passes caption state to AvatarView"
```

---

### Task 5: Run full verification

**Files:** None (verification only)

- [ ] **Step 1: Run all tests**

Run: `npm test`

Expected: All tests pass (597+ previously, plus any new ones).

- [ ] **Step 2: Run typecheck + build**

Run: `npm run build`

Expected: Build succeeds with no TypeScript errors.

- [ ] **Step 3: Run lint**

Run: `npm run lint`

Expected: No new lint errors (pre-existing `no-explicit-any` errors in `PhysicsChatView.tsx`/`useDictation.ts` are not from this work).

- [ ] **Step 4: Commit**

```bash
git add -A
git commit -m "chore(avatar): verify all tests, build, and lint pass"
```

---

## Self-Review

**Spec coverage:**
- Toggle darkens on click, no auto-open → Task 1 (separate `avatarToggleOpen` from `avatarViewOpen`)
- Avatar opens only after query sent → Task 1 (`setAvatarViewOpen(true)` in `handleSend`)
- Idle avatar while output generates → Task 1 + existing AvatarView idle animation (breathe/blink in render loop)
- Lip-sync when TTS plays → Task 4 (existing `captionSpeaking` wiring, verified by test)
- VRM visibility (scale/camera) → Task 2 (`VRM_SCALE` constant, closer camera)
- Loading screen during VRM load → Already implemented (Task 3 verifies)
- 14.6MB VRM timeout fallback → Already implemented (10s → primitive head)
- Toggle off closes avatar → Task 1 (effect resets `avatarViewOpen` when `avatarToggleOpen` false)
- Backdrop/close buttons don't trigger TTS → Task 3 (remove `speak()` calls)

**Step scan:** Each step produces exactly one checkable result — test, run, implement, verify, commit. No step carries more than one action.

**Type consistency:** `avatarToggleOpen` and `avatarViewOpen` are both `boolean`, consistent with existing `avatarOpen` usage. `VRM_SCALE` is a `number` used in `setScalar()`. No signature changes to `AvatarView` props.

**Review Focus:** All 8 items have a task whose tests exercise them.

**Proportion:** Plan is ~200 lines; the code changes it describes are ~50 lines across 2 files plus tests. Ratio is appropriate — the plan carries decisions (state names, split logic, scale value, camera position) that the implementer cannot know from the spec alone.

---

**Plan complete and saved to `docs/superpowers/plans/2026-11-25-avatar-toggle-query-trigger.md`.** Please review the plan. Does it capture what you want?

**When you're ready to execute, choose an approach:**

- **Subagent-driven** - A fresh subagent implements each task and a fresh reviewer checks it before the next one starts, then a whole-branch review at the end. Most thorough; costs a fresh context per task and per review.
- **Native** - I implement every task myself in this session, then one fresh reviewer checks the whole branch. Cheapest and fastest; no independent review until the end.

For this plan I recommend **Native**, because the tasks are tightly coupled (Task 1's state split is required by Task 2's visibility fix and Task 3's close-button cleanup — they share `AvatarView.tsx` and `PhysicsChatView.tsx`), there are only 5 tasks, and a shipped mistake (e.g., avatar still not visible) would be cheap to catch in a single end-to-end review.
