"""Build the small Office corpus lib/publish/copilot/Brief.spec.ts runs against.

Real .pptx/.docx files, because the tests assert facts only a genuine extraction produces, such as
the anchor universe. Uses the python-pptx and python-docx that extraction already depends on.

    python py/make_test_fixture.py <source directory>
"""

import sys
from pathlib import Path

from docx import Document
from pptx import Presentation
from pptx.util import Inches

DECK_SLIDES = [
    ("Phasing", "Three phases, ending 2027-Q1"),
    ("Budget", "Budget held at EUR 1.2M"),
    ("Risks", "Security review still open"),
    ("Timeline", "Phase 1 approved in March"),
    ("Owners", "Steering group signs off"),
]


def write_deck(path: Path, slides: list[tuple[str, str]], blank_slides: int = 0) -> None:
    presentation = Presentation()
    title_only_layout = presentation.slide_layouts[5]
    for title_text, body_text in slides:
        slide = presentation.slides.add_slide(title_only_layout)
        slide.shapes.title.text = title_text
        textbox = slide.shapes.add_textbox(Inches(1), Inches(2), Inches(8), Inches(1))
        textbox.text_frame.text = body_text
    # Text-free slides still get a "=== Slide N ===" header, but chunking drops them, so the
    # search-visible anchor range is shorter than the deck: the anchor-ceiling tests need that shape.
    blank_layout = presentation.slide_layouts[6]
    for _ in range(blank_slides):
        presentation.slides.add_slide(blank_layout)
    path.parent.mkdir(parents=True, exist_ok=True)
    presentation.save(str(path))


def write_pdf(path: Path, page_count: int) -> None:
    """A minimal multi-page PDF, hand-assembled (no PDF writer is in the venv; pdftotext accepts it).

    Longer than the deck, so a long PDF can be shown not to vouch for a slide number.
    """
    page_object_ids = [4 + index * 2 for index in range(page_count)]
    parts = [
        f"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        "2 0 obj\n<< /Type /Pages /Kids [" + " ".join(f"{i} 0 R" for i in page_object_ids) + f"] /Count {page_count} >>\nendobj\n",
        "3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    ]
    for page_number, page_id in enumerate(page_object_ids, start=1):
        stream = f"BT /F1 24 Tf 72 700 Td (Report page {page_number}) Tj ET"
        parts.append(
            f"{page_id} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            f"/Resources << /Font << /F1 3 0 R >> >> /Contents {page_id + 1} 0 R >>\nendobj\n"
        )
        parts.append(f"{page_id + 1} 0 obj\n<< /Length {len(stream)} >>\nstream\n{stream}\nendstream\nendobj\n")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(("%PDF-1.4\n" + "".join(parts) + "trailer\n<< /Root 1 0 R /Size 99 >>\n%%EOF\n").encode("latin-1"))


def write_document(path: Path, paragraphs: list[str]) -> None:
    document = Document()
    for paragraph_text in paragraphs:
        document.add_paragraph(paragraph_text)
    path.parent.mkdir(parents=True, exist_ok=True)
    document.save(str(path))


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    source_root = Path(sys.argv[1])
    write_deck(source_root / "Migration" / "Deck.pptx", DECK_SLIDES)
    write_deck(source_root / "Migration" / "Vendor review [conf].pptx", [("Scoring", "Vendor A scored 8")])
    write_deck(source_root / "Migration" / "Chart deck.pptx", [("Overview", "Context for the charts"), ("Detail", "More context")], blank_slides=2)
    # 12 pages against the 5-slide deck: a card bundling both must not accept "slide 9".
    write_pdf(source_root / "Finance" / "Report.pdf", 12)
    write_document(source_root / "Finance" / "Budget note.docx", ["The migration budget is EUR 1.2M for 2026."])
    print(f"fixtures written under {source_root}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
