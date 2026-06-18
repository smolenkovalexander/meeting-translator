/**
 * Offscreen — захват аудио + WebSocket + голосовой вывод.
 */
const CAPTURE_RATE = 16000;
const VOICE_RATE = 24000;  // Gemini outputs 24kHz
let mediaStream = null;
let audioContext = null;
let workletNode = null;
let voiceGain = null;  // GainNode for translated voice
let origGain = null;   // GainNode for original audio pass-through
let ws = null;
let voiceEnabled = false;  // Toggle state

function oslog(msg) {
  console.log('[Offscreen]', msg);
  chrome.runtime.sendMessage({ type: 'OFFSCREEN_LOG', text: msg }).catch(() => {});
}

oslog('Loaded');
chrome.runtime.sendMessage({ type: 'OFFSCREEN_READY' }, (resp) => {
  if (!resp || !resp.streamId) { oslog('ERROR: No config'); return; }
  oslog('Got config, tab=' + resp.tabId);
  startCapture(resp.streamId, resp.backendUrl, resp.tabId);
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'STOP_CAPTURE') { stopCapture(); sendResponse({ ok: true }); }
  if (msg.type === 'VOICE_TOGGLE') {
    voiceEnabled = msg.enable;
    oslog('Voice: ' + (voiceEnabled ? 'ON' : 'OFF'));
    sendResponse({ ok: true });
  }
  if (msg.type === 'VOLUME') {
    if (msg.target === 'orig' && origGain) {
      origGain.gain.value = Math.max(0, Math.min(2, msg.level));
    }
    if (msg.target === 'voice' && voiceGain) {
      voiceGain.gain.value = Math.max(0, Math.min(2, msg.level));
    }
    sendResponse({ ok: true });
  }
});

function stopCapture() {
  if (workletNode) { try { workletNode.disconnect(); } catch(e){} }
  if (origGain) { try { origGain.disconnect(); } catch(e){} }
  if (voiceGain) { try { voiceGain.disconnect(); } catch(e){} }
  if (audioContext) { try { audioContext.close(); } catch(e){} }
  if (mediaStream) { mediaStream.getTracks().forEach(t => { try { t.stop(); } catch(e){} }); }
  if (ws) { try { ws.close(); } catch(e){} }
  workletNode = null; origGain = null; voiceGain = null; audioContext = null; mediaStream = null; ws = null;
  voiceEnabled = false;
  fetch('http://localhost:8000/api/stop', { method: 'POST' }).catch(() => {});
  oslog('Stopped');
}

async function startCapture(streamId, backendUrl, tabId) {
  await stopCapture();
  await new Promise(r => setTimeout(r, 300));
  oslog('Tab: ' + tabId);

  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
      video: false
    });
  } catch(e) { oslog('ERROR getUserMedia: ' + e.message); return; }
  oslog('Audio: ' + (mediaStream.getAudioTracks()[0]?.label || 'unknown'));

  try {
    const r = await fetch(backendUrl + '/api/start-browser', { method: 'POST' });
    const d = await r.json();
    if (d.status !== 'ok') throw new Error(d.message);
  } catch(e) { oslog('ERROR Backend: ' + e.message); stopCapture(); return; }

  try { await connectWS(backendUrl); } catch(e) { oslog('ERROR WebSocket: ' + e.message); stopCapture(); return; }

  // AudioContext at capture rate (16kHz) for both capture and voice output
  audioContext = new AudioContext({ sampleRate: CAPTURE_RATE });

  // Tab audio capture chain
  await audioContext.audioWorklet.addModule(chrome.runtime.getURL('audio-processor.js'));
  const source = audioContext.createMediaStreamSource(mediaStream);
  workletNode = new AudioWorkletNode(audioContext, 'capture-processor');
  workletNode.port.onmessage = (event) => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(event.data);
  };
  source.connect(workletNode);

  // Original audio gain (pass-through with volume control)
  origGain = audioContext.createGain();
  origGain.gain.value = 1.0;
  origGain.connect(audioContext.destination);
  source.connect(origGain);

  // Voice gain node (for translated voice, mixed into output)
  voiceGain = audioContext.createGain();
  voiceGain.gain.value = 1.2;
  voiceGain.connect(audioContext.destination);

  oslog('Running');
}

function connectWS(backendUrl) {
  return new Promise((resolve, reject) => {
    const url = backendUrl.replace('http://','ws://').replace('https://','wss://') + '/ws';
    ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    var textBuffer = '';  // Accumulate partial text frames

    ws.onopen = () => { oslog('WS open'); resolve(); };

    ws.onmessage = (event) => {
      // Binary = PCM audio from Gemini TTS (24kHz Int16)
      if (event.data instanceof ArrayBuffer) {
        if (!voiceEnabled) return;
        if (!audioContext || audioContext.state === 'closed') return;
        try {
          playVoicePCM(event.data);
        } catch(e) { /* ignore */ }
        return;
      }
      if (event.data instanceof Blob) {
        // Some WebSocket impls use Blob for binary
        if (!voiceEnabled || !audioContext) return;
        var reader = new FileReader();
        reader.onload = function() { try { playVoicePCM(reader.result); } catch(e) {} };
        reader.readAsArrayBuffer(event.data);
        return;
      }

      // Text = JSON translation data
      try {
        var data = JSON.parse(event.data);
        if (data.ru_text || data.en_text) {
          chrome.runtime.sendMessage({
            type: 'TRANSLATION',
            ru: data.ru_text || '',
            en: data.en_text || '',
            timestamp: data.timestamp || 0
          }).catch(() => {});
        }
      } catch(e) {}
    };

    ws.onerror = () => reject(new Error('WS error'));
    ws.onclose = () => oslog('WS closed');
    setTimeout(() => reject(new Error('WS timeout')), 5000);
  });
}

// ---------------------------------------------------------------------------
// Voice playback: 24kHz Int16 PCM -> resample -> AudioBuffer -> output
// ---------------------------------------------------------------------------
var _voiceChunkCount = 0;
var _activeSources = [];  // prevent GC

function playVoicePCM(arrayBuffer) {
  if (!audioContext || audioContext.state === 'closed') return;

  _voiceChunkCount++;
  if (_voiceChunkCount <= 3) oslog('Voice chunk #' + _voiceChunkCount + ': ' + arrayBuffer.byteLength + ' bytes');

  var pcm24k = new Int16Array(arrayBuffer);
  var srcLen = pcm24k.length;
  var dstLen = Math.round(srcLen * CAPTURE_RATE / VOICE_RATE);
  if (dstLen < 1) return;

  var pcm16k = new Float32Array(dstLen);
  for (var i = 0; i < dstLen; i++) {
    var srcIdx = i * VOICE_RATE / CAPTURE_RATE;
    var srcFloor = Math.floor(srcIdx);
    var srcCeil = Math.min(srcFloor + 1, srcLen - 1);
    var frac = srcIdx - srcFloor;
    pcm16k[i] = ((1 - frac) * (pcm24k[srcFloor] || 0) + frac * (pcm24k[srcCeil] || 0)) / 32768;
  }

  try {
    var buf = audioContext.createBuffer(1, dstLen, CAPTURE_RATE);
    buf.getChannelData(0).set(pcm16k);
    var src = audioContext.createBufferSource();
    src.buffer = buf;
    src.connect(voiceGain);
    src.onended = function() {
      var idx = _activeSources.indexOf(src);
      if (idx >= 0) _activeSources.splice(idx, 1);
    };
    _activeSources.push(src);
    src.start();
    while (_activeSources.length > 10) {
      try { _activeSources[0].stop(); } catch(e) {}
      _activeSources.shift();
    }
  } catch(e) {
    if (_voiceChunkCount <= 3) oslog('Voice play error: ' + e.message);
  }
}
