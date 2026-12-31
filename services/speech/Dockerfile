FROM debian:bookworm-slim AS models
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates bzip2
WORKDIR /models
# Whisper small (MIT) listens, Kokoro 1.0 (Apache 2.0) speaks. The checksums stop a changed file from being used.
RUN set -eu; \
  get() { curl -fsSL --retry 4 -o m.tar.bz2 "https://github.com/k2-fsa/sherpa-onnx/releases/download/$1.tar.bz2"; echo "$2  m.tar.bz2" | sha256sum -c -; tar xjf m.tar.bz2 --no-same-owner; rm m.tar.bz2; }; \
  get tts-models/kokoro-multi-lang-v1_0 554078e536e7f426be00f3bda601307dbc26b3baa3607af962abe61fe167c25c; \
  get asr-models/sherpa-onnx-whisper-small 486a46afbb7ba798507190ffe02fea2dd726049af212e774537efac6afb210a6; \
  rm -rf sherpa-onnx-whisper-small/small-encoder.onnx sherpa-onnx-whisper-small/small-decoder.onnx sherpa-onnx-whisper-small/test_wavs kokoro-multi-lang-v1_0/dict kokoro-multi-lang-v1_0/*zh*

FROM python:3.13-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 MODELS_DIR=/models
WORKDIR /srv
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY --from=models /models /models
COPY app.py whisper.py ./
USER nobody
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]
