#!/usr/bin/env bash
# Starts the built image, speaks a sentence and checks that it hears the same sentence back.
set -euo pipefail
T=$(mktemp -d); C=$(docker run -d -p 127.0.0.1:58200:8000 "$1"); trap 'docker logs --tail 20 "$C"; docker rm -f "$C" >/dev/null; rm -rf "$T"' EXIT
for _ in $(seq 90); do curl -sf http://127.0.0.1:58200/health >/dev/null && break; sleep 1; done
curl -sf http://127.0.0.1:58200/v1/audio/speech -H 'content-type: application/json' -d '{"input":"The clinic opens at nine on Saturday.","voice":"af_heart"}' -o "$T/a.wav"
HEARD=$(curl -sf http://127.0.0.1:58200/v1/audio/transcriptions -F "file=@$T/a.wav" -F language=en); echo "$HEARD"
grep -qi 'clinic opens at .* on saturday' <<<"$HEARD"
curl -sf http://127.0.0.1:58200/v1/audio/speech -H 'content-type: application/json' -d '{"input":"नमस्ते, मैं आपकी क्या मदद कर सकती हूँ?","voice":"hf_alpha"}' -o "$T/b.wav"; [ "$(stat -c %s "$T/b.wav")" -gt 50000 ]
