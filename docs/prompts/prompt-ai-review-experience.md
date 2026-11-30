# Prompt to build the same AI Review Experience in another codebase

Paste this whole block into the new AI agent. It describes what the new agent should build so it behaves exactly like the existing `AiReviewExperience` component and its backend, with the same fast AI draft flow and the same one-tap copy-to-clipboard + open Google Review flow. It does **not** ask the new agent to claim Google pre-fill is allowed.

---

## Project context

This is a React + TypeScript + Vite web app. The backend is Node/TypeScript (Express) and uses either Supabase or Firebase REST mode, whichever is configured in the environment. AI generation runs through `@google/genai` on the server.

The AI Review Experience is the customer-facing flow that appears when a business card is in `ai_review` mode. The customer picks a star rating, optionally picks feedback tags and optionally speaks a note, then sees an instant honest draft, can edit it, confirm it, and then either submit it on the platform or continue to Google Review.

## What to build

### 1. Component: `AiReviewExperience`

Exported as `AiReviewExperience`. Props: `slug: string` and `card: PublicCardPayload`.

Steps:

- Step 1: welcome screen + language picker, with CTA "Start Feedback".
- Step 2: star rating 1–5, with inline label. Selecting a star immediately moves to step 4 and begins generation.
- Step 3: optional feedback tags and optional voice note.
- Step 4: editable review textarea with:
  - lightweight inline loading indicator only when generation is in flight ("Polishing the wording…")
  - regenerate, listen/read aloud, feedback tags for quick refinement
  - honesty checkbox
  - "Continue" button that moves to step 5 and cancels speech synthesis if running
  - "Continue to Google Review" CTA that auto-copies the approved text into the clipboard on tap and opens the configured Google Review URL in a new tab; on click, show a short note telling the user Google does not allow pre-fill and that they should long-press, paste, and post
- Step 5: separated review destinations:
  - always-visible editable approved review box with copy button
  - Option A: submit on the platform if `allowInternalReviews` is on
  - Option B: "Continue to Google Review" button for any 1–5 rating, which also auto-copies on tap and opens Google in a new tab
  - if nothing is configured, show a small note that the user can still copy the draft

Behavior rules:

- When the customer picks a star, generate an **instant on-device draft** immediately so the screen shows text with zero network wait. The server AI result replaces that in place as soon as it arrives.
- Use an abort controller so in-flight requests are cancelled when the customer changes the choice again; only the latest choice updates the text.
- Keep the drafting fast and mobile-friendly on slow connections. No full-page spinner during generation.
- After selection, the "Continue" button no longer waits on generation: it lets the customer move to step 5 even while the server AI is polishing the text.
- When the customer taps "Continue to Google Review", copy the approved/reviewed text to the clipboard inside the tap gesture, then open the Google URL; also track the click on the backend. Show an honest inline note that Google blocks pre-filled stars/review text, and tell the user to long-press, paste, edit, and tap Post.
- Preserve the selected rating and generated review text during the transition wherever technically possible.
- Keep all existing languages, business settings, and Google Review URLs from the card config.
- Do not remove or modify unrelated features. Keep the QR and NFC review flow intact.

Backend interaction for generation:

- Use a single fast AI call with a hard timeout, MINIMAL thinking, temperature 0.9, and `maxOutputTokens: 256`.
- If the server call times out or fails, keep the on-device draft and show a friendly error that the text above is still editable.
- Persist draft and analytics asynchronously (fire-and-forget) so the customer is never delayed by writes.

### 2. Backend: AI review generation service

Implement a server endpoint for generating a grounded customer review with:

- single fast attempt
- hard timeout
- MINIMAL thinking
- temperature 0.9
- `maxOutputTokens: 256`
- fallback only after timeout or failure, with a friendly 504/429 message
- optional `AbortSignal` support so in-flight requests can be cancelled
- fire-and-forget persistence of draft + analytics

### 3. Backend routes

For the AI review flow:

- fetch the public card and review config in parallel
- cache, rate-limit, and fall back to the effective config when a bundle is missing
- persist draft + analytics fire-and-forget after responding
- track review visits, Google-click events, and internal submission events
- dedupe internal submissions where appropriate

### 4. Backend: platform service helpers

Provide:

- `generatePublicAiReview` accepting an optional `AbortSignal`
- `submitPublicInternalReview`
- `trackPublicGoogleReviewClick`
- `trackPublicReviewVisit`

### 5. The honest Google note

Do **not** claim Google pre-fill or auto-submit is supported. The implemented UX is:

- one-tap auto-copy of the review text on tap
- then open the Google review page
- plus a clear note that Google blocks pre-filled stars/review text and that the customer should long-press/paste and confirm before posting
- the customer must still pick stars, paste, edit, and hit Post

## Constraints

- Do not rebuild the whole app.
- Do not add unauthorized browser automation, fake submissions, or methods that violate Google's policies.
- Do not auto-submit without explicit customer confirmation.
- Keep the existing QR and NFC review flow and existing languages/settings/Google URLs.
- Test the complete flow on Android, iPhone, and mobile browsers.

## Acceptance checks

1. `tsc --noEmit` (or the project's lint/build check) passes.
2. Dev server starts and `/api/health` responds.
3. Selecting a star immediately shows a draft with no full-page spinner.
4. The "Continue to Google Review" button copies text on tap and opens the Google review URL.
5. The inline note says Google does not allow pre-fill and tells the user to paste and post.
6. Step 5 keeps the approved review editable and offers platform submit + Google tap.

---

## Deliverable list for the new agent

1. `src/components/AiReviewExperience.tsx`
2. `server/aiReviewService.ts`
3. `server/routes.ts` (AI review endpoints and fire-and-forget persistence)
4. `server/supabaseVerify.ts` (fire-and-forget event insert, if applicable)
5. `src/lib/platformService.ts` (`generatePublicAiReview` with optional abort signal)
6. Short notes on what to verify: lint/build, dev server boot, and mobile flow on Android / iPhone / mobile browser.

---

If anything in this prompt is unclear, ask before building. If you want a shorter version focused only on the Google tap flow or only on the fast AI draft flow, say so and I'll trim it.
