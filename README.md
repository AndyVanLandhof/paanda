# Paanda

A tiny shared calendar for two phones. Each day is split into **Morning**, **Afternoon** and **Evening**. Swipe or tap ‹ › to move between days, and tap the date to jump back to today.

Ways to add things:

- **Type** in the box at the bottom, in plain words: “Dentist Tuesday 3pm”, “Swimming every Saturday morning in January”. Claude works out the day and the section, and shows you the result to confirm before saving.
- **Speak**: tap 🎤 (or use the microphone on the phone keyboard).
- **Photograph the kitchen calendar**: tap 📷. Claude reads the handwriting and lists everything it found. Anything already in the app is unticked, and anything it's not sure of is marked *check this*. Tick what's right, then tap **Add**. Type a note in the box first (e.g. “this is March”) to help it.
- **Tap +** on a section to add something quickly, exactly as typed.

Tap any entry to edit, move or delete it. The app refreshes whenever you open it and every 30 seconds while it's open, so both phones stay in step.

## Setup (about 10 minutes, one time)

The app is a Next.js site deployed on Vercel. You "install" it on each phone from the browser.

1. **Claude API key**: sign in at <https://platform.claude.com>, create an API key, and add some credit. Reading a calendar photo costs a few cents; typed entries cost a fraction of a cent.
2. **Deploy to Vercel**: import this GitHub repo at <https://vercel.com/new>.
3. **Storage**: in the Vercel project, open **Storage → Marketplace → Upstash (Redis)**, create a free database and connect it to the project. That sets `KV_REST_API_URL` and `KV_REST_API_TOKEN` automatically.
4. **Environment variables** (Project → Settings → Environment Variables):
   - `ANTHROPIC_API_KEY`: your key from step 1
   - `APP_PASSCODE`: any passcode the two of you will remember
5. Redeploy so the new variables take effect.
6. **On each phone**, open the site and enter the passcode, then:
   - iPhone (Safari): Share → **Add to Home Screen**
   - Android (Chrome): ⋮ → **Install app** / **Add to Home screen**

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
