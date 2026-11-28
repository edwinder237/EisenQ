# Gemini

The user's own Google Gemini key (`gemini-2.5-flash-lite`) powers two features.

- **What-to-wear line** (greeting). `GET /api/weather?city=` gets the forecast from Open-Meteo (no
  key). `POST /api/weather` asks Gemini for a clothing suggestion with the signed-in person's saved
  key, decrypted on the server and sent in the `x-goog-api-key` header, never in the address.
- **Capture deadlines.** `POST /api/capture/deadline` (`src/server/deadline.ts`) asks Gemini for the
  date that matters in captured text. Here the key is decrypted server-side and never sent to the
  extension. Rate-limited per IP and per user.

**Settings:** Integrations → Google Gemini. `geminiApiKeyEnc` (encrypted), shown as
"configured · …last4". The browser never holds the key.
