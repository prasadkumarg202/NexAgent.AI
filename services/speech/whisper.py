"""Whisper on the CPU with ONNX Runtime.

sherpa-onnx's own decoder drops letters in Hindi and other Indian scripts, because one letter there can be split
over two tokens. This one joins the bytes first and turns them into text at the end.
"""
import base64

import numpy as np
import onnxruntime as ort

RATE, FFT, HOP = 16000, 400, 160


def _filters() -> np.ndarray:
    """80 mel bands on the Slaney scale, as Whisper was trained with."""
    def mel(f):
        return np.where(f >= 1000, 15 + np.log(np.maximum(f, 1e-9) / 1000) * 27 / np.log(6.4), f * 3 / 200)

    def hz(m):
        return np.where(m >= 15, 1000 * np.exp((m - 15) * np.log(6.4) / 27), m * 200 / 3)

    freqs, edges = np.linspace(0, RATE / 2, FFT // 2 + 1), hz(np.linspace(mel(np.array(0.0)), mel(np.array(8000.0)), 82))
    lo, mid, hi = edges[:-2, None], edges[1:-1, None], edges[2:, None]
    return (np.maximum(0, np.minimum((freqs - lo) / (mid - lo), (hi - freqs) / (hi - mid))) * 2 / (hi - lo)).astype(np.float32)


def resample(x: np.ndarray, rate: int) -> np.ndarray:
    if rate == RATE:
        return x
    n = int(len(x) * RATE / rate)
    spec = np.fft.rfft(x)
    out = np.zeros(n // 2 + 1, dtype=spec.dtype)
    k = min(len(spec), len(out))
    out[:k] = spec[:k]
    return (np.fft.irfft(out, n) * n / len(x)).astype(np.float32)


class Whisper:
    def __init__(self, prefix: str, threads: int):
        o = ort.SessionOptions()
        o.intra_op_num_threads, o.inter_op_num_threads = threads, 1
        self.enc = ort.InferenceSession(f"{prefix}-encoder.int8.onnx", o, providers=["CPUExecutionProvider"])
        self.dec = ort.InferenceSession(f"{prefix}-decoder.int8.onnx", o, providers=["CPUExecutionProvider"])
        m = self.enc.get_modelmeta().custom_metadata_map
        self.layers, self.ctx, self.state = int(m["n_text_layer"]), int(m["n_text_ctx"]), int(m["n_text_state"])
        self.sot, self.eot, self.transcribe, self.no_times = int(m["sot"]), int(m["eot"]), int(m["transcribe"]), int(m["no_timestamps"])
        self.langs = dict(zip(m["all_language_codes"].split(","), map(int, m["all_language_tokens"].split(","))))
        with open(f"{prefix}-tokens.txt", encoding="ascii") as f:
            self.words = {int(i): base64.b64decode(t) for t, i in (line.split() for line in f if len(line.split()) == 2)}
        self.mel, self.window = _filters(), np.hanning(FFT + 1)[:-1].astype(np.float32)

    def _features(self, x: np.ndarray) -> np.ndarray:
        # A second and a half of quiet at the end tells the model that the sentence is over.
        x = np.pad(x, (FFT // 2, FFT // 2 + RATE * 3 // 2))
        frames = np.lib.stride_tricks.sliding_window_view(x, FFT)[::HOP][:-1]
        power = np.abs(np.fft.rfft(frames * self.window, axis=1)) ** 2
        log = np.log10(np.maximum(self.mel @ power.T, 1e-10))
        log = (np.maximum(log, log.max() - 8) + 4) / 4
        return log[None, :, :3000].astype(np.float32)

    def text(self, samples: np.ndarray, rate: int, lang: str) -> str:
        if lang not in self.langs:
            raise ValueError(f"Whisper doesn't know the language {lang}")
        x = resample(samples, rate)
        k, v = self.enc.run(None, {self.enc.get_inputs()[0].name: self._features(x)})
        shape = (self.layers, 1, self.ctx, self.state)
        sk, sv, offset = np.zeros(shape, np.float32), np.zeros(shape, np.float32), 0
        tokens, out = np.array([[self.sot, self.langs[lang], self.transcribe, self.no_times]], np.int64), []
        # Nobody says more than about 16 tokens a second, even in scripts that need several per word.
        for _ in range(min(self.ctx - 8, 16 + int(len(x) / RATE * 16))):
            logits, sk, sv = self.dec.run(None, dict(zip([i.name for i in self.dec.get_inputs()], [tokens, sk, sv, k, v, np.array([offset], np.int64)])))
            offset += tokens.shape[1]
            row = logits[0, -1]
            row[self.eot + 1:] = -np.inf
            t = int(row.argmax())
            # A model that repeats itself has lost the thread, so what it says from there on is dropped.
            if t == self.eot or (len(out) >= 12 and out[-4:] * 2 == out[-12:-4] and out[-4:] == out[-8:-4]):
                break
            out.append(t)
            tokens = np.array([[t]], np.int64)
        return b"".join(self.words.get(t, b"") for t in out).decode("utf-8", "ignore").strip()
