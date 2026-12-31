import re

TARGET, OVERLAP = 900, 150  # characters; small enough for the embedding model's 512 tokens in Indian scripts too


def clean(text: str) -> str:
    text = text.replace("\x00", "").replace("\r\n", "\n").replace("\r", "\n").replace("\u00a0", " ")
    text = re.sub(r"[ \t]+", " ", text)
    return re.sub(r" ?\n ?", "\n", re.sub(r"\n{3,}", "\n\n", text)).strip()


def _pieces(text: str):
    """Paragraphs, then sentences, then hard cuts, so that no piece is over the target."""
    for para in re.split(r"\n\n+", text):
        if len(para) <= TARGET:
            yield para, "\n\n"
            continue
        for sent in re.split(r"(?<=[.!?।॥])\s+|\n", para):
            for i in range(0, len(sent), TARGET):
                yield sent[i : i + TARGET], " "


def chunks(text: str) -> list[str]:
    out, cur = [], ""
    for piece, sep in _pieces(clean(text)):
        if not piece.strip():
            continue
        if cur and len(cur) + len(piece) + len(sep) > TARGET:
            out.append(cur)
            tail = cur[-OVERLAP:]
            tail = tail[tail.find(" ") + 1 :] if " " in tail else ""
            cur = tail if len(tail) + len(piece) + 1 <= TARGET else ""
            sep = " "
        cur = f"{cur}{sep}{piece}" if cur else piece
    return out + [cur] if cur.strip() else out
