"""
Writes the blank literature review matrix templates (xlsx, docx, csv; three presets) to
site/public/templates/. Licence CC BY 4.0; the xlsx and docx carry a "How to use" sheet or section
with the credit line and the page address; the CSV is the header row only (a note would break it).
Run: python3 site/scripts/make-matrix-templates.py   (needs openpyxl)
"""
import csv
import sys
import zipfile
from pathlib import Path
from xml.sax.saxutils import escape

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font
from openpyxl.utils import get_column_letter

OUT = Path(__file__).resolve().parent.parent / "public" / "templates"
PAGE = "zoteroplugins.org/literature-review-matrix"
CREDIT = (
    f"Literature review matrix template from {PAGE}, licensed CC BY 4.0 "
    "(https://creativecommons.org/licenses/by/4.0/). You may share and adapt it with this credit."
)
BIB = ["Citation", "Authors", "Title", "Source", "Year", "DOI", "Abstract"]
PRESETS = {
    "general": ["Purpose", "Method", "Sample", "Findings", "Limitations", "Notes"],
    "nursing-evidence-table": [
        "Design",
        "Level of evidence",
        "Sample and setting",
        "Intervention",
        "Outcomes",
        "Findings",
        "Limitations",
    ],
    "themes": ["Theme 1", "Theme 2", "Theme 3", "Notes"],
}
TITLES = {
    "general": "Literature review matrix",
    "nursing-evidence-table": "Literature review matrix: nursing evidence table",
    "themes": "Literature review matrix: themes",
}
HOW = [
    "One row for each study you read. Fill the first columns from the reference, then write each study in your own words under the other headings.",
    "Read down a column to compare studies, and across a row to see one study whole. The analysis is the part you write: compare, group and explain across the rows, don't summarise one row at a time.",
    f"To fill the citation columns from your reference list, paste it at {PAGE}. It runs in your browser and writes nothing for you.",
]


def widths(cols):
    return [30 if c in ("Authors", "Title", "Abstract") else 22 for c in cols]


def xlsx(name, cols):
    head = BIB + cols
    wb = Workbook()
    ws = wb.active
    ws.title = "Matrix"
    ws.append(head)
    for i, w in enumerate(widths(head), 1):
        ws.column_dimensions[get_column_letter(i)].width = w
        c = ws.cell(row=1, column=i)
        c.font = Font(bold=True)
        c.alignment = Alignment(wrap_text=True, vertical="top")
    ws.freeze_panes = "B2"
    how = wb.create_sheet("How to use")
    how.column_dimensions["A"].width = 110
    how.append(["How to use this template"])
    how["A1"].font = Font(bold=True, size=14)
    for line in HOW:
        how.append([line])
    how.append([])
    how.append([CREDIT])
    for row in how.iter_rows(min_row=2):
        row[0].alignment = Alignment(wrap_text=True, vertical="top")
    wb.properties.title = TITLES[name]
    wb.properties.creator = PAGE
    wb.properties.description = CREDIT
    wb.save(OUT / f"literature-review-matrix-{name}.xlsx")


def csv_file(name, cols):
    with open(OUT / f"literature-review-matrix-{name}.csv", "w", encoding="utf-8-sig", newline="") as f:
        csv.writer(f, quoting=csv.QUOTE_ALL, lineterminator="\r\n").writerow(BIB + cols)


W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"


def p(text, style=None, bold=False):
    ppr = f'<w:pPr><w:pStyle w:val="{style}"/></w:pPr>' if style else ""
    rpr = "<w:rPr><w:b/></w:rPr>" if bold else ""
    return f'<w:p>{ppr}<w:r>{rpr}<w:t xml:space="preserve">{escape(text)}</w:t></w:r></w:p>'


def docx(name, cols):
    head = [c for c in BIB if c != "Abstract"] + cols
    w = int(13680 / len(head))
    border = "".join(
        f'<w:{s} w:val="single" w:sz="4" w:space="0" w:color="808080"/>'
        for s in ("top", "left", "bottom", "right", "insideH", "insideV")
    )
    grid = "".join(f'<w:gridCol w:w="{w}"/>' for _ in head)

    def cell(text, bold=False):
        return (
            f'<w:tc><w:tcPr><w:tcW w:w="{w}" w:type="dxa"/></w:tcPr>{p(text, bold=bold)}</w:tc>'
        )

    rows = (
        '<w:tr><w:trPr><w:tblHeader/></w:trPr>' + "".join(cell(c, True) for c in head) + "</w:tr>"
        + "".join("<w:tr>" + "".join(cell("") for _ in head) + "</w:tr>" for _ in range(3))
    )
    table = (
        f'<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>{border}</w:tblBorders>'
        f'<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>{grid}</w:tblGrid>{rows}</w:tbl>'
    )
    body = (
        p(TITLES[name], "Heading1")
        + p("How to use", "Heading2")
        + "".join(p(t) for t in HOW)
        + p(CREDIT)
        + table
        + p("")
    )
    sect = (
        '<w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/>'
        '<w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>'
    )
    document = (
        f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="{W}"><w:body>{body}{sect}</w:body></w:document>'
    )
    styles = (
        f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="{W}">'
        '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault>'
        '<w:pPrDefault><w:pPr><w:spacing w:after="120"/></w:pPr></w:pPrDefault></w:docDefaults>'
        '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
        '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/>'
        '<w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style>'
        '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/>'
        '<w:pPr><w:keepNext/><w:spacing w:before="200" w:after="80"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style>'
        "</w:styles>"
    )
    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
        '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
        "</Types>"
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
        "</Relationships>"
    )
    doc_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
        "</Relationships>"
    )
    core = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
        'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" '
        'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
        f"<dc:title>{escape(TITLES[name])}</dc:title><dc:creator>{PAGE}</dc:creator>"
        f"<dc:description>{escape(CREDIT)}</dc:description></cp:coreProperties>"
    )
    path = OUT / f"literature-review-matrix-{name}.docx"
    # A fixed timestamp keeps the file the same every run.
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for n, data in [
            ("[Content_Types].xml", content_types),
            ("_rels/.rels", rels),
            ("word/document.xml", document),
            ("word/_rels/document.xml.rels", doc_rels),
            ("word/styles.xml", styles),
            ("docProps/core.xml", core),
        ]:
            info = zipfile.ZipInfo(n, date_time=(2026, 12, 12, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, data)


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    for key, cols in PRESETS.items():
        xlsx(key, cols)
        docx(key, cols)
        csv_file(key, cols)
    print("wrote", len(list(OUT.iterdir())), "files to", OUT, file=sys.stderr)
