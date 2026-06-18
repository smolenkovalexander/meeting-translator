const startBtn = document.getElementById('startBtn');
const stopBtn = document.getElementById('stopBtn');
const statusDot = document.getElementById('statusDot');
const statusText = document.getElementById('statusText');
const stepText = document.getElementById('stepText');
const progressBar = document.getElementById('progressBar');
const progressFill = document.getElementById('progressFill');
const logArea = document.getElementById('logArea');
const hintText = document.getElementById('hintText');

let pollTimer = null;
let lastLogCount = 0;

function log(msg) {
  logArea.style.display = 'block';
  const line = document.createElement('div');
  line.textContent = msg;
  logArea.appendChild(line);
  logArea.scrollTop = logArea.scrollHeight;
}

function setStep(text, pct) {
  stepText.style.display = 'block';
  stepText.textContent = text;
  if (pct >= 0) {
    progressBar.style.display = 'block';
    progressFill.style.width = pct + '%';
  }
}

function hideProgress() {
  stepText.style.display = 'none';
  progressBar.style.display = 'none';
}

function setStatus(state) {
  switch (state) {
    case 'starting':
      statusDot.className = 'dot wait';
      statusText.textContent = 'Starting server...';
      startBtn.disabled = true;
      stopBtn.disabled = true;
      hintText.textContent = 'Python server + Gemini connecting';
      break;
    case 'running':
      statusDot.className = 'dot on';
      statusText.textContent = 'Translating...';
      startBtn.disabled = true;
      stopBtn.disabled = false;
      hintText.textContent = 'Overlay on page';
      break;
    case 'idle':
      statusDot.className = 'dot off';
      statusText.textContent = 'Ready';
      startBtn.disabled = false;
      stopBtn.disabled = true;
      hintText.textContent = 'Auto-starts Python server + translation';
      hideProgress();
      break;
    case 'error':
      statusDot.className = 'dot off';
      statusText.textContent = 'Error';
      startBtn.disabled = false;
      stopBtn.disabled = true;
      hideProgress();
      break;
  }
}

// ---------------------------------------------------------------------------
// Poll for logs & status
// ---------------------------------------------------------------------------
function startPolling() {
  if (pollTimer) return;
  pollTimer = setInterval(() => {
    chrome.runtime.sendMessage({ type: 'STATUS' }, (resp) => {
      if (!resp) return;
      // New logs
      if (resp.logs && resp.logs.length > lastLogCount) {
        for (let i = lastLogCount; i < resp.logs.length; i++) log(resp.logs[i]);
        lastLogCount = resp.logs.length;
      }
      // Status updates
      if (resp.serverStarting) {
        setStatus('starting');
        setStep('Launching Python server...', 30);
      } else if (resp.running) {
        setStatus('running');
        hideProgress();
      }
    });
  }, 1500);
}

// Check on open
chrome.runtime.sendMessage({ type: 'STATUS' }, (resp) => {
  if (resp) {
    if (resp.running) setStatus('running');
    if (resp.logs?.length) {
      resp.logs.forEach(l => log(l));
      lastLogCount = resp.logs.length;
    }
  }
});
startPolling();

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
startBtn.addEventListener('click', async () => {
  lastLogCount = 0;
  logArea.innerHTML = '';
  logArea.style.display = 'block';
  setStatus('starting');
  setStep('Checking server...', 10);
  log('Starting...');

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) { log('ERROR: No active tab'); setStatus('error'); return; }
    log('Tab: ' + (tab.url || '').substring(0, 60));

    // Progress updates via native host messages
    // The background will send progress through STATUS logs
    setStep('Launching Python server...', 25);

    chrome.runtime.sendMessage({ type: 'START', tabId: tab.id }, (resp) => {
      if (resp && resp.ok) {
        log('Capture started');
        setStatus('running');
        hideProgress();
      } else {
        log('FAILED: ' + (resp?.error || 'unknown'));
        setStatus('error');
        setStep('Error: ' + (resp?.error || 'Server start failed').substring(0, 50), -1);
        // Show install hint
        if (resp?.error?.includes('native_host')) {
          log('---');
          log('Run: native_host\\install.bat');
        }
      }
    });
  } catch (e) {
    log('ERROR: ' + e.message);
    setStatus('error');
  }
});

// ---------------------------------------------------------------------------
// Stop
// ---------------------------------------------------------------------------
stopBtn.addEventListener('click', () => {
  log('Stopping...');
  stopBtn.disabled = true;
  chrome.runtime.sendMessage({ type: 'STOP' }, () => {
    setStatus('idle');
    log('Stopped');
  });
});
