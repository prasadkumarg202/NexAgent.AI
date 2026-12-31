"""Document reading, web page fetching and embeddings. Internal only: never publish its port."""
import asyncio
import hmac
import json
import os
import sys
from typing import Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from pydantic import BaseModel, Field

from . import embed as embedder
from .chunk import chunks
from .fetch import Blocked, crawl

TOKEN = os.environ["AI_SERVICE_TOKEN"]
if len(TOKEN) < 16:
    raise RuntimeError("AI_SERVICE_TOKEN must have at least 16 characters")
MAX_CHUNKS = 20_000


def auth(authorization: str = Header("")):
    if not hmac.compare_digest(authorization.encode(), f"Bearer {TOKEN}".encode()):
        raise HTTPException(401)


app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
heavy = asyncio.Semaphore(2)


def pages_out(pages: list[dict], skipped=0):
    out = [{"title": p["title"], "url": p.get("url"), "chunks": chunks(p["text"])} for p in pages]
    n = sum(len(p["chunks"]) for p in out)
    if n == 0:
        raise HTTPException(422, "No readable text was found in it.")
    if n > MAX_CHUNKS:
        raise HTTPException(422, "This has too much text. Split it into smaller parts.")
    return {"pages": out, "skipped": skipped}


@app.get("/health")
def health():
    return {"ok": True}


@app.post("/extract", dependencies=[Depends(auth)])
async def extract(request: Request, kind: Literal["pdf", "docx", "xlsx", "csv", "txt", "md"], title: str):
    body = await request.body()
    if len(body) > 10_485_760:
        raise HTTPException(413, "This file is over 10 MB.")
    async with heavy:
        p = await asyncio.create_subprocess_exec(sys.executable, "-m", "app.extract", kind, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, env={"PATH": os.environ.get("PATH", ""), "PYTHONPATH": os.environ.get("PYTHONPATH", "")})
        try:
            out, _ = await asyncio.wait_for(p.communicate(body), 90)
        except TimeoutError:
            p.kill()
            await p.wait()
            raise HTTPException(422, "This file took too long to read. Split it into smaller files.")
    r = json.loads(out) if p.returncode == 0 and out else {"error": "This file is too large or complex to read."}
    if "error" in r:
        raise HTTPException(422, r["error"])
    return pages_out([{"title": title, "text": r["text"]}])


class Text(BaseModel):
    title: str
    text: str = Field(max_length=1_000_000)


@app.post("/chunk", dependencies=[Depends(auth)])
def chunk(b: Text):
    return pages_out([b.model_dump()])


class Crawl(BaseModel):
    url: str = Field(max_length=2000)
    mode: Literal["page", "website", "sitemap"]
    max_pages: int = Field(ge=1, le=200)


@app.post("/crawl", dependencies=[Depends(auth)])
async def do_crawl(b: Crawl):
    try:
        r = await crawl(b.url, b.mode, b.max_pages)
    except Blocked as e:
        raise HTTPException(422, str(e))
    return pages_out(r["pages"], r["skipped"])


class Embed(BaseModel):
    texts: list[str] = Field(min_length=1, max_length=64)
    kind: Literal["query", "passage"]


@app.post("/embed", dependencies=[Depends(auth)])
def embed(b: Embed):
    return {"vectors": embedder.embed([t[:4000] for t in b.texts], b.kind)}
