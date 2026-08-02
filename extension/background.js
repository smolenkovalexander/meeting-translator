/**
 * Service Worker — запуск сервера через Native Messaging, захват аудио, оверлей.
 */
const BACKEND_URL = 'http://localhost:8000';
const STORAGE_KEY = 'captureConfig';
const HOST_NAME = 'com.meetingtranslator.native_host';
const logs = [];
let activeTabId = null;
let overlayInjected = false;
let serverStarting = false;
let videoSyncActive = false;
let videoDelayMs = 2000;  // target delay, updated from actual translation latency

function addLog(msg) {
  logs.push(msg);
  if (logs.length > 100) logs.shift();
  console.log('[BG]', msg);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  switch (msg.type) {
    case 'START':
      startCapture(msg.tabId).then(() => sendResponse({ ok: true })).catch(e => {
        addLog('FAIL: ' + e.message);
        sendResponse({ ok: false, error: e.message });
      });
      return true;

    case 'STOP':
      stopCapture().then(() => sendResponse({ ok: true }));
      return true;

    case 'STATUS':
      chrome.storage.session.get(STORAGE_KEY, (data) => {
        sendResponse({
          running: !!data[STORAGE_KEY],
          serverStarting,
          logs: [...logs]
        });
      });
      return true;

    case 'OFFSCREEN_READY':
      chrome.storage.session.get(STORAGE_KEY, (data) => sendResponse(data[STORAGE_KEY] || {}));
      return true;

    case 'TRANSLATION':
      if (activeTabId !== null) injectTranslation(activeTabId, msg.ru, msg.en, msg.timestamp);
      break;

    case 'VIDEO_SYNC':
      toggleVideoSync(msg.enable).then(() => sendResponse({ ok: true }));
      return true;

    case 'VIDEO_SYNC_STATE':
      sendResponse({ active: videoSyncActive, delayMs: videoDelayMs });
      break;

    case 'VOICE_TOGGLE':
      chrome.runtime.sendMessage({ type: 'VOICE_TOGGLE', enable: msg.enable }).catch(() => {});
      sendResponse({ ok: true });
      break;

    case 'VOLUME':
      // Relay volume change to offscreen
      chrome.runtime.sendMessage({ type: 'VOLUME', target: msg.target, level: msg.level }).catch(() => {});
      break;

    case 'OFFSCREEN_LOG':
      addLog('[OS] ' + msg.text);
      break;
  }
});

// ---------------------------------------------------------------------------
// Native Messaging — запуск/остановка Python сервера
// ---------------------------------------------------------------------------
function sendNativeMessage(msg) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendNativeMessage(HOST_NAME, msg, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve(response || {});
      }
    });
  });
}

async function ensureServerRunning() {
  // Check if server already responds
  try {
    const r = await fetch(BACKEND_URL + '/api/status');
    if (r.ok) {
      addLog('Server already running');
      return;
    }
  } catch (e) { /* not running */ }

  serverStarting = true;
  addLog('Starting server...');

  try {
    const result = await sendNativeMessage({ action: 'start' });
    if (result.status === 'ok' || result.status === 'already_running') {
      addLog('Server ready');
      serverStarting = false;
      return;
    }
    throw new Error(result.message || 'Server start failed');
  } catch (e) {
    serverStarting = false;
    // Native messaging blocked by corporate policy — tell user to start manually
    throw new Error(
      'Server is not running. Please start it manually:\n\n' +
      'Run: meeting-translator\\start.bat\n\n' +
      'Then click Start again.');
  }
}

async function stopServer() {
  try {
    await sendNativeMessage({ action: 'stop' });
    addLog('Server stopped');
  } catch (e) {
    // Native messaging may be blocked — server will be stopped manually
    addLog('Note: stop server manually if needed (Ctrl+C in server window)');
  }
}

// ---------------------------------------------------------------------------
// Захват аудио
// ---------------------------------------------------------------------------
async function startCapture(tabId) {
  await stopCapture();
  await new Promise(r => setTimeout(r, 500));

  // Auto-start server if needed
  await ensureServerRunning();

  activeTabId = tabId;
  overlayInjected = false;

  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  const config = { streamId, backendUrl: BACKEND_URL, tabId };
  await chrome.storage.session.set({ [STORAGE_KEY]: config });

  addLog('Creating offscreen...');
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['USER_MEDIA'],
    justification: 'Capture tab audio for translation'
  });
  addLog('Offscreen created');
}

async function stopCapture() {
  chrome.runtime.sendMessage({ type: 'STOP_CAPTURE' }).catch(() => {});
  try { await chrome.offscreen.closeDocument(); } catch (e) {}
  await chrome.storage.session.remove(STORAGE_KEY);

  if (activeTabId !== null) {
    // Disable video sync
    chrome.scripting.executeScript({
      target: { tabId: activeTabId },
      func: disableVideoSync
    }).catch(() => {});
    // Remove overlay
    chrome.scripting.executeScript({
      target: { tabId: activeTabId },
      func: () => { const el = document.getElementById('mt-overlay'); if (el) el.remove(); }
    }).catch(() => {});
    activeTabId = null;
  }
  overlayInjected = false;
  videoSyncActive = false;

  // Also stop server
  await stopServer();
}

// ---------------------------------------------------------------------------
// Инжекция перевода в DOM
// ---------------------------------------------------------------------------
function injectTranslation(tabId, ru, en, timestamp) {
  if (!overlayInjected) {
    chrome.scripting.executeScript({
      target: { tabId },
      func: createOverlay
    }).then(() => {
      overlayInjected = true;
      addLog('Overlay injected');
    }).catch(e => addLog('ERROR Overlay: ' + e.message));
  }
  appendToTab(tabId, ru, en);

  // Update video delay from actual latency
  if (videoSyncActive && timestamp) {
    const measured = Date.now() - timestamp * 1000;  // timestamp is in seconds
    if (measured > 500 && measured < 10000) {
      videoDelayMs = Math.round(measured);
      chrome.scripting.executeScript({
        target: { tabId },
        func: applyVideoDelay,
        args: [videoDelayMs]
      }).catch(() => {});
    }
  }
}

function appendToTab(tabId, ru, en) {
  chrome.scripting.executeScript({
    target: { tabId },
    func: updateOverlayText,
    args: [ru, en]
  }).catch(() => {});
}

// ---------------------------------------------------------------------------
// Video Sync — задержка видео для синхронизации с переводом
// ---------------------------------------------------------------------------
async function toggleVideoSync(enable) {
  if (activeTabId === null) return;

  // Only works on YouTube (video element API)
  const tab = await chrome.tabs.get(activeTabId).catch(() => null);
  const isYouTube = tab && tab.url && (tab.url.includes('youtube.com') || tab.url.includes('youtu.be'));
  if (!isYouTube) {
    addLog('Video sync: only works on YouTube');
    return;
  }

  videoSyncActive = enable;
  if (enable) {
    addLog('Video sync: ON (delay ' + videoDelayMs + 'ms)');
    await chrome.scripting.executeScript({
      target: { tabId: activeTabId },
      func: enableVideoSync,
      args: [videoDelayMs]
    }).catch(e => addLog('Sync error: ' + e.message));
  } else {
    addLog('Video sync: OFF');
    await chrome.scripting.executeScript({
      target: { tabId: activeTabId },
      func: disableVideoSync
    }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Функции для executeScript (выполняются в контексте страницы)
// ---------------------------------------------------------------------------
function enableVideoSync(initialDelayMs) {
  if (window.__mt_sync_timer) { clearInterval(window.__mt_sync_timer); }

  var video = document.querySelector('video');
  if (!video) return;

  window.__mt_sync_target = (initialDelayMs || 2000) / 1000; // seconds
  window.__mt_sync_active = true;

  // Pause briefly to build initial buffer
  var origTime = video.currentTime;
  video.pause();

  var delayInd = document.getElementById('mt-delay');
  if (delayInd) { delayInd.style.display = 'block'; delayInd.textContent = 'Sync...'; }

  setTimeout(function() {
    if (!window.__mt_sync_active) return;
    video.currentTime = origTime; // replay from paused point
    video.playbackRate = 1.0;
    video.play();
    if (delayInd) delayInd.textContent = 'OK ' + (window.__mt_sync_target).toFixed(1) + 's';
    setTimeout(function() { if (delayInd) delayInd.style.display = 'none'; }, 3000);
  }, window.__mt_sync_target * 1000);
}

function disableVideoSync() {
  window.__mt_sync_active = false;
  if (window.__mt_sync_timer) { clearInterval(window.__mt_sync_timer); }
  var video = document.querySelector('video');
  if (video) { video.playbackRate = 1.0; }
  var delayInd = document.getElementById('mt-delay');
  if (delayInd) delayInd.style.display = 'none';
}

function applyVideoDelay(delayMs) {
  if (!window.__mt_sync_active) return;
  window.__mt_sync_target = delayMs / 1000; // ms -> seconds

  var video = document.querySelector('video');
  if (!video || video.paused) return;

  // Re-sync: pause briefly, then resume
  var origTime = video.currentTime;
  video.pause();
  var delayInd = document.getElementById('mt-delay');
  if (delayInd) { delayInd.style.display = 'block'; delayInd.textContent = (delayMs/1000).toFixed(1) + 's'; }

  setTimeout(function() {
    if (!window.__mt_sync_active) return;
    video.currentTime = origTime;
    video.playbackRate = 1.0;
    video.play();
    setTimeout(function() { if (delayInd) delayInd.style.display = 'none'; }, 2000);
  }, window.__mt_sync_target * 1000);
}
function createOverlay() {
  // Clean up stale handlers
  document.onmousemove = null;
  document.onmouseup = null;

  const old = document.getElementById('mt-overlay');
  if (old) old.remove();

  const overlay = document.createElement('div');
  overlay.id = 'mt-overlay';
  overlay.style.cssText = 'position:fixed;top:80px;left:calc(50% - 240px);width:480px;height:140px;background:rgba(0,0,0,0.85);border-radius:8px;z-index:2147483647;font-family:Segoe UI,system-ui,sans-serif;display:flex;flex-direction:column;box-shadow:0 4px 24px rgba(0,0,0,0.5);backdrop-filter:blur(4px);border:1px solid rgba(255,255,255,0.1);min-width:280px;min-height:80px';

  // === HEADER with drag ===
  const header = document.createElement('div');
  header.style.cssText = 'display:flex;align-items:center;gap:6px;padding:4px 8px;cursor:move;background:rgba(255,255,255,0.06);border-radius:8px 8px 0 0;flex-shrink:0;font-size:11px;color:#888;user-select:none';

  const titleSpan = document.createElement('span');
  titleSpan.textContent = 'Translator v2';
  titleSpan.style.cssText = 'flex:1;pointer-events:none';
  header.appendChild(titleSpan);

  // Original volume
  const origDown = document.createElement('button');
  origDown.textContent = 'O-';
  origDown.title = 'Original volume down';
  origDown.style.cssText = 'cursor:pointer;background:rgba(255,255,255,0.1);color:#ffa726;border:1px solid rgba(255,167,38,0.3);border-radius:3px;font-size:9px;padding:1px 4px';
  origDown.addEventListener('click', function(e){ e.stopPropagation(); changeVolume('orig', -0.1); });
  header.appendChild(origDown);
  const origUp = document.createElement('button');
  origUp.textContent = 'O+';
  origUp.title = 'Original volume up';
  origUp.style.cssText = 'cursor:pointer;background:rgba(255,255,255,0.1);color:#ffa726;border:1px solid rgba(255,167,38,0.3);border-radius:3px;font-size:9px;padding:1px 4px';
  origUp.addEventListener('click', function(e){ e.stopPropagation(); changeVolume('orig', 0.1); });
  header.appendChild(origUp);

  // Voice volume
  const voiceDown = document.createElement('button');
  voiceDown.textContent = 'V-';
  voiceDown.title = 'Voice volume down';
  voiceDown.style.cssText = 'cursor:pointer;background:rgba(255,255,255,0.1);color:#ce93d8;border:1px solid rgba(206,147,216,0.3);border-radius:3px;font-size:9px;padding:1px 4px';
  voiceDown.addEventListener('click', function(e){ e.stopPropagation(); changeVolume('voice', -0.1); });
  header.appendChild(voiceDown);
  const voiceUp = document.createElement('button');
  voiceUp.textContent = 'V+';
  voiceUp.title = 'Voice volume up';
  voiceUp.style.cssText = 'cursor:pointer;background:rgba(255,255,255,0.1);color:#ce93d8;border:1px solid rgba(206,147,216,0.3);border-radius:3px;font-size:9px;padding:1px 4px';
  voiceUp.addEventListener('click', function(e){ e.stopPropagation(); changeVolume('voice', 0.1); });
  header.appendChild(voiceUp);

  // A- button
  const fontDown = document.createElement('button');
  fontDown.textContent = 'A-';
  fontDown.title = 'Decrease font';
  fontDown.style.cssText = 'cursor:pointer;background:rgba(255,255,255,0.1);color:#aaa;border:1px solid rgba(255,255,255,0.15);border-radius:3px;font-size:10px;padding:1px 5px';
  fontDown.addEventListener('click', function(e){ e.stopPropagation(); var rl=document.getElementById('mt-ru-line'); if(rl){ var sz=parseInt(rl.style.fontSize)||16; rl.style.fontSize=Math.max(10,sz-2)+'px'; } });
  header.appendChild(fontDown);

  // A+ button
  const fontUp = document.createElement('button');
  fontUp.textContent = 'A+';
  fontUp.title = 'Increase font';
  fontUp.style.cssText = 'cursor:pointer;background:rgba(255,255,255,0.1);color:#aaa;border:1px solid rgba(255,255,255,0.15);border-radius:3px;font-size:10px;padding:1px 5px';
  fontUp.addEventListener('click', function(e){ e.stopPropagation(); var rl=document.getElementById('mt-ru-line'); if(rl){ var sz=parseInt(rl.style.fontSize)||16; rl.style.fontSize=Math.min(36,sz+2)+'px'; } });
  header.appendChild(fontUp);

  // EN toggle
  const enToggle = document.createElement('button');
  enToggle.textContent = 'EN';
  enToggle.title = 'Toggle English';
  enToggle.style.cssText = 'cursor:pointer;background:rgba(255,255,255,0.1);color:#aaa;border:1px solid rgba(255,255,255,0.15);border-radius:3px;font-size:10px;padding:1px 5px';
  var enVisible = false;
  enToggle.addEventListener('click', function(e){ e.stopPropagation(); enVisible=!enVisible; var el=document.getElementById('mt-en-line'); if(el){ if(enVisible){ el.style.maxHeight='60px';el.style.overflow='auto';el.style.padding='2px 10px 6px';enToggle.style.color='#4fc3f7';enToggle.style.borderColor='rgba(79,195,247,0.3)'; }else{ el.style.maxHeight='0';el.style.overflow='hidden';el.style.padding='0 10px';enToggle.style.color='#aaa';enToggle.style.borderColor='rgba(255,255,255,0.15)'; } } });
  header.appendChild(enToggle);

  // Voice toggle button
  const voiceToggle = document.createElement('button');
  voiceToggle.textContent = 'Voice';
  voiceToggle.title = 'Toggle translated voice playback';
  voiceToggle.style.cssText = 'cursor:pointer;background:rgba(255,255,255,0.1);color:#aaa;border:1px solid rgba(255,255,255,0.15);border-radius:3px;font-size:10px;padding:1px 5px';
  var voiceOn = false;
  voiceToggle.addEventListener('click', function(e){
    e.stopPropagation();
    voiceOn = !voiceOn;
    if (voiceOn) {
      voiceToggle.style.color = '#ce93d8';
      voiceToggle.style.borderColor = 'rgba(206,147,216,0.4)';
      voiceToggle.textContent = 'Voice:ON';
    } else {
      voiceToggle.style.color = '#aaa';
      voiceToggle.style.borderColor = 'rgba(255,255,255,0.15)';
      voiceToggle.textContent = 'Voice';
    }
    if (typeof chrome !== 'undefined' && chrome.runtime) {
      chrome.runtime.sendMessage({ type: 'VOICE_TOGGLE', enable: voiceOn });
    }
  });
  header.appendChild(voiceToggle);

  // Sync toggle button (YouTube only)
  var isYouTube = location.hostname.includes('youtube.com') || location.hostname.includes('youtu.be');
  if (isYouTube) {
    const syncToggle = document.createElement('button');
    syncToggle.textContent = 'Sync';
    syncToggle.title = 'Delay video to sync with translation';
    syncToggle.style.cssText = 'cursor:pointer;background:rgba(255,255,255,0.1);color:#aaa;border:1px solid rgba(255,255,255,0.15);border-radius:3px;font-size:10px;padding:1px 5px';
    var syncOn = false;
    syncToggle.addEventListener('click', function(e){
      e.stopPropagation();
      syncOn = !syncOn;
      if (syncOn) {
        syncToggle.style.color = '#ffa726';
        syncToggle.style.borderColor = 'rgba(255,167,38,0.4)';
        syncToggle.textContent = 'Sync:ON';
      } else {
        syncToggle.style.color = '#aaa';
        syncToggle.style.borderColor = 'rgba(255,255,255,0.15)';
        syncToggle.textContent = 'Sync';
      }
      if (typeof chrome !== 'undefined' && chrome.runtime) {
        chrome.runtime.sendMessage({ type: 'VIDEO_SYNC', enable: syncOn });
      }
    });
    header.appendChild(syncToggle);
  }

  // Close button
  const closeBtn = document.createElement('span');
  closeBtn.textContent = '×';
  closeBtn.title = 'Stop translation';
  closeBtn.style.cssText = 'cursor:pointer;color:#ef5350;font-size:18px;line-height:1;padding:0 3px;font-weight:bold';
  closeBtn.addEventListener('click', function(e){ e.stopPropagation(); var ov=document.getElementById('mt-overlay'); if(ov)ov.remove(); if(typeof chrome!=='undefined'&&chrome.runtime)chrome.runtime.sendMessage({type:'STOP'}); });
  header.appendChild(closeBtn);

  // Volume helper — sends message to background -> offscreen
  var _origVol = 1.0;
  var _voiceVol = 1.2;
  function changeVolume(target, delta) {
    if (target === 'orig') { _origVol = Math.max(0, Math.min(2, _origVol + delta)); }
    if (target === 'voice') { _voiceVol = Math.max(0, Math.min(2, _voiceVol + delta)); }
    if (typeof chrome !== 'undefined' && chrome.runtime) {
      chrome.runtime.sendMessage({ type: 'VOLUME', target: target, level: target === 'orig' ? _origVol : _voiceVol });
    }
  }

  // Drag logic
  var dragging=false, dx=0, dy=0;
  header.addEventListener('mousedown', function(e){
    if (e.target.tagName==='BUTTON'||e.target===closeBtn) return;
    dragging=true; dx=e.clientX-overlay.offsetLeft; dy=e.clientY-overlay.offsetTop;
    document.onmousemove = function(e){
      if(!dragging)return;
      overlay.style.left=Math.max(0,Math.min(window.innerWidth-overlay.offsetWidth,e.clientX-dx))+'px';
      overlay.style.top=Math.max(0,Math.min(window.innerHeight-40,e.clientY-dy))+'px';
    };
    document.onmouseup = function(){ dragging=false; document.onmousemove=null; document.onmouseup=null; };
  });

  overlay.appendChild(header);

  // === RU text line ===
  const ruLine = document.createElement('div');
  ruLine.id = 'mt-ru-line';
  ruLine.style.cssText = 'color:#a5d6a7;font-size:16px;line-height:1.45;padding:6px 10px;white-space:pre-wrap;word-wrap:break-word;overflow-y:auto;flex:1';
  ruLine.style.fontSize = '16px';
  overlay.appendChild(ruLine);

  // Delay indicator (hidden until sync active)
  const delayInd = document.createElement('div');
  delayInd.id = 'mt-delay';
  delayInd.style.cssText = 'display:none;position:absolute;top:-20px;right:8px;background:rgba(255,167,38,0.9);color:#000;font-size:10px;padding:1px 6px;border-radius:3px;font-weight:600';
  overlay.appendChild(delayInd);

  // === EN text line (hidden) ===
  const enLine = document.createElement('div');
  enLine.id = 'mt-en-line';
  enLine.style.cssText = 'color:#4fc3f7;font-size:12px;opacity:0.7;padding:0 10px;white-space:pre-wrap;word-wrap:break-word;max-height:0;overflow:hidden;flex-shrink:0';
  overlay.appendChild(enLine);

  // === Resize handle ===
  const resizer = document.createElement('div');
  resizer.style.cssText = 'position:absolute;bottom:0;right:0;width:20px;height:20px;cursor:nwse-resize;z-index:1';
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('width','14');svg.setAttribute('height','14');svg.setAttribute('viewBox','0 0 12 12');
  svg.style.cssText = 'position:absolute;bottom:1px;right:1px;pointer-events:none';
  const path = document.createElementNS('http://www.w3.org/2000/svg','path');
  path.setAttribute('d','M12 0v12H0l12-12z');path.setAttribute('fill','rgba(255,255,255,0.3)');
  svg.appendChild(path);resizer.appendChild(svg);

  var resizing=false, rw=0, rh=0, sx=0, sy=0;
  resizer.addEventListener('mousedown', function(e){
    resizing=true; rw=overlay.offsetWidth; rh=overlay.offsetHeight; sx=e.clientX; sy=e.clientY;
    e.stopPropagation(); e.preventDefault();
    document.onmousemove = function(e){
      if(!resizing)return;
      overlay.style.width=Math.max(280,rw+(e.clientX-sx))+'px';
      overlay.style.height=Math.max(80,rh+(e.clientY-sy))+'px';
    };
    document.onmouseup = function(){ resizing=false; document.onmousemove=null; document.onmouseup=null; };
  });
  overlay.appendChild(resizer);

  document.body.appendChild(overlay);
}

function updateOverlayText(ru, en) {
  const ruLine = document.getElementById('mt-ru-line');
  const enLine = document.getElementById('mt-en-line');
  if (!ruLine) return;
  if (ruLine._buffer === undefined) ruLine._buffer = '';
  if (enLine._buffer === undefined) enLine._buffer = '';
  if (ru) { ruLine._buffer += ru; }
  if (en) { enLine._buffer += en + ' '; }
  ruLine.textContent = ruLine._buffer.replace(/([.!?])\s+/g, '$1\n');
  enLine.textContent = enLine._buffer.replace(/([.!?])\s+/g, '$1\n');
  ruLine.scrollTop = ruLine.scrollHeight;
  if (enLine.style.maxHeight !== '0px') enLine.scrollTop = enLine.scrollHeight;
}
