"""Format workbook Verifikasi PW dengan warna baris statis.

Script ini sengaja menggunakan fill sel langsung (bukan conditional formatting)
agar warna tetap tampil di Excel maupun WPS Office.
"""

from __future__ import annotations

import argparse
from collections import Counter
from copy import copy
from pathlib import Path
import re
import unicodedata

from openpyxl import load_workbook
from openpyxl.styles import PatternFill
from openpyxl.worksheet.views import Selection

BASE_DIR = Path(__file__).resolve().parent
DEFAULT_INPUT = BASE_DIR / "Verifikasi PW - Status - Fixed v2.xlsx"
DEFAULT_OUTPUT = BASE_DIR / "Verifikasi PW - Status - Static.xlsx"

STATUS_COLORS = {
    "Cocok": "C6E0B4",
    "Perlu Review": "FFEB9C",
    "Tidak Ditemukan": "FFC7CE",
}
EMPLOYMENT_COLORS = {
    "Sesuai": "E2F0D9",
    "Belum Sesuai": "FFC7CE",
    "Tidak Ditemukan": "D9E1F2",
}


def normalize(value: object) -> str:
    text = "" if value is None else str(value)
    text = unicodedata.normalize("NFKC", text)
    text = "".join(char for char in text if unicodedata.category(char) != "Cf")
    return re.sub(r"\s+", " ", text).strip()


def find_header_column(ws, header_name: str) -> int:
    target = normalize(header_name).casefold()
    for cell in ws[1]:
        if normalize(cell.value).casefold() == target:
            return cell.column
    raise ValueError(f"Kolom '{header_name}' tidak ditemukan di sheet '{ws.title}'.")


def reset_sheet_view(ws, freeze_header: bool = True) -> None:
    ws.sheet_view.topLeftCell = "A1"
    ws.sheet_view.zoomScale = 100
    if freeze_header:
        ws.freeze_panes = "A2"
    if ws.sheet_view.pane is not None:
        ws.sheet_view.pane.topLeftCell = "A2"
        ws.sheet_view.pane.activePane = "bottomLeft"
        ws.sheet_view.selection = [
            Selection(pane="bottomLeft", activeCell="A2", sqref="A2")
        ]
    else:
        ws.sheet_view.selection = [Selection(activeCell="A2", sqref="A2")]


def format_workbook(input_path: Path, output_path: Path) -> dict[str, int]:
    if not input_path.exists():
        raise FileNotFoundError(f"File input tidak ditemukan: {input_path}")
    if input_path.resolve() == output_path.resolve():
        raise ValueError("File output harus berbeda dari file input.")

    wb = load_workbook(input_path)
    if "Data GTK" not in wb.sheetnames:
        raise ValueError("Sheet 'Data GTK' tidak ditemukan.")

    ws = wb["Data GTK"]
    status_column = find_header_column(ws, "Status")
    employment_column = find_header_column(ws, "Cek Status Kepegawaian")

    # Hapus conditional formatting agar tidak menimpa fill statis.
    ws.conditional_formatting._cf_rules.clear()

    status_counts: Counter[str] = Counter()
    employment_counts: Counter[str] = Counter()
    unknown_status: Counter[str] = Counter()

    for row_number in range(2, ws.max_row + 1):
        status = normalize(ws.cell(row_number, status_column).value)
        employment = normalize(ws.cell(row_number, employment_column).value)
        status_counts[status] += 1
        employment_counts[employment] += 1

        row_color = STATUS_COLORS.get(status)
        if row_color is None:
            unknown_status[status] += 1
            row_color = "FFFFFF"

        for column in range(1, ws.max_column + 1):
            cell = ws.cell(row_number, column)
            cell.fill = PatternFill(fill_type="solid", fgColor=row_color)

            font = copy(cell.font)
            font.color = "000000"
            if column in (status_column, employment_column):
                font.bold = True
            cell.font = font

        # Sel pemeriksaan status kepegawaian memakai warna tambahan.
        employment_color = EMPLOYMENT_COLORS.get(employment)
        if employment_color:
            ws.cell(row_number, employment_column).fill = PatternFill(
                fill_type="solid", fgColor=employment_color
            )

    if unknown_status:
        details = ", ".join(f"{key or '(kosong)'}: {value}" for key, value in unknown_status.items())
        raise ValueError(f"Status tidak dikenal: {details}")

    # Filter, tampilan, dan lebar kolom.
    last_column = ws.max_column
    ws.auto_filter.ref = f"A1:{ws.cell(1, last_column).column_letter}{ws.max_row}"
    reset_sheet_view(ws, freeze_header=True)

    # Pastikan seluruh baris data terlihat.
    for row_number in range(2, ws.max_row + 1):
        ws.row_dimensions[row_number].hidden = False

    wb.active = wb.sheetnames.index("Data GTK")
    if wb.views:
        wb.views[0].activeTab = wb.sheetnames.index("Data GTK")
        wb.views[0].firstSheet = 0

    output_path.parent.mkdir(parents=True, exist_ok=True)
    wb.save(output_path)

    # Validasi hasil.
    check = load_workbook(output_path, data_only=False, read_only=False)
    check_ws = check["Data GTK"]
    assert check_ws.max_row == ws.max_row
    assert check_ws.max_column == ws.max_column
    assert not check_ws.conditional_formatting._cf_rules
    assert check_ws.sheet_view.topLeftCell == "A1"
    assert check_ws.sheet_view.selection[0].activeCell == "A2"

    verified_status: Counter[str] = Counter()
    for row_number in range(2, check_ws.max_row + 1):
        status = normalize(check_ws.cell(row_number, status_column).value)
        verified_status[status] += 1
        expected_color = STATUS_COLORS[status]
        assert check_ws.cell(row_number, 1).fill.fgColor.rgb[-6:] == expected_color
        assert check_ws.cell(row_number, status_column).font.color.rgb[-6:] == "000000"
        assert check_ws.cell(row_number, status_column).font.bold is True
    assert verified_status == status_counts
    check.close()

    return {
        "baris_data": ws.max_row - 1,
        "cocok": status_counts["Cocok"],
        "perlu_review": status_counts["Perlu Review"],
        "tidak_ditemukan": status_counts["Tidak Ditemukan"],
        "status_sesuai": employment_counts["Sesuai"],
        "status_belum_sesuai": employment_counts["Belum Sesuai"],
        "status_tidak_ditemukan": employment_counts["Tidak Ditemukan"],
    }


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Menerapkan warna baris statis pada sheet Data GTK."
    )
    parser.add_argument("input", nargs="?", type=Path, default=DEFAULT_INPUT)
    parser.add_argument("output", nargs="?", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args()

    summary = format_workbook(args.input, args.output)
    print(f"Output: {args.output}")
    for key, value in summary.items():
        print(f"{key}: {value}")


if __name__ == "__main__":
    main()
