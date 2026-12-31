"""Reads one file from stdin and prints its text as JSON. Runs in its own process, with memory and time limits,
because a document can be built to exhaust the reader."""
import csv
import io
import json
import resource
import sys
import zipfile


class Unreadable(Exception):
    pass


def rows_to_text(rows) -> str:
    """Repeats the column names on each row, so a row still makes sense when it is retrieved alone."""
    head, out = None, []
    for row in rows:
        cells = ["" if c is None else str(c).strip() for c in row]
        if not any(cells):
            continue
        if head is None:
            head = cells
            continue
        out.append("; ".join(f"{h}: {c}" if h else c for h, c in zip(head + [""] * len(cells), cells) if c))
        if len(out) > 50_000:
            raise Unreadable("This sheet has more than 50,000 rows. Split it into smaller files.")
    return "\n\n".join(out) if out else "; ".join(c for c in head or [] if c)


def decode(b: bytes) -> str:
    for enc in ("utf-8-sig", "utf-16" if b[:2] in (b"\xff\xfe", b"\xfe\xff") else "utf-8", "cp1252"):
        try:
            return b.decode(enc)
        except UnicodeDecodeError:
            pass
    raise Unreadable("This file isn't readable text.")


def check_zip(b: bytes, inside: str):
    try:
        z = zipfile.ZipFile(io.BytesIO(b))
        if inside not in z.namelist():
            raise Unreadable("This file's contents don't match its name.")
        if sum(i.file_size for i in z.infolist()) > 200_000_000:
            raise Unreadable("This file is too large once opened.")
    except zipfile.BadZipFile:
        raise Unreadable("This file is damaged, or isn't the type its name says.")


def extract(kind: str, b: bytes) -> str:
    if kind == "pdf":
        from pypdf import PdfReader

        if b[:1024].find(b"%PDF-") < 0:
            raise Unreadable("This file is damaged, or isn't the type its name says.")
        r = PdfReader(io.BytesIO(b))
        if r.is_encrypted and not r.decrypt(""):
            raise Unreadable("This PDF has a password. Remove it and upload again.")
        if len(r.pages) > 2000:
            raise Unreadable("This PDF has more than 2,000 pages. Split it into smaller files.")
        text = "\n\n".join(p.extract_text() or "" for p in r.pages)
        if not text.strip():
            raise Unreadable("This PDF has no text, only images. Upload a version with selectable text.")
        return text
    if kind == "docx":
        check_zip(b, "word/document.xml")
        from docx import Document
        from docx.table import Table

        out = []
        for block in Document(io.BytesIO(b)).iter_inner_content():
            out.append(rows_to_text([[c.text for c in r.cells] for r in block.rows]) if isinstance(block, Table) else block.text)
        return "\n\n".join(out)
    if kind == "xlsx":
        check_zip(b, "xl/workbook.xml")
        from openpyxl import load_workbook

        wb = load_workbook(io.BytesIO(b), read_only=True, data_only=True)
        return "\n\n".join(f"{ws.title}\n\n{rows_to_text(ws.iter_rows(values_only=True))}" for ws in wb.worksheets)
    if kind == "csv":
        csv.field_size_limit(1_000_000)
        text = decode(b)
        try:
            dialect = csv.Sniffer().sniff(text[:5000], ",;\t|")
        except csv.Error:
            dialect = csv.excel
        return rows_to_text(csv.reader(io.StringIO(text), dialect))
    if kind in ("txt", "md"):
        text = decode(b)
        if "\x00" in text:
            raise Unreadable("This file isn't readable text.")
        return text
    raise Unreadable("Upload a PDF, DOCX, XLSX, CSV, TXT or Markdown file.")


if __name__ == "__main__":
    resource.setrlimit(resource.RLIMIT_AS, (1_500_000_000, 1_500_000_000))
    resource.setrlimit(resource.RLIMIT_CPU, (60, 60))
    try:
        res = {"text": extract(sys.argv[1], sys.stdin.buffer.read())}
    except Unreadable as e:
        res = {"error": str(e)}
    except MemoryError:
        res = {"error": "This file is too large once opened."}
    except Exception as e:
        print(f"{type(e).__name__}: {e}", file=sys.stderr)
        res = {"error": "This file couldn't be read. It may be damaged."}
    sys.stdout.write(json.dumps(res))
