"""
Клиент Gemini 3.5 Live Translate API.
Устанавливает WebSocket-соединение, отправляет аудио-чанки,
получает транскрипцию ввода (EN) и перевода (RU).
"""

import asyncio
import os
from dataclasses import dataclass

from google import genai
from google.genai import types


@dataclass
class TranslationResult:
    """Результат перевода от Gemini."""
    input_text: str       # Оригинальный текст (английский)
    input_lang: str       # Язык оригинала (обычно "en")
    output_text: str      # Переведённый текст (русский)
    output_lang: str      # Язык перевода (обычно "ru")
    timestamp: float      # Время получения (asyncio loop time)
    audio_data: bytes | None = None  # PCM 24kHz Int16 — синтезированный голос

    def to_dict(self) -> dict:
        return {
            "en_text": self.input_text,
            "en_lang": self.input_lang,
            "ru_text": self.output_text,
            "ru_lang": self.output_lang,
            "timestamp": self.timestamp,
            "has_audio": self.audio_data is not None,
        }


class GeminiTranslator:
    """
    Асинхронный клиент для Gemini Live Translate API.

    Принимает аудио-чанки (16kHz, 16-bit PCM, mono) через очередь,
    отправляет их в Gemini, и кладёт результаты перевода в выходную очередь.

    Использование:
        translator = GeminiTranslator(target_language="ru")
        await translator.start()
        # Кидаем аудио в translator.audio_queue
        # Читаем переводы из translator.result_queue
    """

    def __init__(
        self,
        target_language: str = "ru",
        api_key: str | None = None,
        echo_target_language: bool = True,
    ):
        self.target_language = target_language
        self.api_key = api_key or os.environ.get("GEMINI_API_KEY")
        self.echo_target = echo_target_language

        if not self.api_key:
            raise ValueError(
                "GEMINI_API_KEY не задан. Укажите ключ в .env файле "
                "или через параметр api_key.\n"
                "Получить ключ: https://aistudio.google.com/apikey"
            )

        self._client: genai.Client | None = None
        self._session = None
        self._session_ctx = None
        self._running = False
        self._sent_count = 0

        # Только очередь результатов (аудио идёт напрямую в Gemini)
        self.result_queue: asyncio.Queue = asyncio.Queue(maxsize=200)

        self._receive_task: asyncio.Task | None = None

    async def start(self):
        """Устанавливает соединение с Gemini Live Translate API."""
        if self._running:
            return

        self._client = genai.Client(api_key=self.api_key)

        config = types.LiveConnectConfig(
            response_modalities=["AUDIO"],
            input_audio_transcription=types.AudioTranscriptionConfig(),
            output_audio_transcription=types.AudioTranscriptionConfig(),
            translation_config=types.TranslationConfig(
                target_language_code=self.target_language,
                echo_target_language=self.echo_target,
            ),
        )

        print(f"[Gemini] Connecting to Live Translate API...")
        print(f"[Gemini] Model: gemini-3.5-live-translate-preview | Target: {self.target_language}")

        self._session_ctx = self._client.aio.live.connect(
            model="gemini-3.5-live-translate-preview",
            config=config,
        )
        self._session = await self._session_ctx.__aenter__()
        self._running = True
        self._sent_count = 0
        print("[Gemini] Connected.")

        self._receive_task = asyncio.create_task(self._receive_loop())

    async def stop(self):
        """Закрывает соединение с Gemini."""
        self._running = False

        if self._receive_task:
            self._receive_task.cancel()
            try:
                await self._receive_task
            except asyncio.CancelledError:
                pass
            self._receive_task = None

        if self._session_ctx:
            try:
                await self._session_ctx.__aexit__(None, None, None)
            except Exception:
                pass
            self._session_ctx = None
            self._session = None

        print(f"[Gemini] Disconnected. Sent {self._sent_count} chunks.")

    async def send_audio_chunk(self, chunk: bytes):
        """Отправляет аудио напрямую в Gemini — без промежуточной очереди."""
        if not self._running or not self._session:
            return
        try:
            await self._session.send_realtime_input(
                audio=types.Blob(data=chunk, mime_type="audio/pcm;rate=16000")
            )
            self._sent_count += 1
        except Exception:
            pass  # Игнорируем ошибки отправки чтобы не блокировать WebSocket

    async def _receive_loop(self):
        """Принимает ответы от Gemini и кладёт переводы в result_queue."""
        loop = asyncio.get_event_loop()
        try:
            async for response in self._session.receive():
                if not self._running:
                    break

                content = response.server_content
                if content is None:
                    continue

                # Извлекаем транскрипцию
                input_text = ""
                input_lang = ""
                output_text = ""
                output_lang = ""
                audio_data = None

                if content.input_transcription:
                    input_text = content.input_transcription.text or ""
                    input_lang = content.input_transcription.language_code or ""
                if content.output_transcription:
                    output_text = content.output_transcription.text or ""
                    output_lang = content.output_transcription.language_code or ""

                # Извлекаем аудио (24kHz PCM от Gemini TTS)
                if content.model_turn:
                    for part in (content.model_turn.parts or []):
                        if part.inline_data and part.inline_data.data:
                            audio_data = part.inline_data.data
                            break

                if input_text or output_text or audio_data:
                    if audio_data and self._sent_count % 50 == 0:  # Log every ~5s
                        print(f"[Gemini] Audio chunk: {len(audio_data)} bytes")
                    result = TranslationResult(
                        input_text=input_text,
                        input_lang=input_lang,
                        output_text=output_text,
                        output_lang=output_lang,
                        timestamp=loop.time(),
                        audio_data=audio_data,
                    )
                    try:
                        self.result_queue.put_nowait(result)
                    except asyncio.QueueFull:
                        pass

        except asyncio.CancelledError:
            pass
        except Exception as e:
            if self._running:
                print(f"[Gemini] Receive error: {e}")
