# Paanda

A tiny shared calendar for two phones. Each day is split into **Morning**, **Afternoon** and **Evening**. Swipe or tap ‹ › to move between days, and tap the date to jump back to today.

Ways to add things:

- **Type** in the box at the bottom, in plain words: “Dentist Tuesday 3pm”, “Swimming every Saturday morning in January”. Claude works out the day and the section, and shows you the result to confirm before saving.
- **Speak**: tap 🎤 (or use the microphone on the phone keyboard).
- **Photograph the kitchen calendar**: tap 📷. Claude reads the handwriting and lists everything it found. Anything already in the app is unticked, and anything it's not sure of is marked *check this*. Tick what's right, then tap **Add**. Type a note in the box first (e.g. “this is March”) to help it.
- **Tap +** on a section to add something quickly, exactly as typed.

- **Just talk** (hands-free): while the app is open, either of you can simply speak — “Are we free on Saturday afternoon?”, “Add dentist for me next Tuesday at 10”, “What's on this week?”, “Move Friday's dinner to 8”, “Undo that”. See below.

Tap any entry to edit, move or delete it. The app refreshes whenever you open it and every 30 seconds while it's open, so both phones stay in step.

## Setup (about 10 minutes, one time)

The app is a Next.js site deployed on Vercel. You "install" it on each phone from the browser.

1. **Claude API key**: sign in at <https://platform.claude.com>, create an API key, and add some credit. Reading a calendar photo costs a few cents; typed entries cost a fraction of a cent.
2. **Deploy to Vercel**: import this GitHub repo at <https://vercel.com/new>.
3. **Storage**: in the Vercel project, open **Storage → Marketplace → Upstash (Redis)**, create a free database and connect it to the project. That sets `KV_REST_API_URL` and `KV_REST_API_TOKEN` automatically (or `STORAGE_KV_REST_API_URL` / `STORAGE_KV_REST_API_TOKEN` with the `STORAGE` prefix; either works).
4. **Environment variables** (Project → Settings → Environment Variables):
   - `ANTHROPIC_API_KEY`: your key from step 1
   - `APP_PASSCODE`: any passcode the two of you will remember
5. Redeploy so the new variables take effect.
6. **On each phone**, open the site and enter the passcode, then:
   - iPhone (Safari): Share → **Add to Home Screen**
   - Android (Chrome): ⋮ → **Install app** / **Add to Home screen**

## Talking to the calendar (hands-free)

While the app is open and on screen, it listens. There's no button and no transcript: a faint dot shows it's listening, and **Listening…** with three moving bars appears while someone talks. The answer is spoken out loud in a sentence or two, with a small card showing the events or free times it's about.

- **It only says what's in the calendar.** Claude answers through tools that read the real entries; free time is calculated in code, never guessed.
- **Nothing changes without a spoken yes.** Adding, moving, deleting or undoing is read back first (“Dentist, Tuesday the 8th from 10am till 11am, for you. Shall I add it?”). Only a clear “yes / yep / go ahead / do it” saves it. “No” cancels; anything else (“make it 11”) changes the plan; after 60 seconds it lapses. Clashes are said plainly (“You've got Football then. Add it anyway?”).
- **“Undo that”** reverts the last change (also after a yes). Every change is logged with who made it.
- **Follow-ups work**: “What about Sunday?”, “Move it to 8”. It remembers the last ~10 exchanges for this session only.
- **Dates are worked out in code** with fixed meanings: morning 8–12, afternoon 12–5, after work from 5:30, evening/tonight 6–10, weeks Monday–Sunday. If something's ambiguous (“next Friday” on a Thursday, “at 8” with no clue), it asks.
- **Who's who**: each phone picks its owner once (from `HOUSEHOLD`), so “me”, “Sam” and “us” mean the right people. Events can be for one of you or both; free time for “us” needs you both free.
- **Privacy**: no audio is stored. Words are only kept in the conversation memory of the open app. The microphone is released whenever the app isn't on screen. Turn it off any time in ⚙︎ → *Talk to the calendar*.

Costs: ElevenLabs realtime speech-to-text is about **$0.22 per connected hour** (it's connected while the app is open and on screen); spoken replies use ElevenLabs Flash. Each question is a few tenths of a cent of Claude time (Claude Haiku 5.5).

Setup: add `ELEVENLABS_API_KEY` (from elevenlabs.io → API keys; it needs speech-to-text and text-to-speech), `HOUSEHOLD` (your two names, e.g. `Andy,Sam`) and optionally `TIMEZONE` and `LISTEN_RATE_LIMIT` to Vercel's environment variables. Without an ElevenLabs key the feature simply doesn't appear.

## Tests

```bash
npm test          # unit tests: date resolver, free/busy, echo/aside filters, the yes/no draft gate
npm run e2e       # Playwright end-to-end
```

End-to-end tests use the real services: `ELEVENLABS_API_KEY` and `ANTHROPIC_API_KEY` must be set, and the network must allow WebSockets to `api.elevenlabs.io`. Make the recordings first with `scripts/make-recordings.sh` (Mac, uses `say`) or `npm run recordings` (any OS, uses ElevenLabs). `tests/e2e/voice.spec.ts` plays them into a fake microphone and checks the full loop (question → answer that matches the calculated free time; “add … / yes” saves only after the yes). `tests/e2e/pipeline.spec.ts` checks the microphone pipeline and protocol with a local stand-in for the realtime socket and real ElevenLabs transcription, for networks where WebSockets are blocked.

## Running locally

```bash
cp .env.example .env.local   # fill in ANTHROPIC_API_KEY (APP_PASSCODE optional)
npm install
npm run dev
```

Without the Redis variables, entries are saved in `.data/entries.json`.

## How it fits together

- `app/page.tsx`: the whole phone UI (day view, composer, review/edit sheets)
- `app/api/entries`: list, create, edit and delete entries
- `app/api/parse`: free text → suggested entries (Claude)
- `app/api/scan`: photo of the wall calendar → suggested entries (Claude vision)
- `lib/claude.ts`: the prompts and structured output schema
- `lib/store.ts`: Upstash Redis storage, with a local JSON file fallback
- `lib/handsFree.ts`: microphone → ElevenLabs realtime speech-to-text (browser)
- `lib/voice/`: date resolver, free/busy, echo/aside/yes-no filters, draft rules, spoken formats, voice playback
- `lib/assistant/`: the Claude tool loop and the calendar tools
- `app/api/listen`, `app/api/speak`, `app/api/assistant`: token, speech, and the assistant
