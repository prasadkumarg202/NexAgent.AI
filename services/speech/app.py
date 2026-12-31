"""Speech for calls on our own server: Whisper listens and Kokoro speaks, on the CPU, with no per-use cost.

It answers the two OpenAI speech addresses, so the rest of the platform treats it like any other provider.
It has no sign-in and must only be reachable from the other containers.
"""
import asyncio
import io
import json
import logging
import os
import re
import time
import wave
from contextlib import asynccontextmanager

import numpy as np
import sherpa_onnx
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field

from whisper import Whisper

MODELS = os.environ.get("MODELS_DIR", "/models")
WHISPER = os.environ.get("WHISPER_SIZE", "small")
THREADS = int(os.environ.get("SPEECH_THREADS", "0")) or max(1, min(4, os.cpu_count() or 1))
MAX_SECONDS = 30
KOKORO = f"{MODELS}/kokoro-multi-lang-v1_0"
# Position of each voice in Kokoro 1.0's voice file.
VOICES = {"af_bella": (2, "en-us"), "af_heart": (3, "en-us"), "am_michael": (16, "en-us"), "bf_emma": (21, "en"), "bm_george": (26, "en"),
          "hf_alpha": (31, "hi"), "hf_beta": (32, "hi"), "hm_omega": (33, "hi"), "hm_psi": (34, "hi")}
log = logging.getLogger("uvicorn.error")


def make_tts(lang: str):
    c = sherpa_onnx.OfflineTtsConfig(model=sherpa_onnx.OfflineTtsModelConfig(num_threads=THREADS, kokoro=sherpa_onnx.OfflineTtsKokoroModelConfig(
        model=f"{KOKORO}/model.onnx", voices=f"{KOKORO}/voices.bin", tokens=f"{KOKORO}/tokens.txt", data_dir=f"{KOKORO}/espeak-ng-data", lexicon=f"{KOKORO}/lexicon-us-en.txt" if lang == "en-us" else "", lang=lang)))
    if not c.validate():
        raise RuntimeError(f"speech model for {lang} is missing or broken in {MODELS}")
    return sherpa_onnx.OfflineTts(c)


# Whisper is one model for every language. Kokoro needs a copy per accent, so the least recently used is dropped.
LOADED: dict = {}
LOADED_STT: dict = {}
KEEP = max(1, int(os.environ.get("TTS_VOICES_LOADED", "2")))
# One job at a time uses every core. Two at once would make both callers wait longer.
work = asyncio.Lock()


def stt() -> Whisper:
    if "stt" not in LOADED_STT:
        LOADED_STT["stt"] = Whisper(f"{MODELS}/sherpa-onnx-whisper-{WHISPER}/{WHISPER}", THREADS)
    return LOADED_STT["stt"]


def tts(lang: str):
    m = LOADED.pop(lang, None) or make_tts(lang)
    LOADED[lang] = m
    for k in list(LOADED)[:-KEEP]:
        del LOADED[k]
    return m


def speak(text: str, sid: int, lang: str, speed: float) -> bytes:
    a = tts(lang).generate(text, sid=sid, speed=speed)
    if not len(a.samples):
        raise ValueError("nothing to say")
    pcm = (np.clip(np.asarray(a.samples, dtype=np.float32), -1, 1) * 32767).astype("<i2")
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(a.sample_rate); w.writeframes(pcm.tobytes())
    return out.getvalue()


def hear(samples: np.ndarray, rate: int, lang: str) -> str:
    # Whisper describes noise in brackets, such as [Music]. A caller didn't say that.
    return re.sub(r"[\[(][^\])]*[\])]", " ", stt().text(samples, rate, lang)).strip()


@asynccontextmanager
async def lifespan(_: FastAPI):
    for lang in filter(None, os.environ.get("WARM_LANGUAGES", "en").split(",")):
        await asyncio.to_thread(speak, "Ready." if lang == "en" else "नमस्ते", *(VOICES["af_heart"] if lang == "en" else VOICES["hf_alpha"]), 1.0)
        await asyncio.to_thread(hear, np.zeros(16000, dtype=np.float32), 16000, lang)
    log.info("speech ready, %d threads, whisper %s", THREADS, WHISPER)
    yield


app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)


async def run(kind: str, fn, *a):
    async with work:
        t = time.monotonic()
        try:
            r = await asyncio.to_thread(fn, *a)
        except Exception as e:
            log.error(json.dumps({"level": "error", "msg": kind, "error": str(e)}))
            raise HTTPException(500, "speech failed") from e
        log.info(json.dumps({"level": "info", "msg": kind, "ms": round((time.monotonic() - t) * 1000)}))
        return r


class Speech(BaseModel):
    model: str = "kokoro"
    input: str = Field(min_length=1, max_length=1000)
    voice: str = "af_heart"
    response_format: str = "wav"
    speed: float = Field(1.0, ge=0.5, le=2.0)
    lang_code: str | None = None


@app.get("/health")
def health():
    return {"ok": True}


@app.post("/v1/audio/speech")
async def speech(b: Speech):
    if b.voice not in VOICES or b.response_format != "wav":
        raise HTTPException(422, "unknown voice or format")
    sid, lang = VOICES[b.voice]
    if b.lang_code and not lang.startswith(b.lang_code):
        raise HTTPException(422, "that voice doesn't speak that language")
    return Response(await run("speak", speak, b.input, sid, lang, b.speed), media_type="audio/wav")


@app.post("/v1/audio/transcriptions")
async def transcriptions(file: UploadFile = File(), language: str = Form("en"), model: str = Form("whisper"), response_format: str = Form("json")):
    if not re.fullmatch(r"[a-z]{2,3}", language):
        raise HTTPException(422, "unknown language")
    data = await file.read(48000 * 2 * MAX_SECONDS + 1000)
    try:
        with wave.open(io.BytesIO(data)) as w:
            if w.getnchannels() != 1 or w.getsampwidth() != 2 or w.getnframes() > w.getframerate() * MAX_SECONDS:
                raise ValueError
            rate, samples = w.getframerate(), np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype(np.float32) / 32768
    except (wave.Error, ValueError, EOFError):
        raise HTTPException(422, "send up to 30 seconds of 16-bit mono WAV") from None
    return {"text": await run("hear", hear, samples, rate, language)}
