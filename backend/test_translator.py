"""
Автономный тест синхронного перевода.
Генерирует тестовую английскую речь через Windows TTS (SAPI),
отправляет аудио в Gemini Live Translate, выводит перевод в консоль.

Запуск:
    python test_translator.py
"""

import asyncio
import sys
import os
from pathlib import Path

# Загружаем .env
from dotenv import load_dotenv
load_dotenv(Path(__file__).parent / ".env")

import numpy as np
import sounddevice as sd
from gemini_translator import GeminiTranslator


SAMPLE_RATE = 16000
CHUNK_MS = 100  # 100ms chunks
CHUNK_SIZE = int(SAMPLE_RATE * CHUNK_MS / 1000)


def generate_test_audio():
    """
    Генерирует тестовое аудио через Windows SAPI TTS.
    Записывает синтезированную речь в микрофон...

    Альтернатива: генерируем речь через PowerShell и записываем.
    """
    import subprocess
    import tempfile
    import wave

    text = (
        "Hello. This is a test of the real time translation system. "
        "We are testing English to Russian translation. "
        "The weather is nice today and the meeting will start soon. "
        "Please make sure everyone has the agenda."
    )

    print(f"[Test] Generating TTS audio: \"{text[:60]}...\"")

    # Используем PowerShell + .NET SpeechSynthesizer для генерации WAV
    ps_script = f'''
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$synth.SelectVoice('Microsoft Zira Desktop')
$synth.Rate = 0
$synth.Volume = 100
$synth.SetOutputToWaveFile('{tempfile.gettempdir()}\\tts_test.wav')
$synth.Speak('{text}')
$synth.Dispose()
'''

    result = subprocess.run(
        ["powershell", "-Command", ps_script],
        capture_output=True, text=True, timeout=30
    )

    wav_path = os.path.join(tempfile.gettempdir(), "tts_test.wav")
    if not os.path.exists(wav_path):
        print(f"[Test] TTS failed: {result.stderr}")
        return None

    # Читаем WAV и конвертируем в 16kHz mono PCM
    with wave.open(wav_path, 'rb') as wf:
        wav_sr = wf.getframerate()
        wav_ch = wf.getnchannels()
        raw = wf.readframes(wf.getnframes())
        audio = np.frombuffer(raw, dtype=np.int16)
        if wav_ch > 1:
            audio = audio.reshape(-1, wav_ch).mean(axis=1).astype(np.int16)

    # Ресемплинг в 16kHz если нужно
    if wav_sr != SAMPLE_RATE:
        duration = len(audio) / wav_sr
        target_len = int(duration * SAMPLE_RATE)
        old_idx = np.arange(len(audio))
        new_idx = np.linspace(0, len(audio) - 1, target_len)
        audio = np.interp(new_idx, old_idx, audio).astype(np.int16)

    # Убираем WAV
    os.remove(wav_path)

    print(f"[Test] Generated {len(audio)/SAMPLE_RATE:.1f}s of test audio")
    return audio


async def test_translator():
    """Тест: подаём аудио -> смотрим перевод."""
    print("=" * 60)
    print("  Meeting Translator — Autonomous Test")
    print("=" * 60)

    # Генерируем тестовое аудио
    audio = generate_test_audio()
    if audio is None:
        print("[Test] Could not generate audio. Trying silent test...")
        # Создаём аудио с тишиной (для проверки соединения)
        audio = np.zeros(SAMPLE_RATE * 3, dtype=np.int16)

    # Запускаем транслятор
    translator = GeminiTranslator(target_language="ru")
    await translator.start()

    # Подаём аудио чанками
    total_chunks = len(audio) // CHUNK_SIZE
    print(f"[Test] Sending {total_chunks} audio chunks...")

    send_task = asyncio.create_task(send_audio(translator, audio))
    receive_task = asyncio.create_task(receive_results_coro(translator))

    await send_task
    # Ждём ещё немного для получения оставшихся переводов
    await asyncio.sleep(5)
    receive_task.cancel()

    # Статистика
    print(f"\n[Test] Results received: {len(translations)}")
    for i, t in enumerate(translations):
        if hasattr(t, 'input_text'):
            print(f"\n  [{i+1}] EN: {t.input_text}")
            print(f"      RU: {t.output_text}")

    await translator.stop()


translations = []


async def send_audio(translator, audio):
    """Отправляет аудио чанками с реальной скоростью (100ms per chunk)."""
    for i in range(0, len(audio), CHUNK_SIZE):
        chunk = audio[i:i+CHUNK_SIZE]
        if len(chunk) < CHUNK_SIZE:
            chunk = np.pad(chunk, (0, CHUNK_SIZE - len(chunk)))
        await translator.send_audio_chunk(chunk.tobytes())
        await asyncio.sleep(0.1)  # Реальное время
    print(f"[Test] All audio sent.")


async def receive_results_coro(translator):
    """Принимает и выводит переводы."""
    global translations
    while True:
        try:
            result = await asyncio.wait_for(
                translator.result_queue.get(), timeout=1.0
            )
            translations.append(result)
            if result.input_text:
                print(f"\n[EN] {result.input_text}")
            if result.output_text:
                print(f"[RU] {result.output_text}")
        except asyncio.TimeoutError:
            continue
        except asyncio.CancelledError:
            break


if __name__ == "__main__":
    asyncio.run(test_translator())
