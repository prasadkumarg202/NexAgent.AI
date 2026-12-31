import asyncio
import io
import os

import httpx
import pytest

os.environ["AI_SERVICE_TOKEN"] = "test-token-123456789"
from fastapi.testclient import TestClient

from app import fetch
from app.chunk import TARGET, chunks
from app.main import app

c = TestClient(app, headers={"authorization": "Bearer test-token-123456789"})


def up(kind, body):
    r = c.post(f"/extract?kind={kind}&title=T", content=body)
    return r.status_code, r.json()


def words(j):
    return " ".join(x for p in j["pages"] for x in p["chunks"])


def test_needs_token():
    assert c.post("/embed", json={"texts": ["a"], "kind": "query"}, headers={"authorization": "Bearer no"}).status_code == 401


def test_chunks_keep_every_word_and_stay_small():
    text = "\n\n".join(f"Paragraph {i} says something about topic{i}. " * 6 for i in range(40)) + " " + "x" * 3000
    out = chunks(text)
    assert max(map(len, out)) <= TARGET + 2 and all(f"topic{i}" in " ".join(out) for i in range(40))
    assert len(chunks("यह एक वाक्य है। " * 200)) > 2 and chunks("  \n ") == []


def test_reads_each_file_type():
    from docx import Document
    from openpyxl import Workbook
    from reportlab.pdfgen.canvas import Canvas

    b = io.BytesIO(); p = Canvas(b); p.drawString(72, 700, "Opening hours are nine to six"); p.save()
    assert "nine to six" in words(up("pdf", b.getvalue())[1])
    b = io.BytesIO(); d = Document(); d.add_paragraph("Refunds take five days"); t = d.add_table(2, 2)
    for i, v in enumerate(["Item", "Price", "Cleaning", "900"]): t.cell(i // 2, i % 2).text = v
    d.save(b)
    w = words(up("docx", b.getvalue())[1]); assert "five days" in w and "Item: Cleaning; Price: 900" in w
    b = io.BytesIO(); x = Workbook(); x.active.append(["Doctor", "Day"]); x.active.append(["Rao", "Monday"]); x.save(b)
    assert "Doctor: Rao; Day: Monday" in words(up("xlsx", b.getvalue())[1])
    assert "City: Vizag" in words(up("csv", "City;Pin\nVizag;530001\n".encode())[1])
    assert "नमस्ते" in words(up("txt", "नमस्ते दुनिया".encode())[1])


def test_refuses_bad_files_with_a_reason():
    from reportlab.pdfgen.canvas import Canvas

    assert "damaged" in up("pdf", b"not a pdf")[1]["detail"]
    assert "damaged" in up("docx", b"PK nope")[1]["detail"]
    b = io.BytesIO(); p = Canvas(b); p.showPage(); p.save()
    assert "only images" in up("pdf", b.getvalue())[1]["detail"]
    assert up("txt", b"  ")[0] == 422


@pytest.mark.parametrize("url", ["http://127.0.0.1/", "http://localhost/", "http://169.254.169.254/latest/meta-data", "http://10.0.0.5/", "http://[::1]/", "http://[::ffff:127.0.0.1]/", "http://2130706433/", "http://0.0.0.0/", "https://example.com:6379/", "file:///etc/passwd", "http://user@example.com/"])
def test_refuses_private_addresses(url):
    assert c.post("/crawl", json={"url": url, "mode": "page", "max_pages": 1}).status_code == 422


def site(monkeypatch, pages):
    async def fake(host): return "93.184.216.34"
    monkeypatch.setattr(fetch, "resolve", fake)
    def reply(req):
        assert req.url.host == "93.184.216.34"
        p = pages.get(req.url.path)
        if p is None: return httpx.Response(404)
        if p.startswith("->"): return httpx.Response(302, headers={"location": p[2:]})
        return httpx.Response(200, text=p, headers={"content-type": "text/xml" if p.startswith("<urlset") else "text/html"})
    return httpx.AsyncClient(transport=httpx.MockTransport(reply))


BODY = "<html><title>{0}</title><body><main><p>" + "All about {0} at our clinic, explained in full for visitors. " * 4 + "</p>{1}</main></body></html>"


def test_crawls_one_site_and_respects_robots(monkeypatch):
    cl = site(monkeypatch, {"/robots.txt": "User-agent: *\nDisallow: /private", "/": BODY.format("Home", "<a href='/a'>a</a><a href='/private'>p</a><a href='https://other.test/x'>o</a>"), "/a": BODY.format("Prices", "")})
    r = asyncio.run(fetch.crawl("https://clinic.test/", "website", 10, cl))
    assert [p["title"] for p in r["pages"]] == ["Home", "Prices"] and r["skipped"] == 1


def test_reads_sitemap_for_its_own_host_only(monkeypatch):
    cl = site(monkeypatch, {"/sitemap.xml": "<urlset><url><loc>https://clinic.test/a</loc></url><url><loc>https://evil.test/b</loc></url></urlset>", "/a": BODY.format("Prices", "")})
    assert [p["url"] for p in asyncio.run(fetch.crawl("https://clinic.test/sitemap.xml", "sitemap", 10, cl))["pages"]] == ["https://clinic.test/a"]


def test_checks_each_redirect(monkeypatch):
    real = fetch.resolve
    cl = site(monkeypatch, {"/": "->http://127.0.0.1/admin"})
    async def mixed(host): return "93.184.216.34" if host == "clinic.test" else await real(host)
    monkeypatch.setattr(fetch, "resolve", mixed)
    with pytest.raises(fetch.Blocked, match="public internet"):
        asyncio.run(fetch.crawl("https://clinic.test/", "page", 1, cl))
