const startButton = document.querySelector('#start');
const stopButton = document.querySelector('#stop');
const statusLabel = document.querySelector('#status');
const statusDot = document.querySelector('#status-dot');
const errorBox = document.querySelector('#error');
const hint = document.querySelector('#hint');
const heard = document.querySelector('#heard');

let socket;
let microphone;
let audioContext;
let processor;
let muted;
let playbackAt = 0;

function setStatus(text, active = false) {
  statusLabel.textContent = text;
  statusDot.classList.toggle('live', active);
}

function base64FromBytes(bytes) {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function resampleTo16k(floatSamples, inputRate) {
  const ratio = inputRate / 16000;
  const outputLength = Math.floor(floatSamples.length / ratio);
  const pcm = new Uint8Array(outputLength * 2);
  const view = new DataView(pcm.buffer);
  for (let i = 0; i < outputLength; i++) {
    const position = i * ratio;
    const left = Math.floor(position);
    const fraction = position - left;
    const a = floatSamples[left] || 0;
    const b = floatSamples[Math.min(left + 1, floatSamples.length - 1)] || 0;
    const sample = Math.max(-1, Math.min(1, a + (b - a) * fraction));
    view.setInt16(i * 2, sample < 0 ? sample * 32768 : sample * 32767, true);
  }
  return pcm;
}

function playPcm24k(base64) {
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  const samples = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
  const audio = audioContext.createBuffer(1, samples.length, 24000);
  const channel = audio.getChannelData(0);
  for (let i = 0; i < samples.length; i++) channel[i] = samples[i] / 32768;
  const source = audioContext.createBufferSource();
  source.buffer = audio;
  source.connect(audioContext.destination);
  const startAt = Math.max(audioContext.currentTime + 0.04, playbackAt);
  source.start(startAt);
  playbackAt = startAt + audio.duration;
}

function cleanup() {
  processor?.disconnect();
  muted?.disconnect();
  microphone?.getTracks().forEach((track) => track.stop());
  if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
  socket = undefined;
  processor = undefined;
  muted = undefined;
  microphone = undefined;
  audioContext?.close();
  audioContext = undefined;
  playbackAt = 0;
  startButton.disabled = false;
  stopButton.disabled = true;
  statusDot.classList.remove('live');
}

async function start() {
  errorBox.hidden = true;
  heard.hidden = true;
  startButton.disabled = true;
  setStatus('Connecting…');
  try {
    microphone = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    audioContext = new AudioContext();
    await audioContext.resume();
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    socket = new WebSocket(`${protocol}//${location.host}/browser`);

    socket.addEventListener('open', () => socket.send(JSON.stringify({ type: 'start' })));
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.type === 'ready') {
        setStatus('Listening — speak Georgian', true);
        hint.textContent = 'Speak naturally. Pause when you are finished and the assistant will answer aloud.';
        stopButton.disabled = false;
        const source = audioContext.createMediaStreamSource(microphone);
        processor = audioContext.createScriptProcessor(4096, 1, 1);
        muted = audioContext.createGain();
        muted.gain.value = 0;
        processor.onaudioprocess = (audioEvent) => {
          if (socket?.readyState !== WebSocket.OPEN) return;
          const pcm = resampleTo16k(audioEvent.inputBuffer.getChannelData(0), audioContext.sampleRate);
          socket.send(JSON.stringify({ type: 'audio', data: base64FromBytes(pcm) }));
        };
        source.connect(processor);
        processor.connect(muted);
        muted.connect(audioContext.destination);
      } else if (message.type === 'audio') {
        playPcm24k(message.data);
      } else if (message.type === 'transcript') {
        heard.textContent = `Gemini heard: ${message.text}`;
        heard.hidden = false;
      } else if (message.type === 'interrupted') {
        playbackAt = audioContext.currentTime;
      } else if (message.type === 'error') {
        errorBox.textContent = message.message;
        errorBox.hidden = false;
        setStatus('Could not start the voice service');
        cleanup();
      }
    });
    socket.addEventListener('close', () => {
      if (startButton.disabled) {
        setStatus('Disconnected');
        cleanup();
      }
    });
    socket.addEventListener('error', () => {
      errorBox.textContent = 'Could not connect. Make sure the server is running, then try again.';
      errorBox.hidden = false;
      cleanup();
    });
    socket.addEventListener('messageerror', () => {
      errorBox.textContent = 'Received an unreadable response from the voice service.';
      errorBox.hidden = false;
      cleanup();
    });
  } catch (error) {
    errorBox.textContent = error.message.includes('Permission') || error.name === 'NotAllowedError'
      ? 'Microphone access was blocked. Allow microphone access in your browser and try again.'
      : error.message;
    errorBox.hidden = false;
    setStatus('Ready when you are');
    cleanup();
  }
}

startButton.addEventListener('click', start);
stopButton.addEventListener('click', () => {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'stop' }));
  setStatus('Conversation ended');
  cleanup();
});
