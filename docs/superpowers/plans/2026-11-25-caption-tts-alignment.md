# Caption–TTS Alignment Fix — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (inline) or superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Closed captions stay aligned with the actually-spoken TTS audio for the whole clip, not just the first sentences.

**Architecture:** One client-side fix in `frontend/components/avatar/ClosedCaptions.tsx`: normalize the character-count estimate timeline by the real audio duration (`el.duration`), so caption boundaries are proportional to actual speech and the last caption ends exactly when the clip ends. No backend change — `POST /voice/speak` returns one MP3 and stays as-is. Fallback to the raw estimate when duration is unavailable (keeps today's behavior).

**Tech Stack:** React 19 + TS + Vitest/jsdom, same as prior rounds.

**Spec:** User report "captions not aligned with what the avatar is speaking"; current code `ClosedCaptions.tsx:79-118`, `CHARS_PER_SECOND = 14` at :43.

## Global Constraints

- No backend/endpoint changes; no new dependencies. Pure client fix.
- Keep the render guard, RTL handling, markdown stripping, and sentence splitting unchanged.
- Verify: `cd frontend && npm test && npm run build`. Report real output.
- Update mandate: `frontend/Architecture/architecture.md` (AVATAR-001 captions line) + `Claude/HISTORY.md` in the same change. No commits by the agent — owner commits.

## Review Focus

1. **`el.duration` is NaN/Infinity before metadata loads** — must fall back to the raw estimate, never produce NaN index. → Task 1 test.
2. **Paused playback** — currentTime freezes; captions must freeze too (they already key off currentTime; the scaled path must not use wall clock when an element exists). → Task 1 test.
3. **Urdu/Roman Urdu speech rate differs from 14 chars/s** — duration normalization must fix drift for non-English too, since it's language-agnostic. → Task 1 test with a "slow" fake duration.
4. **Single-sentence answers** — must show that sentence for the whole clip, not flash. → Task 1 test.
5. **New TTS clip replaces the old one mid-display** — `sentences`/text change resets index to 0 (existing effect); scaled path must recompute on text change. → existing tests + Task 1.

---

## Task 1: duration-normalized caption timing
**Files:**
- Modify: `frontend/components/avatar/ClosedCaptions.tsx` (tick effect ~:84-118)
- Test: `frontend/components/avatar/ClosedCaptions.test.tsx`

**Interfaces:** Props unchanged (`text`, `lang`, `speaking`). Consumes `getCurrentAudioElement()` from `@/lib/voice/useSpeech`.

- [ ] **Step 1: Failing test** in `ClosedCaptions.test.tsx` (the file already mocks `getCurrentAudioElement` with a hoisted `fakeAudio`): render `text="AAAA BBBB. CCCC DDDD. EEEE FFFF."` `speaking` with `fakeAudio = { currentTime: 0, duration: 12 }` (real clip much longer than the ~2.1s estimate). Set `fakeAudio.currentTime = 6` (halfway through the real audio) → with old code the caption would already be on the last sentence (elapsed 6s > total estimate 2.1s); with the fix it must show the SECOND sentence (half of the estimated timeline). Assert via `waitFor` on the visible text. Also: `duration: NaN` → falls back to old behavior (no crash, index valid); single-sentence text with duration 10 → shows it at currentTime 9.
- [ ] **Step 2: Run** `npx vitest run components/avatar/ClosedCaptions.test.tsx` → new test FAILS (shows last sentence at halfway).
- [ ] **Step 3: Implement** in the tick: after computing `total` (sum of estimated durations), get `el`; `elapsed = el ? el.currentTime : wallclock`; then `const scale = el && Number.isFinite(el.duration) && el.duration > 0 ? total / el.duration : 1` and compare `elapsed * scale` against cumulative estimated durations (loop unchanged). The stop condition becomes `elapsed * scale < total` i.e. `elapsed < el.duration` when scaled. Keep everything else identical.
- [ ] **Step 4: Run** → PASS (all ClosedCaptions tests incl. existing currentTime + RTL tests).
- [ ] **Step 5:** Run `npx vitest run components/avatar components/tutor` → ALL PASS; `npx tsc --noEmit` clean.

## Task 2: verify + docs
- [ ] `cd frontend && npm test` (report counts) and `npm run build` (✓ Compiled successfully).
- [ ] Update `frontend/Architecture/architecture.md` AVATAR-001 captions bullet (duration-normalized timing) and append `Claude/HISTORY.md`. No commit — owner commits.
- [ ] Manual `npm run dev` pass: long answer in `en` and `ur` — captions track the spoken sentence through the whole clip.
Deferred (not in this quick fix): exact word-level sync would need per-sentence audio — the backend already has split_into_sentences/synthesize_sentence_to_bytes (backend/app/voice/), so a future change could synthesize per-sentence chunks and play them in sequence, making captions exact. That's a bigger contract change to /voice/speak; noted here, not planned now.