"""Recheck model-written text in sealed v4 files, without regenerating an old report."""
import csv
import io
import json
from contextlib import closing
from zipfile import BadZipFile

from ..contracts import Invalid
from .analysis import Analysis


def _text_cells(content, metadata):
    # Header text, units, title and limitations are recorded in the note.
    # Remaining columns in the old format are program-produced numbers.
    fmt = metadata["format"]
    if fmt=="json":
        for table in json.loads(content)["tables"]:
            keys = [col["key"] for col in table["columns"] if col["type"]=="text"]
            for row in table["rows"]:
                yield from (row.get(key) for key in keys)
        return
    if fmt=="csv":
        cols = metadata["columns"][0]["columns"]
        indexes = [i for i,c in enumerate(cols) if c["type"]=="text"]
        reader = csv.reader(io.StringIO(content.decode("utf-8-sig"),newline=""),strict=True)
        next(reader,None)
        for row in reader:
            yield from (row[i] for i in indexes)
        return
    if fmt!="xlsx":
        raise Invalid("旧分析格式无法核实，请重新生成")
    from openpyxl import load_workbook
    with closing(load_workbook(io.BytesIO(content),read_only=True,keep_links=False)) as workbook:
        for table in metadata["columns"]:
            indexes = [i for i,c in enumerate(table["columns"]) if c["type"]=="text"]
            for row in workbook[table["name"]].iter_rows(min_row=2,values_only=True):
                yield from (row[i] for i in indexes)


def verify_text(sources, content, note):
    """Called only after authorizing the inputs and checking both original file digests."""
    check = Analysis(sources).narrative
    try:
        metadata = json.loads(note)
        check(metadata["title"])
        check(metadata["limitations"])
        for table in metadata["columns"]:
            check(table["name"])
            for column in table["columns"]:
                for field in ("key","label","unit"):
                    check(column.get(field,""))
        for cell in _text_cells(content,metadata):
            if cell is not None:
                check(cell)
    except (Invalid,ValueError,TypeError,IndexError,KeyError,csv.Error,BadZipFile):
        raise Invalid("旧分析中的文字无法按当前导出范围核实，请重新生成") from None
