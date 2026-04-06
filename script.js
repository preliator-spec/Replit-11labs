const RECORDING_DURATION_MS = 2300;
const SIMPLE_ECHO_STEPS = [
  { delayMs: 0, volume: 1.0 },
  { delayMs: 320, volume: 0.62 },
  { delayMs: 760, volume: 0.38 },
  { delayMs: 1360, volume: 0.24 },
  { delayMs: 2140, volume: 0.14 }
];
const FAR_REFLECTIONS = [
  { delay: 0.18, gain: 0.52, cutoff: 3000, pan: -0.56 },
  { delay: 0.36, gain: 0.38, cutoff: 2500, pan: 0.48 },
  { delay: 0.68, gain: 0.28, cutoff: 2100, pan: -0.22 },
  { delay: 1.16, gain: 0.18, cutoff: 1650, pan: 0.36 },
  { delay: 1.9, gain: 0.1, cutoff: 1300, pan: -0.08 }
];
const DIRECT_DISTANCE_DELAY_SECONDS = 0.04;
const REVERB_PRE_DELAY_SECONDS = 0.11;
const REVERB_TAIL_SECONDS = 7.2;
const AudioContextClass = window.AudioContext || window.webkitAudioContext;

const caveScene = document.getElementById("caveScene");
const micButton = document.getElementById("micButton");
const statusText = document.getElementById("statusText");
const permissionNote = document.getElementById("permissionNote");

let mode = "idle";
let mediaRecorder = null;
let currentStream = null;
let microphoneRequestPromise = null;
let recordingTimer = null;
let audioChunks = [];
let audioContext = null;
let impulseResponseCache = null;

function setStatus(message, isError = false) {
  statusText.textContent = message;
  statusText.classList.toggle("is-error", isError);
}

function setPermissionNote(message) {
  if (permissionNote) {
    permissionNote.textContent = message;
  }
}

function setMode(nextMode) {
  mode = nextMode;
  micButton.disabled = nextMode !== "idle";
  micButton.classList.toggle("is-recording", nextMode === "recording");
  document.body.classList.toggle("is-active", nextMode === "recording" || nextMode === "echoing");
}

async function ensureAudioContext() {
  if (!AudioContextClass) {
    return null;
  }

  if (!audioContext) {
    audioContext = new AudioContextClass();
  }

  if (audioContext.state === "suspended") {
    await audioContext.resume();
  }

  return audioContext;
}

function clearRecordingTimer() {
  if (recordingTimer) {
    window.clearTimeout(recordingTimer);
    recordingTimer = null;
  }
}

function hasLiveTracks(stream) {
  return Boolean(stream) && stream.getAudioTracks().some((track) => track.readyState === "live");
}

function stopMicrophoneStream() {
  if (!currentStream) {
    return;
  }

  currentStream.getTracks().forEach((track) => track.stop());
  currentStream = null;
}

function resetRecorderState({ dropStream = false } = {}) {
  clearRecordingTimer();
  mediaRecorder = null;
  audioChunks = [];

  if (dropStream) {
    stopMicrophoneStream();
  }
}

async function ensureMicrophoneStream() {
  if (hasLiveTracks(currentStream)) {
    return currentStream;
  }

  if (microphoneRequestPromise) {
    return microphoneRequestPromise;
  }

  microphoneRequestPromise = navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true
    }
  }).then((stream) => {
    currentStream = stream;
    document.body.classList.add("has-mic-access");
    setPermissionNote("Mic unlocked for this cave session.");
    return stream;
  }).catch((error) => {
    setPermissionNote("Mic access is required to wake the cave.");
    throw error;
  }).finally(() => {
    microphoneRequestPromise = null;
  });

  return microphoneRequestPromise;
}

function wait(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function decodeAudioBuffer(context, audioBlob) {
  const audioData = await audioBlob.arrayBuffer();

  if (context.decodeAudioData.length === 1) {
    return context.decodeAudioData(audioData);
  }

  return new Promise((resolve, reject) => {
    context.decodeAudioData(audioData, resolve, reject);
  });
}

function createOptionalStereoPanner(context, pan) {
  if (typeof context.createStereoPanner !== "function") {
    return null;
  }

  const stereoPanner = context.createStereoPanner();
  stereoPanner.pan.value = pan;
  return stereoPanner;
}

function connectOutput(node, destination, panNode) {
  if (!panNode) {
    node.connect(destination);
    return;
  }

  node.connect(panNode);
  panNode.connect(destination);
}

function createCaveImpulseResponse(context) {
  if (impulseResponseCache && impulseResponseCache.sampleRate === context.sampleRate) {
    return impulseResponseCache.buffer;
  }

  const sampleRate = context.sampleRate;
  const length = Math.floor(sampleRate * REVERB_TAIL_SECONDS);
  const impulse = context.createBuffer(2, length, sampleRate);
  const reflectionSpikes = [
    { time: 0.07, gain: 0.85 },
    { time: 0.13, gain: 0.58 },
    { time: 0.24, gain: 0.41 },
    { time: 0.42, gain: 0.25 },
    { time: 0.78, gain: 0.16 },
    { time: 1.24, gain: 0.1 }
  ];

  for (let channel = 0; channel < impulse.numberOfChannels; channel += 1) {
    const data = impulse.getChannelData(channel);

    for (let index = 0; index < length; index += 1) {
      const time = index / sampleRate;
      const decay = Math.pow(1 - time / REVERB_TAIL_SECONDS, 3.6);
      const noise = (Math.random() * 2 - 1) * decay;
      const shimmer = Math.sin(time * (26 + channel * 4)) * 0.05 * decay;
      data[index] = (noise * 0.72) + shimmer;
    }

    reflectionSpikes.forEach((spike, spikeIndex) => {
      const spikePosition = Math.floor(spike.time * sampleRate);
      if (spikePosition < length) {
        const direction = (spikeIndex + channel) % 2 === 0 ? 1 : -1;
        data[spikePosition] += spike.gain * direction;
      }
    });
  }

  impulseResponseCache = {
    sampleRate,
    buffer: impulse
  };

  return impulse;
}

async function playEchoWithAudioContext(audioBlob) {
  const context = await ensureAudioContext();

  if (!context) {
    throw new Error("No audio context support.");
  }

  const buffer = await decodeAudioBuffer(context, audioBlob);
  const startTime = context.currentTime + 0.05;
  const destination = context.destination;

  const directSource = context.createBufferSource();
  const directDelay = context.createDelay(DIRECT_DISTANCE_DELAY_SECONDS + 0.01);
  const directHighpass = context.createBiquadFilter();
  const directLowpass = context.createBiquadFilter();
  const directGain = context.createGain();

  directSource.buffer = buffer;
  directDelay.delayTime.value = DIRECT_DISTANCE_DELAY_SECONDS;
  directHighpass.type = "highpass";
  directHighpass.frequency.value = 120;
  directLowpass.type = "lowpass";
  directLowpass.frequency.value = 3200;
  directGain.gain.value = 0.82;

  directSource.connect(directDelay);
  directDelay.connect(directHighpass);
  directHighpass.connect(directLowpass);
  directLowpass.connect(directGain);
  directGain.connect(destination);

  const wetSource = context.createBufferSource();
  const preDelay = context.createDelay(REVERB_PRE_DELAY_SECONDS + 0.01);
  const convolver = context.createConvolver();
  const wetLowpass = context.createBiquadFilter();
  const wetHighpass = context.createBiquadFilter();
  const wetGain = context.createGain();

  wetSource.buffer = buffer;
  preDelay.delayTime.value = REVERB_PRE_DELAY_SECONDS;
  convolver.buffer = createCaveImpulseResponse(context);
  convolver.normalize = true;
  wetLowpass.type = "lowpass";
  wetLowpass.frequency.value = 2200;
  wetHighpass.type = "highpass";
  wetHighpass.frequency.value = 140;
  wetGain.gain.value = 0.8;

  wetSource.connect(preDelay);
  preDelay.connect(convolver);
  convolver.connect(wetLowpass);
  wetLowpass.connect(wetHighpass);
  wetHighpass.connect(wetGain);
  wetGain.connect(destination);

  FAR_REFLECTIONS.forEach((reflection) => {
    const reflectionSource = context.createBufferSource();
    const reflectionDelay = context.createDelay(reflection.delay + 0.01);
    const reflectionLowpass = context.createBiquadFilter();
    const reflectionHighpass = context.createBiquadFilter();
    const reflectionGain = context.createGain();
    const reflectionPanner = createOptionalStereoPanner(context, reflection.pan);

    reflectionSource.buffer = buffer;
    reflectionDelay.delayTime.value = reflection.delay;
    reflectionLowpass.type = "lowpass";
    reflectionLowpass.frequency.value = reflection.cutoff;
    reflectionHighpass.type = "highpass";
    reflectionHighpass.frequency.value = 160;
    reflectionGain.gain.value = reflection.gain;

    reflectionSource.connect(reflectionDelay);
    reflectionDelay.connect(reflectionLowpass);
    reflectionLowpass.connect(reflectionHighpass);
    reflectionHighpass.connect(reflectionGain);
    connectOutput(reflectionGain, destination, reflectionPanner);
    reflectionSource.start(startTime);
  });

  directSource.start(startTime);
  wetSource.start(startTime);

  const lastReflection = FAR_REFLECTIONS[FAR_REFLECTIONS.length - 1];
  const totalPlaybackMs =
    (buffer.duration + REVERB_TAIL_SECONDS + lastReflection.delay + 0.2) * 1000;

  await wait(totalPlaybackMs);
}

async function playEchoWithHtmlAudio(audioBlob) {
  const audioUrl = URL.createObjectURL(audioBlob);

  try {
    await new Promise((resolve, reject) => {
      let settled = false;
      let completedPlays = 0;

      const finish = () => {
        if (!settled && completedPlays === SIMPLE_ECHO_STEPS.length) {
          settled = true;
          resolve();
        }
      };

      const fail = () => {
        if (!settled) {
          settled = true;
          reject(new Error("Audio playback failed."));
        }
      };

      SIMPLE_ECHO_STEPS.forEach((step) => {
        const echo = new Audio(audioUrl);
        echo.volume = step.volume;
        echo.addEventListener("ended", () => {
          completedPlays += 1;
          finish();
        }, { once: true });
        echo.addEventListener("error", fail, { once: true });

        window.setTimeout(() => {
          const playPromise = echo.play();

          if (playPromise && typeof playPromise.catch === "function") {
            playPromise.catch(fail);
          }
        }, step.delayMs);
      });
    });
  } finally {
    URL.revokeObjectURL(audioUrl);
  }
}

async function playEcho(audioBlob) {
  try {
    await playEchoWithAudioContext(audioBlob);
  } catch (error) {
    await playEchoWithHtmlAudio(audioBlob);
  }
}

function stopRecording() {
  if (!mediaRecorder || mediaRecorder.state === "inactive") {
    return;
  }

  clearRecordingTimer();
  setStatus("Recording captured. Summoning the cave echo...");
  mediaRecorder.stop();
}

async function handleRecordingStop() {
  const mimeType = mediaRecorder ? mediaRecorder.mimeType : "audio/webm";
  const recordedChunks = audioChunks.slice();

  audioChunks = [];
  mediaRecorder = null;

  if (!recordedChunks.length) {
    setMode("idle");
    setStatus("No audio was captured. Try again.", true);
    return;
  }

  setMode("echoing");

  try {
    const audioBlob = new Blob(recordedChunks, { type: mimeType || "audio/webm" });
    setStatus("Sending your voice deep into the cave...");
    await playEcho(audioBlob);
    setStatus("Echo finished. Click the mic to go again.");
  } catch (error) {
    setStatus("Recording worked, but playback failed. Try again.", true);
  } finally {
    setMode("idle");
  }
}

function handleRecordingError() {
  resetRecorderState();
  setMode("idle");
  setStatus("Recording failed. Check your microphone and try again.", true);
}

async function startRecording() {
  if (mode !== "idle") {
    return;
  }

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    setStatus("This browser does not support microphone recording.", true);
    return;
  }

  if (typeof MediaRecorder === "undefined") {
    setStatus("This browser does not support the MediaRecorder API.", true);
    return;
  }

  setMode("requesting");
  setStatus(
    hasLiveTracks(currentStream)
      ? "Recording for a moment... the cave is listening."
      : "Requesting microphone access once..."
  );

  try {
    await ensureAudioContext();
    const stream = await ensureMicrophoneStream();

    mediaRecorder = new MediaRecorder(stream);
    audioChunks = [];

    mediaRecorder.addEventListener("dataavailable", (event) => {
      if (event.data && event.data.size > 0) {
        audioChunks.push(event.data);
      }
    });

    mediaRecorder.addEventListener("stop", handleRecordingStop, { once: true });
    mediaRecorder.addEventListener("error", handleRecordingError, { once: true });

    mediaRecorder.start();
    setMode("recording");
    setStatus("Recording for a moment... the cave is listening.");

    recordingTimer = window.setTimeout(stopRecording, RECORDING_DURATION_MS);
  } catch (error) {
    resetRecorderState();
    setMode("idle");

    if (error && error.name === "NotAllowedError") {
      setStatus("Microphone access was blocked. Allow permission and try again.", true);
      return;
    }

    setStatus("Unable to access the microphone right now. Try again.", true);
  }
}

function updateSceneDepth(clientX, clientY) {
  if (!caveScene) {
    return;
  }

  const rect = caveScene.getBoundingClientRect();
  const normalizedX = ((clientX - rect.left) / rect.width - 0.5) * 2;
  const normalizedY = ((clientY - rect.top) / rect.height - 0.5) * 2;

  document.documentElement.style.setProperty("--pointer-x", normalizedX.toFixed(3));
  document.documentElement.style.setProperty("--pointer-y", normalizedY.toFixed(3));
}

function resetSceneDepth() {
  document.documentElement.style.setProperty("--pointer-x", "0");
  document.documentElement.style.setProperty("--pointer-y", "0");
}

micButton.addEventListener("click", startRecording);

if (caveScene) {
  caveScene.addEventListener("pointermove", (event) => {
    updateSceneDepth(event.clientX, event.clientY);
  });

  caveScene.addEventListener("pointerleave", resetSceneDepth);
}

window.addEventListener("pagehide", stopMicrophoneStream);
window.addEventListener("beforeunload", stopMicrophoneStream);
