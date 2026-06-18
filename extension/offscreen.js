/**
 * Offscreen — захват аудио + WebSocket к бэкенду.
 * Переводы отправляет в background (у него есть chrome.scripting).
 */
const SAMPLE_RATE = 16000;
let mediaStream = null;
let audioContext = null;
let workletNode = null;
let ws = null;

function oslog(msg) {
  console.log('[Offscreen]', msg);
  chrome.runtime.sendMessage({ type: 'OFFSCREEN_LOG', text: msg }).catch(() => {});
}

// При загрузке запрашиваем конфиг у background
oslog('Loaded');
chrome.runtime.sendMessage({ type: 'OFFSCREEN_READY' }, (resp) => {
  if (!resp || !resp.streamId) {
    oslog('ERROR: No config');
    return;
  }
  oslog('Got config, tab=' + resp.tabId);
  startCapture(resp.streamId, resp.backendUrl, resp.tabId);
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'STOP_CAPTURE') { stopCapture(); sendResponse({ ok: true }); }
});

function stopCapture() {
  if (workletNode) { try { workletNode.disconnect(); } catch(e){} }
  if (audioContext) { try { audioContext.close(); } catch(e){} }
  if (mediaStream) { mediaStream.getTracks().forEach(t => { try { t.stop(); } catch(e){} }); }
  if (ws) { try { ws.close(); } catch(e){} }
  workletNode = null; audioContext = null; mediaStream = null; ws = null;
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

  // Start backend translator
  try {
    const r = await fetch(backendUrl + '/api/start-browser', { method: 'POST' });
    const d = await r.json();
    if (d.status !== 'ok') throw new Error(d.message);
  } catch(e) { oslog('ERROR Backend: ' + e.message); stopCapture(); return; }

  // WebSocket
  try { await connectWS(backendUrl); } catch(e) { oslog('ERROR WebSocket: ' + e.message); stopCapture(); return; }

  // AudioWorklet
  audioContext = new AudioContext({ sampleRate: SAMPLE_RATE });
  await audioContext.audioWorklet.addModule(chrome.runtime.getURL('audio-processor.js'));
  const source = audioContext.createMediaStreamSource(mediaStream);
  workletNode = new AudioWorkletNode(audioContext, 'capture-processor');
  workletNode.port.onmessage = (event) => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(event.data);
  };
  source.connect(workletNode);
  source.connect(audioContext.destination);
  oslog('Running');
}

function connectWS(backendUrl) {
  return new Promise((resolve, reject) => {
    const url = backendUrl.replace('http://','ws://').replace('https://','wss://') + '/ws';
    ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => { oslog('WS open'); resolve(); };
    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (!data.ru_text && !data.en_text) return;
        // Отправляем перевод в background (у него есть chrome.scripting)
        chrome.runtime.sendMessage({
          type: 'TRANSLATION',
          ru: data.ru_text || '',
          en: data.en_text || '',
          timestamp: data.timestamp || 0
        }).catch(() => {});
      } catch(e) {}
    };
    ws.onerror = () => reject(new Error('WS error'));
    ws.onclose = () => oslog('WS closed');
    setTimeout(() => reject(new Error('WS timeout')), 5000);
  });
}
