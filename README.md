# CAVE

`CAVE` is a browser-based voice experiment that drops your recorded voice into a dark interactive cave and throws it back with a long, distant echo.

The app is intentionally simple to run:

- Frontend only
- No backend
- No build step
- No dependencies

## What It Does

- Renders a layered cave scene with depth, mist, light shafts, rock silhouettes, and motion-reactive parallax
- Requests microphone permission once per browser session and reuses that stream for later recordings
- Records a short voice clip with the `MediaRecorder` API
- Replays the clip with a deeper cave effect using the Web Audio API
- Falls back to simpler delayed playback if advanced audio nodes are unavailable

## Experience

The cave effect is built from multiple parts rather than a single repeated echo:

- Slightly delayed direct voice to feel farther from the listener
- Early wall reflections with different timings and tonal filtering
- Long cave reverb tail generated from an impulse response
- Optional stereo spread where supported by the browser

## Project Structure

```text
index.html   App structure and cave scene layers
styles.css   3D cave visuals, interactivity, and mic button styling
script.js    Microphone flow, recording, and cave echo playback
```

## Run Locally

You can run the app in any static host.

### Replit

1. Import the repo into Replit.
2. Start a static web preview.
3. Open the preview in a browser.
4. Allow microphone access when prompted.

### Any Local Static Server

Use any static server you already have. For example:

```bash
python -m http.server 3000
```

Then open `http://localhost:3000`.

Do not open the app directly as a `file://` URL. Microphone APIs are typically blocked outside a secure context.

## How To Use

1. Open the app in a modern browser.
2. Click the mic button.
3. Allow microphone access the first time.
4. Speak for about two seconds.
5. Wait for the cave to replay your voice.

After the first permission grant, the app keeps the same microphone stream alive for the page session so you do not need to grant access again on every recording.

## Browser Notes

Best results come from current Chromium-based browsers and recent Firefox/Safari versions with support for:

- `navigator.mediaDevices.getUserMedia`
- `MediaRecorder`
- `AudioContext`

If `ConvolverNode` or related audio features are limited, the app still falls back to simpler delayed echo playback.

## Design Notes

The UI is designed to feel like a cave chamber rather than a flat landing page:

- Layered foreground, midground, and background cave geometry
- Pointer-driven parallax for depth
- Reflective pool and echo rings around the mic
- Blue cavern glow instead of flat dark gradients

## Limitations

- The app needs microphone access and a secure browser context
- Audio character can vary by browser and device microphone quality
- The page keeps the microphone stream for the current session only; reloading the page may require permission again depending on browser settings

## License

No license file has been added yet. Add one if this repo is meant to be shared or reused publicly.
