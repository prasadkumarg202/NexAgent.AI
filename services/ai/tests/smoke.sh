#!/usr/bin/env bash
# Runs the built image as production does and checks that real embeddings rank the right passage first, in English, Hindi and Telugu.
set -euo pipefail
T=smoke-token-1234567; C=$(docker run -d --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true -m 2g -e AI_SERVICE_TOKEN=$T -p 127.0.0.1:58123:8000 "$1")
trap 'docker logs "$C" | tail -20; docker rm -f "$C" >/dev/null' EXIT
for _ in $(seq 40); do curl -sf http://127.0.0.1:58123/health >/dev/null && break; sleep 0.5; done
python3 - "$T" <<'P'
import json, sys, urllib.request as u
def post(path, body):
    return json.load(u.urlopen(u.Request("http://127.0.0.1:58123" + path, json.dumps(body).encode(), {"content-type": "application/json", "authorization": "Bearer " + sys.argv[1]}), timeout=120))
passages = ["A dental cleaning costs 900 rupees.", "We are closed on Sundays.", "Free parking is behind the building."]
p = post("/embed", {"texts": passages, "kind": "passage"})["vectors"]
for q, want in [("How much is teeth cleaning?", 0), ("क्या आप रविवार को खुले हैं?", 1), ("కారు ఎక్కడ పార్క్ చేయాలి?", 2)]:
    v = post("/embed", {"texts": [q], "kind": "query"})["vectors"][0]
    s = [round(sum(a * b for a, b in zip(v, x)), 3) for x in p]
    print(q, s); assert len(v) == 384 and s.index(max(s)) == want
assert "Refunds" in json.dumps(post("/chunk", {"title": "t", "text": "Refunds take five days."}))
P
