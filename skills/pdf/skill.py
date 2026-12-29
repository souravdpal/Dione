"""Create simple, paginated PDF reports from HTML or text using the stdlib."""

from html.parser import HTMLParser
import re

from gui import download, output_dir, progress


PAGE_WIDTH = 595
PAGE_HEIGHT = 842
LEFT = 48
RIGHT = 48
TOP = 58
BOTTOM = 48


class _ReportParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.blocks = []
        self.kind = None
        self.parts = []
        self.cells = []
        self.cell = []
        self.row_is_header = False
        self.anchor = None
        self.skip_depth = 0

    def _finish(self):
        text = re.sub(r"\s+", " ", "".join(self.parts)).strip()
        if text:
            self.blocks.append((self.kind or "body", text))
        self.kind = None
        self.parts = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag in {"script", "style", "head", "noscript", "svg"}:
            self.skip_depth += 1
            return
        if self.skip_depth:
            return
        if tag in {"h1", "h2", "h3", "p", "li", "tr"}:
            self._finish()
            if tag == "tr":
                self.kind = "table_row"
                self.cells = []
                self.cell = []
                self.row_is_header = False
            else:
                self.kind = "heading" if tag == "h1" else "section" if tag in {"h2", "h3"} else "bullet" if tag == "li" else "body"
                self.parts = ["• "] if tag == "li" else []
        elif tag in {"th", "td"} and self.kind == "table_row":
            self.cells.append(self.cell)
            self.cell = []
            self.row_is_header = self.row_is_header or tag == "th"
        elif tag == "br" and self.kind:
            self.parts.append(" ")
        elif tag == "a" and self.kind:
            self.anchor = attrs.get("href", "")

    def handle_endtag(self, tag):
        if tag in {"script", "style", "head", "noscript", "svg"}:
            self.skip_depth = max(0, self.skip_depth - 1)
            return
        if self.skip_depth:
            return
        if tag == "a" and self.anchor:
            url = self.anchor.strip()
            label = "".join(self.parts).strip()
            if url.startswith(("https://", "http://")) and url not in label:
                self.parts.append(f" ({url})")
            self.anchor = None
        elif tag in {"td", "th"} and self.kind == "table_row":
            self.cells.append(self.cell)
            self.cell = []
        elif tag == "tr" and self.kind == "table_row":
            if self.cell:
                self.cells.append(self.cell)
            values = [re.sub(r"\s+", " ", "".join(cell)).strip() for cell in self.cells]
            values = [value for value in values if value]
            if values:
                self.blocks.append(("table_header" if self.row_is_header else "table_row", " | ".join(values)))
            self.kind = None
            self.parts = []
            self.cells = []
            self.cell = []
        elif tag in {"h1", "h2", "h3", "p", "li"}:
            self._finish()

    def handle_data(self, data):
        if self.skip_depth:
            return
        if not self.kind:
            if not data.strip():
                return
            self.kind = "body"
            self.parts = []
        if self.kind == "table_row":
            self.cell.append(data)
        else:
            self.parts.append(data)


def _hex_text(value):
    # Built-in PDF fonts use WinAnsi. Unknown glyphs are safely replaced.
    return value.encode("cp1252", "replace").hex().upper()


def _wrap(text, max_chars):
    words = text.split()
    if not words:
        return [""]
    lines = []
    current = ""
    for word in words:
        while len(word) > max_chars:
            if current:
                lines.append(current)
                current = ""
            lines.append(word[:max_chars])
            word = word[max_chars:]
        if not current:
            current = word
        elif len(current) + len(word) + 1 <= max_chars:
            current += " " + word
        else:
            lines.append(current)
            current = word
    if current:
        lines.append(current)
    return lines


def _text_op(value, x, y, size, font="F1", color="0.16 0.18 0.22"):
    return f"BT /{font} {size} Tf {color} rg 1 0 0 1 {x:.2f} {y:.2f} Tm <{_hex_text(value)}> Tj ET"


def _rect_op(x, y, width, height, color):
    return f"q {color} rg {x:.2f} {y:.2f} {width:.2f} {height:.2f} re f Q"


def _build_pages(title, blocks):
    content_width = PAGE_WIDTH - LEFT - RIGHT
    pages = [[]]
    y = PAGE_HEIGHT - TOP

    def new_page():
        nonlocal y
        pages.append([])
        y = PAGE_HEIGHT - TOP

    def ensure(height):
        nonlocal y
        if y - height < BOTTOM:
            new_page()

    pages[0].append(_text_op("DIONE  /  REPORT", LEFT, y, 8, "F2", "0.38 0.31 0.62"))
    y -= 31
    for line in _wrap(title, 48):
        ensure(28)
        pages[-1].append(_text_op(line, LEFT, y, 21, "F2", "0.10 0.12 0.17"))
        y -= 26
    pages[-1].append(_rect_op(LEFT, y - 5, content_width, 1.5, "0.42 0.32 0.72"))
    y -= 25

    for kind, text in blocks:
        if kind in {"heading", "section"}:
            size = 16 if kind == "heading" else 13
            gap = 17 if kind == "heading" else 12
            ensure(size + gap + 8)
            y -= 3
            if kind == "section":
                pages[-1].append(_rect_op(LEFT, y - 3, 3, 17, "0.42 0.32 0.72"))
            for line in _wrap(text, max(24, int(content_width / (size * 0.53)))):
                pages[-1].append(_text_op(line, LEFT + (8 if kind == "section" else 0), y, size, "F2", "0.13 0.15 0.20"))
                y -= size + 3
            y -= gap
            continue

        size = 9.5 if kind != "table_header" else 9
        indent = 12 if kind == "bullet" else 0
        lines = _wrap(text, max(36, int((content_width - indent) / (size * 0.52))))
        line_height = 14
        block_height = max(line_height + 4, len(lines) * line_height + 8)
        ensure(block_height + 4)
        if kind in {"table_header", "table_row"}:
            pages[-1].append(_rect_op(LEFT, y - block_height + 4, content_width, block_height, "0.91 0.92 0.95" if kind == "table_header" else "0.97 0.97 0.98"))
            pages[-1].append(_rect_op(LEFT, y - block_height + 4, 2, block_height, "0.72 0.69 0.82"))
        for line in lines:
            pages[-1].append(_text_op(line, LEFT + indent + 8, y, size, "F2" if kind == "table_header" else "F1"))
            y -= line_height
        y -= 8 if kind in {"table_header", "table_row"} else 5

    return pages


def _make_pdf(title, blocks):
    pages = _build_pages(title, blocks)
    objects = [None, b"", b"", b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>", b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>"]
    page_refs = []
    for page_index, commands in enumerate(pages, start=1):
        footer = f"Page {page_index} of {len(pages)}   ·   Prepared in Dione"
        commands.extend([
            _rect_op(LEFT, 34, PAGE_WIDTH - LEFT - RIGHT, 0.6, "0.83 0.84 0.87"),
            _text_op(footer, LEFT, 20, 7.5, "F1", "0.42 0.44 0.48"),
        ])
        content_id = len(objects)
        page_id = content_id + 1
        page_refs.append(page_id)
        stream = "\n".join(commands).encode("ascii")
        objects.append(b"<< /Length " + str(len(stream)).encode("ascii") + b" >>\nstream\n" + stream + b"\nendstream")
        objects.append((
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {PAGE_WIDTH} {PAGE_HEIGHT}] "
            f"/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents {content_id} 0 R >>"
        ).encode("ascii"))

    objects[1] = b"<< /Type /Catalog /Pages 2 0 R >>"
    kids = " ".join(f"{page_id} 0 R" for page_id in page_refs)
    objects[2] = f"<< /Type /Pages /Kids [{kids}] /Count {len(page_refs)} >>".encode("ascii")

    output = bytearray(b"%PDF-1.4\n% Dione report\n")
    offsets = [0]
    for object_id, body in enumerate(objects[1:], start=1):
        offsets.append(len(output))
        output.extend(f"{object_id} 0 obj\n".encode("ascii"))
        output.extend(body)
        output.extend(b"\nendobj\n")
    xref_offset = len(output)
    output.extend(f"xref\n0 {len(objects)}\n0000000000 65535 f \n".encode("ascii"))
    for offset in offsets[1:]:
        output.extend(f"{offset:010d} 00000 n \n".encode("ascii"))
    output.extend(f"trailer\n<< /Size {len(objects)} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n".encode("ascii"))
    return bytes(output), len(pages)


def create_pdf(document: str, title: str = "Report", filename: str = "report.pdf") -> dict:
    """Create a downloadable PDF from HTML or plain-text report content."""
    if not isinstance(document, str) or not document.strip():
        raise ValueError("document must contain HTML or report text.")
    if len(document) > 140_000:
        raise ValueError("The document is too large. Keep it under 140,000 characters.")
    if not isinstance(title, str) or not isinstance(filename, str):
        raise TypeError("title and filename must be text.")
    if re.search(r"\\<(?:html|body|div|h[1-6]|p|table)\b", document, re.I):
        document = re.sub(r"\\([^\w\s])", r"\1", document)
    title = re.sub(r"\s+", " ", title).strip()[:180] or "Report"
    clean_name = re.sub(r"[^A-Za-z0-9._-]+", "-", filename.strip())[:120].strip(".-") or "report.pdf"
    if not clean_name.lower().endswith(".pdf"):
        clean_name += ".pdf"

    progress("Formatting the report and building its PDF")
    parser = _ReportParser()
    parser.feed(document)
    parser.close()
    parser._finish()
    blocks = parser.blocks
    if not blocks:
        plain = re.sub(r"<[^>]*>", " ", document)
        blocks = [("body", re.sub(r"\s+", " ", plain).strip())]
    if title == "Report" and blocks and blocks[0][0] in {"heading", "section"}:
        title = blocks.pop(0)[1][:180] or title
    if not any(kind in {"heading", "section"} for kind, _ in blocks):
        blocks.insert(0, ("section", title))

    if filename.strip().lower() == "report.pdf" and title != "Report":
        stem = re.sub(r"[^A-Za-z0-9]+", "-", title).strip("-").lower()[:72] or "report"
        clean_name = f"{stem}.pdf"

    pdf, page_count = _make_pdf(title, blocks)
    folder = output_dir()
    target = folder / clean_name
    if target.exists():
        stem = clean_name[:-4]
        suffix = 2
        while target.exists():
            clean_name = f"{stem}-{suffix}.pdf"
            target = folder / clean_name
            suffix += 1
    target.write_bytes(pdf)
    download(clean_name, title=title, description="Downloadable PDF report")
    return {"ok": True, "filename": clean_name, "pages": page_count, "bytes": len(pdf)}
