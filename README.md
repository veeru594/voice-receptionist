# AI Receptionist demo (Gemini 4 Live)

A voice demo of an AI front desk that works for any booking business. You talk to it in
the browser; it checks and books slots in an on-screen appointment book using tools.

## Demo script (5 minutes)

1. Start on **Greenleaf Family Dental**. Point at the dashboard (all zeros) and the
   "Closed now · AI still answers" badge.
2. Press **Start call** and book a cleaning. A **booking card** appears in the chat with
   the code, price, a WhatsApp confirmation preview and an **Add to calendar** button.
   The slot lights up in the book.
3. End the call. An **AI summary** appears (caller, intent, outcome, mood, follow-ups)
   and the dashboard counts up: calls, bookings, revenue, staff time saved.
4. Open **Call history** and click the call to show the transcript and summary.
5. Switch **Business** to the restaurant, salon or car service. Name, colours,
   services, hours and capacity change, and so does the receptionist.
6. Set **Language** to Hindi or Telugu and call again.
7. Open **Settings**, rename the business or add a service, save, and call: the
   receptionist uses the new details. No code.

8. Click **QR code**, pick a language, and show the code on screen (or **Download card** and
   print it). Someone in the audience scans it, taps **Call now** and talks. Their phone shows
   only the receptionist and their booking card. Your dashboard pops up a notice, fills the slot,
   and counts the call when they hang up.

## Letting phones scan the QR code

Phones only allow the microphone on `https://` links, and the server only listens on this
laptop. Two ways to fix that:

**Same Wi-Fi (simplest, nothing leaves your network).** `.env` has `LAN=1`, so the server
also serves `https://<laptop Wi-Fi address>:8443` with the self-signed certificate in `certs/`.
The QR code uses that address. The first time, the phone says the connection is not private:
tap **Advanced**, then **Proceed**. The phone must be on the same Wi-Fi as the laptop.
If the laptop's Wi-Fi address changes (another venue), make a new certificate for it, in Git Bash:

    MSYS2_ARG_CONV_EXCL='*' openssl req -x509 -newkey rsa:2048 -nodes -days 365 -keyout certs/lan-key.pem -out certs/lan-cert.pem -subj "/CN=AI Receptionist demo" -addext "subjectAltName=IP:<new address>,IP:127.0.0.1,DNS:localhost"

**Public link (works from any network).** Give the server a public https address:

1. Start the server as usual.
2. In a second PowerShell window, open a free tunnel (uses the built-in `ssh`; no install):

       ssh -R 80:localhost:8000 nokey@localhost.run

   It prints an address like `https://abc123.lhr.life`.
3. Add that address to `.env` as `PUBLIC_URL=https://abc123.lhr.life` and restart the server.
   The QR dialog now encodes that link and shows a green note.

While the tunnel runs, anyone with the link can reach the demo and use your Gemini quota
(the server still allows only 6 calls a minute). Close the tunnel window after the demo.
The address changes every time you open a new tunnel, so print the QR card on the day.

Bookings and calls made on phones are kept by the server in `shared.json`, so the dashboard
and every phone see the same appointment book.
"Clear history and bookings" in the Call history tab resets one business.

It is built on Google's official Live API example
(https://github.com/google-gemini/gemini-live-api-examples). `geminilive.js`,
`mediaUtils.js` and `audio-processors/` are copied from there, so check that
repository's license before reusing them outside this demo.

## Run it

1. Get a free key: https://aistudio.google.com/apikey (Google sign-in, no billing needed).
2. In this folder:

   Mac or Linux
       python3 -m venv .venv
       source .venv/bin/activate
       pip install -r requirements.txt
       cp .env.example .env

   Windows (PowerShell)
       py -m venv .venv
       .venv\Scripts\Activate.ps1
       pip install -r requirements.txt
       copy .env.example .env

3. Open `.env` and paste your key after `GEMINI_API_KEY=`.
4. Start it: `python server.py`
5. Open http://localhost:8000 in Chrome or Edge, press **Start call**, allow the microphone,
   and wear headphones.

## Deploy for UAT (Render)

1. Put this folder in a private GitHub repo. `.gitignore` already keeps out `.env`,
   `shared.json` and `certs/`.
2. In Render: **New > Blueprint**, pick the repo. `render.yaml` sets everything up
   (Starter plan, Singapore, a 1 GB disk for bookings). Paste `GEMINI_API_KEY` when asked.
3. Once it is live, copy `OWNER_KEY` from the service's **Environment** tab. Open
   `https://<your-app>.onrender.com/?owner=<OWNER_KEY>` once in the owner's browser.
   That browser now sees the full dashboard; everyone else sees the caller view
   (taken slots only, no names, numbers or transcripts). Don't share that link.
4. QR codes point at the Render address automatically (`RENDER_EXTERNAL_URL`).

Before real patients call:
- Use a Gemini key from a project with **billing on**. On the free tier Google may use
  prompts and audio to improve its products; on the paid tier it does not.
- Set a budget alert in Google Cloud billing. `MAX_CALLS_PER_DAY` (default 200) caps
  calls and summaries per day as a backstop.
- The receptionist tells callers it is an AI and that the call is transcribed.
  Bookings and transcripts are stored on the Render disk only.

## What is in it

- `server.py`            mints a short-lived Gemini token so your key never reaches the browser,
                         and writes after-call summaries (`/api/summary`)
- `frontend/businesses.js`    the business templates: add a new business type here
- `frontend/receptionist.js`  the booking engine, the six tools, the system prompt, saved state
- `frontend/app.js`      call controls, transcript, cards, mic meter, history, KPIs, settings
- `frontend/index.html`, `styles.css`  the page
- `selftest.js`          `node selftest.js` checks booking logic for every template

To add a business type, copy a template in `businesses.js`, change the fields, and run
`node selftest.js`.

## Things to know

- Model: `gemini-4-live`, in fast mode. The tools are BLOCKING, which only works in fast mode.
  If you switch to the LOW, MEDIUM or HIGH thinking levels, tools must be NON_BLOCKING instead.
- Free tier: rate limits are low, and Google may use prompts and responses to improve its
  products. Don't share real personal details. Serving users in the EEA, UK or Switzerland
  needs the paid tier.
- Calls end after 5 minutes, and the server hands out at most 6 tokens a minute.
- Data lives in the browser's localStorage. A real build would call your own backend and
  database from the tool functions, and send real WhatsApp messages (the card is a preview).
- Summaries use `gemini-3.5-flash-lite`, then `gemini-3.8-flash` (pinned; 15 s each; override
  with `SUMMARY_MODEL` / `SUMMARY_FALLBACK_MODEL` in `.env`). If both fail, the page shows a
  simple summary built from the bookings.
- Replies feel slow or cut off? In `app.js`, change `silence_duration_ms` (default here: 1000).
