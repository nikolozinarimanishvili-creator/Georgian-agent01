# Georgian phone voice agent starter

A starter project with a local browser microphone demo and an optional Twilio phone connection, both using Gemini Live for Georgian audio understanding and spoken replies.

## Hotel booking into Google Sheets

The assistant collects the guest name, phone, dates, party size, and room preference. It reads the details back and asks for clear confirmation before saving. A saved row is a booking request for staff to confirm; the app does not check room availability or take payment.

1. Create a Google Sheet for reservations.
2. In the sheet, open **Extensions → Apps Script** and replace the editor contents with `google-apps-script/Code.gs`.
3. Set the script property `BOOKING_SECRET` to a long random value (Apps Script **Project Settings → Script properties**). Use the same value for `BOOKING_WEBHOOK_SECRET` in `.env`.
4. Deploy the Apps Script as a **Web app**, executing as yourself, with access set to **Anyone**. Copy its `/exec` URL to `BOOKING_WEBHOOK_URL` in `.env`.
5. Restart the app. The first saved booking creates a `Bookings` tab and adds column headers.

The web app URL is public, so the secret check is required. Do not share the secret or put it in browser code. This setup stores caller-provided contact and stay details in your own sheet; tell callers how their data will be used before using this with real guests.

## Try the local microphone demo

1. Use Node.js 20 or later.
2. Copy `.env.example` to `.env` and set `GEMINI_API_KEY` privately.
3. In this folder, run `npm install`, then `npm start`.
4. Open `http://localhost:3000` in Chrome or Edge, click **Start conversation**, allow microphone access, and speak Georgian.

The browser demo streams microphone audio to Gemini Live and plays its spoken answer. The Gemini key stays on the server. Gemini API use is subject to your account's rate limits, pricing, and data-use terms.

## Publish a demo on Render

1. Push this project to a private GitHub repository. `.env` and `.npm-cache` are excluded by `.gitignore`; never upload `.env` or paste its contents into chat.
2. In Render, choose **New → Blueprint**, connect the repository, and apply the included `render.yaml`. Choose the free service for a demo.
3. In the new service's **Environment** settings, add `GEMINI_API_KEY` using a newly rotated key from Google AI Studio, then save and deploy.
4. Render supplies the public HTTPS URL through `RENDER_EXTERNAL_URL`; the app uses that URL to allow its same-origin browser connection and generate its phone WebSocket URL.
5. Open the public URL and test with microphone permission. The browser demo limits each session to 10 minutes, permits at most three simultaneous sessions, and limits each IP to five new connections per ten minutes.

Render's free instance may sleep when idle and is intended for testing, not production. Gemini API usage is still billed or rate-limited according to your Google account. Keep monitoring usage and set provider-side limits before sharing the link widely.

To enable phone calls later, set `TWILIO_AUTH_TOKEN` and `PUBLIC_BASE_URL` in the service environment, configure Twilio's webhook to `/voice`, and make sure your Twilio account allows Media Streams. The app verifies Twilio signatures for both the webhook and media WebSocket.

## Optional Twilio phone setup

For phone calls, the app still supports Twilio Media Streams. You need an eligible Voice number and a publicly reachable HTTPS/WSS deployment. Set `PUBLIC_BASE_URL` to that public HTTPS origin, then configure the Twilio number's incoming-call webhook as `https://YOUR_HOST/voice` using HTTP POST. Twilio trial accounts block Media Streams, so this phone path requires a Twilio account/plan that allows them.

Never commit your API key or `.env` file. Keep the key on the server; do not put it in a website or mobile app. The `/browser` WebSocket is intentionally restricted to localhost and is for local testing only.

## Configuration notes

- `PUBLIC_BASE_URL` is only needed for the public Twilio phone webhook; the local browser demo works without it.
- `TWILIO_AUTH_TOKEN` enables request signature verification on the incoming voice webhook.
- `GEMINI_LIVE_MODEL` defaults to `gemini-3.1-flash-live-preview`; `GEMINI_VOICE_NAME` defaults to `Kore`.
- Gemini Live's documentation lists Georgian among its supported languages. Test voice quality with Georgian speakers before launch.
- The hotel voice agent uses a Georgian booking prompt, includes today's Tbilisi date, and asks the guest to confirm before saving. Add a human handoff path before using it for customer support.

## Costs and data use

The Gemini API key from AI Studio is for the Gemini Developer API. It is not a Google Cloud Speech-to-Text credential. This version uses Gemini Live for both audio understanding and spoken output, so it does not call Google Cloud Speech-to-Text, OpenAI, or ElevenLabs. Twilio phone service and hosting still have their own charges. Gemini API free-tier limits, model access, and data-use terms vary; check current pricing and terms in AI Studio before handling real customer calls. Avoid sending sensitive caller information through a free tier.

## Deployment and launch checklist

- Deploy behind a host that supports secure WebSockets and long-lived connections.
- Restrict access to the webhook and protect secrets. The `/voice` webhook checks Twilio's signature when an auth token is configured.
- Add a call recording/transcript retention policy only if you need it, and disclose recording where required.
- Test with native Georgian speakers, noisy audio, names, dates, addresses, interruptions, and callers switching languages.
- Add monitoring, rate limits, graceful provider-error messages, and a human transfer flow before production.

## Phone number availability

Twilio number inventory and voice capabilities vary by country. Confirm that you can obtain or connect a number that can receive calls in your target market before building around it.
