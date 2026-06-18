"""
Захват системного аудио через WASAPI loopback (Windows).
Использует sounddevice для захвата звука, который слышит пользователь
(системный звук, браузер, Teams, любые приложения).

Аудио-чанки складываются в потокобезопасную queue.Queue (из C-потока PortAudio),
откуда их забирает asyncio-корутина audio_bridge() в main.py.
"""

import threading
from collections import deque
from dataclasses import dataclass
from queue import Queue, Full, Empty

import numpy as np
import sounddevice as sd


@dataclass
class AudioDevice:
    """Информация об аудио-устройстве."""
    index: int
    name: str
    sample_rate: int
    channels: int
    is_loopback: bool


# Целевые параметры аудио для Gemini Live Translate API
TARGET_SAMPLE_RATE = 16000
TARGET_CHANNELS = 1
TARGET_DTYPE = np.int16
CHUNK_DURATION_MS = 100  # 100ms чанки как требует Gemini
QUEUE_MAXSIZE = 500


SYSTEM_AUDIO_KEYWORDS = [
    "[Loopback]",   # WASAPI loopback (Windows 10/11)
    "Stereo Mix",   # Realtek Stereo Mix (традиционный способ)
    "Wave Out",     # Альтернативное название
    "What U Hear",  # Sound Blaster
    "Mix",          # Общее (часть названий микшеров)
]


def _is_system_audio_device(name: str) -> bool:
    """Проверяет, является ли устройство захватом системного звука."""
    name_lower = name.lower()
    for keyword in SYSTEM_AUDIO_KEYWORDS:
        if keyword.lower() in name_lower:
            return True
    return False


def list_loopback_devices() -> list[AudioDevice]:
    """
    Возвращает список устройств для захвата системного звука:
    WASAPI loopback, Stereo Mix, Wave Out, What U Hear и т.д.
    """
    devices = []
    for idx, dev in enumerate(sd.query_devices()):
        if dev["max_input_channels"] > 0 and _is_system_audio_device(dev.get("name", "")):
            devices.append(AudioDevice(
                index=idx,
                name=dev["name"],
                sample_rate=int(dev["default_samplerate"]),
                channels=dev["max_input_channels"],
                is_loopback="[Loopback]" in dev.get("name", ""),
            ))
    return devices


def list_all_input_devices() -> list[AudioDevice]:
    """Возвращает все устройства ввода (включая loopback и Stereo Mix)."""
    devices = []
    for idx, dev in enumerate(sd.query_devices()):
        if dev["max_input_channels"] > 0:
            name = dev.get("name", "")
            devices.append(AudioDevice(
                index=idx,
                name=name,
                sample_rate=int(dev["default_samplerate"]),
                channels=dev["max_input_channels"],
                is_loopback=_is_system_audio_device(name),
            ))
    return devices


class SystemAudioCapture:
    """
    Захватывает системный аудио-поток через WASAPI loopback.
    Работает в отдельном потоке, отдаёт аудио-чанки через потокобезопасную Queue.
    """

    def __init__(
        self,
        device_index: int | None = None,
        sample_rate: int = TARGET_SAMPLE_RATE,
        channels: int = TARGET_CHANNELS,
        chunk_duration_ms: int = CHUNK_DURATION_MS,
        device_sample_rate: int | None = None,
    ):
        self.device_index = device_index
        self.target_sample_rate = sample_rate
        self.target_channels = channels
        self.chunk_duration_ms = chunk_duration_ms
        self.device_sample_rate = device_sample_rate

        self._stream: sd.InputStream | None = None
        self._running = False
        self._thread: threading.Thread | None = None

        # Потокобезопасная очередь (queue.Queue, не asyncio.Queue)
        # Используется из C-потока PortAudio (callback) и из asyncio-корутины (audio_bridge)
        self._queue: Queue = Queue(maxsize=QUEUE_MAXSIZE)

        # Размер чанка в сэмплах на целевом sample rate
        self._chunk_size = int(sample_rate * chunk_duration_ms / 1000)

    @property
    def queue(self) -> Queue:
        """Потокобезопасная очередь с аудио-чанками (bytes)."""
        return self._queue

    @property
    def is_running(self) -> bool:
        return self._running

    def start(self):
        """Запускает захват аудио в фоновом потоке (синхронный метод)."""
        if self._running:
            return

        # Автовыбор устройства:
        # 1. WASAPI loopback (Windows 10/11)
        # 2. Stereo Mix / Wave Out / What U Hear
        # 3. Устройство ввода по умолчанию (с предупреждением)
        if self.device_index is None:
            system_devices = list_loopback_devices()
            if system_devices:
                dev = system_devices[0]
                self.device_index = dev.index
                self.device_sample_rate = dev.sample_rate
                dev_type = "WASAPI loopback" if dev.is_loopback else "системный микшер"
                print(f"[AudioCapture] Выбран {dev_type}: {dev.name} (idx={dev.index}, sr={dev.sample_rate})")
            else:
                default_input = sd.default.device[0]
                if default_input is not None and default_input >= 0:
                    self.device_index = default_input
                    dev_info = sd.query_devices(default_input)
                    self.device_sample_rate = int(dev_info["default_samplerate"])
                    print(f"[AudioCapture] Устройство системного звука не найдено.")
                    print(f"[AudioCapture] Использую устройство ввода по умолчанию: {dev_info['name']} (idx={self.device_index})")
                    print("[AudioCapture] [!] Это микрофон, а не системный звук!")
                    print("[AudioCapture] [!] Для перевода митингов включите Stereo Mix (Панель управления -> Звук -> Запись)")
                    print("[AudioCapture] [!] Или установите VB-Cable (https://vb-audio.com/Cable/)")
                else:
                    raise RuntimeError(
                        "Не найдено устройств для захвата системного звука и нет устройства ввода по умолчанию.\n"
                        "Включите Stereo Mix (Панель управления → Звук → Запись → ПКМ → Показать отключённые устройства)\n"
                        "или установите VB-Cable (https://vb-audio.com/Cable/)"
                    )

        if self.device_sample_rate is None:
            dev_info = sd.query_devices(self.device_index)
            self.device_sample_rate = int(dev_info["default_samplerate"])

        print(f"[AudioCapture] Запуск: device={self.device_index}, "
              f"device_sr={self.device_sample_rate}, target_sr={self.target_sample_rate}, "
              f"chunk={self.chunk_duration_ms}ms")

        self._running = True
        self._thread = threading.Thread(target=self._capture_loop, daemon=True)
        self._thread.start()

    def stop(self):
        """Останавливает захват аудио."""
        self._running = False
        if self._stream:
            self._stream.stop()
            self._stream.close()
            self._stream = None
        if self._thread:
            self._thread.join(timeout=2)
            self._thread = None
        # Очищаем очередь
        while not self._queue.empty():
            try:
                self._queue.get_nowait()
            except Empty:
                break
        print("[AudioCapture] Остановлен.")

    def _audio_callback(self, indata: np.ndarray, frames: int, time_info, status):
        """
        Callback из sounddevice — вызывается из C-потока PortAudio.
        ВАЖНО: этот метод выполняется в real-time аудио-потоке.
        Никаких тяжёлых операций, аллокаций, блокировок!
        """
        if status:
            # Не печатаем здесь — это real-time поток
            pass

        # Приводим к моно (усредняем каналы)
        if indata.shape[1] > 1:
            mono = indata.mean(axis=1).astype(TARGET_DTYPE)
        else:
            mono = indata.flatten().astype(TARGET_DTYPE)

        # Ресэмплинг если нужно
        if self.device_sample_rate != self.target_sample_rate:
            duration = len(mono) / self.device_sample_rate
            target_len = int(duration * self.target_sample_rate)
            old_indices = np.arange(len(mono))
            new_indices = np.linspace(0, len(mono) - 1, target_len)
            mono = np.interp(new_indices, old_indices, mono).astype(TARGET_DTYPE)

        # Кладём в потокобезопасную очередь
        try:
            self._queue.put_nowait(mono.tobytes())
        except Full:
            # Очередь переполнена — удаляем старый чанк и кладём новый
            try:
                self._queue.get_nowait()
                self._queue.put_nowait(mono.tobytes())
            except (Empty, Full):
                pass

    def _capture_loop(self):
        """Фоновый поток: открывает stream и ждёт."""
        try:
            self._stream = sd.InputStream(
                device=self.device_index,
                channels=2,  # WASAPI loopback всегда стерео
                samplerate=self.device_sample_rate,
                dtype=TARGET_DTYPE,
                blocksize=int(self.device_sample_rate * self.chunk_duration_ms / 1000),
                callback=self._audio_callback,
            )
            self._stream.start()
            while self._running:
                sd.sleep(100)
        except Exception as e:
            print(f"[AudioCapture] Ошибка захвата: {e}")
            self._running = False
        finally:
            if self._stream:
                self._stream.stop()
                self._stream.close()
