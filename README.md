# MicLink

Your Phone. Your Microphone. Wireless.

MicLink turns your Android or iPhone browser into a low-latency wireless microphone for your Windows PC using WebRTC peer-to-peer audio and VB-CABLE virtual microphone routing.

## Features

- Direct peer-to-peer WebRTC audio streaming with no server audio storage
- Instant QR code pairing from PC to phone with expiring session tokens
- Live audio level metering, mute controls, and output device routing (`setSinkId`)
- Optional Windows one-time setup helper in `windows-helper/`
- English and Arabic (RTL) interface with Light and Dark modes
- Static frontend signaling via Firebase Realtime Database (`rooms/{roomId}`)

## Setup

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env` and fill in your Firebase Realtime Database credentials:
   ```env
   VITE_FIREBASE_API_KEY=
   VITE_FIREBASE_AUTH_DOMAIN=
   VITE_FIREBASE_DATABASE_URL=
   VITE_FIREBASE_PROJECT_ID=
   VITE_FIREBASE_APP_ID=
   ```
3. Run locally:
   ```bash
   npm run dev
   ```

## Static Build & Deployment

```bash
npm run build
```

Deploy the generated `dist/` folder directly to **Cloudflare Pages** or **Netlify** (with the same `VITE_FIREBASE_*` environment variables configured in your host dashboard). `public/_redirects` is included so `/connect/:sessionId` links resolve properly.

*Note: `server.ts` is kept in the repository for reference only and is not required for static hosting.*
