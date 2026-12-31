"""The real service with stand-in embeddings, for tests on machines without the model. Similar words give similar vectors."""
import hashlib
import math
import re
import sys

import uvicorn

from app import embed as embedder


def fake(texts, kind):
    out = []
    for t in texts:
        v = [0.0] * 384
        for w in re.findall(r"\w{3,}", t.lower()):
            v[int(hashlib.md5(w[:5].encode()).hexdigest(), 16) % 384] += 1
        n = math.sqrt(sum(x * x for x in v)) or 1
        out.append([x / n for x in v] if any(v) else [1.0] + [0.0] * 383)
    return out


embedder.embed = fake
from app.main import app

uvicorn.run(app, host="127.0.0.1", port=int(sys.argv[1]), log_level="warning")
