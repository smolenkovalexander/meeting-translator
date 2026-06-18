/**
 * AudioWorklet processor — захват PCM 16kHz Int16.
 * Работает в выделенном audio-потоке браузера (не main thread).
 * Задержка: 128 сэмплов = 8ms при 16kHz.
 */
class CaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0] || input[0].length === 0) {
      return true; // keep alive
    }

    const channelData = input[0]; // Float32Array, [-1, 1], 128 samples

    // Float32 -> Int16 PCM
    const pcm16 = new Int16Array(channelData.length);
    for (let i = 0; i < channelData.length; i++) {
      const s = Math.max(-1, Math.min(1, channelData[i]));
      pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
    }

    // Send to main thread via MessagePort
    this.port.postMessage(pcm16.buffer, [pcm16.buffer]);

    return true; // keep processor alive
  }
}

registerProcessor('capture-processor', CaptureProcessor);
