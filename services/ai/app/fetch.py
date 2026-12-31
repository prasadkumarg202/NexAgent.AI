"""Fetches public web pages for customers. Addresses come from users, so every connection is checked:
only public IPs, only the normal web ports, and each redirect is checked again."""
import asyncio
import ipaddress
import socket
import time
from collections import deque
from urllib.parse import urldefrag, urljoin, urlsplit
from urllib.robotparser import RobotFileParser

import httpx
import trafilatura
from defusedxml import ElementTree
from lxml import html as lxml_html

AGENT = "KnowledgeBot/1.0"
MAX_BYTES, MAX_SECONDS = 3_000_000, 240


class Blocked(Exception):
    pass


async def resolve(host: str) -> str:
    """The address to connect to. Refuses the whole host if any of its addresses is private."""
    try:
        infos = await asyncio.get_running_loop().getaddrinfo(host, None, type=socket.SOCK_STREAM)
    except (socket.gaierror, UnicodeError):
        raise Blocked("That website address doesn't exist.")
    ips = [ipaddress.ip_address(i[4][0].split("%")[0]) for i in infos]
    ips = [getattr(i, "ipv4_mapped", None) or i for i in ips]
    if not ips or any(not i.is_global or i.is_multicast for i in ips):
        raise Blocked("That address isn't on the public internet.")
    return str(sorted(ips, key=lambda i: i.version)[0])


async def get(client: httpx.AsyncClient, url: str) -> tuple[str, str, bytes]:
    """Returns the final address, content type and body."""
    for _ in range(6):
        u = urlsplit(url)
        if u.scheme not in ("http", "https") or not u.hostname or u.username or u.port not in (None, 80, 443):
            raise Blocked("Use a normal web address that starts with https://.")
        ip = await resolve(u.hostname)
        # Connect to the address we checked, so a second DNS answer can't point somewhere else.
        target = httpx.URL(url).copy_with(host=ip)
        async with client.stream("GET", target, headers={"host": u.netloc, "user-agent": AGENT}, extensions={"sni_hostname": u.hostname}) as r:
            if r.is_redirect:
                url = urljoin(url, r.headers.get("location", ""))
                continue
            if r.status_code != 200:
                raise Blocked(f"The website answered with error {r.status_code}.")
            body = b""
            async for part in r.aiter_bytes():
                body += part
                if len(body) > MAX_BYTES:
                    raise Blocked("That page is over 3 MB.")
            return url, r.headers.get("content-type", "").split(";")[0].strip().lower(), body
    raise Blocked("That address redirects too many times.")


def read_page(url: str, body: bytes) -> tuple[str, str, list[str]]:
    tree = lxml_html.fromstring(body or b"<html/>")
    title = (tree.findtext(".//title") or urlsplit(url).path or url).strip()[:300]
    links = [urldefrag(urljoin(url, a))[0] for a in tree.xpath("//a/@href")]
    return title, trafilatura.extract(body, url=url, include_tables=True, include_comments=False) or "", links


async def sitemap_urls(client, url: str, limit: int) -> list[str]:
    out, todo, host = [], deque([url]), None
    for _ in range(20):
        if not todo or len(out) >= limit:
            break
        final, _, body = await get(client, todo.popleft())
        host = host or urlsplit(final).hostname
        try:
            root = ElementTree.fromstring(body)
        except Exception:
            raise Blocked("That address isn't a sitemap.")
        locs = [e.text.strip() for e in root.iter() if e.tag.endswith("loc") and e.text and urlsplit(e.text.strip()).hostname == host]
        (todo if root.tag.endswith("sitemapindex") else out).extend(locs)
    return list(dict.fromkeys(out))[:limit]


async def crawl(url: str, mode: str, max_pages: int, client: httpx.AsyncClient | None = None) -> dict:
    client = client or httpx.AsyncClient(timeout=15, trust_env=False)
    pages, skipped, stop = [], 0, time.monotonic() + MAX_SECONDS
    async with client:
        robots: dict[str, RobotFileParser] = {}

        async def allowed(u: str) -> bool:
            origin = "{0.scheme}://{0.netloc}".format(urlsplit(u))
            if origin not in robots:
                rp = RobotFileParser()
                try:
                    rp.parse((await get(client, origin + "/robots.txt"))[2].decode("utf-8", "replace").splitlines())
                except (Blocked, httpx.HTTPError):
                    rp.parse([])
                robots[origin] = rp
            return robots[origin].can_fetch(AGENT, u)

        try:
            todo = deque(await sitemap_urls(client, url, max_pages) if mode == "sitemap" else [url])
            seen, limit, host = set(todo), 1 if mode == "page" else max_pages, None
            while todo and len(pages) < limit and time.monotonic() < stop:
                u, first = todo.popleft(), not pages and not skipped
                try:
                    if not await allowed(u):
                        raise Blocked("The website's robots.txt doesn't allow this page to be read.")
                    final, ctype, body = await get(client, u)
                    if ctype not in ("text/html", "application/xhtml+xml", "text/plain"):
                        raise Blocked("That address isn't a web page.")
                    title, text, links = read_page(final, body) if ctype != "text/plain" else (final, body.decode("utf-8", "replace"), [])
                except (Blocked, httpx.HTTPError) as e:
                    if first and mode != "sitemap":
                        raise
                    skipped += 1
                    continue
                host = host or urlsplit(final).hostname
                if text.strip():
                    pages.append({"title": title, "url": final, "text": text})
                else:
                    skipped += 1
                if mode == "website":
                    for l in links:
                        if l not in seen and len(seen) < 2000 and urlsplit(l).scheme in ("http", "https") and urlsplit(l).hostname == host:
                            seen.add(l)
                            todo.append(l)
        except httpx.HTTPError:
            raise Blocked("The website didn't respond.")
    if not pages:
        raise Blocked("No readable text was found there.")
    return {"pages": pages, "skipped": skipped}
