"""Verifikasi perbandingan Data Google Form dengan Data Manajemen Dinas.

Output default: PW - Hasil Verifikasi.xlsx
"""

from __future__ import annotations

import argparse
import re
import unicodedata
from collections import Counter, defaultdict
from copy import copy
from datetime import date, datetime
from pathlib import Path

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

BASE_DIR = Path(__file__).resolve().parent
DEFAULT_INPUT = BASE_DIR / "PW.xlsx"
DEFAULT_OUTPUT = BASE_DIR / "PW - Hasil Verifikasi.xlsx"
TARGET_STATUS = "PPPK Paruh Waktu"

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


def text(value) -> str:
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return str(value)


def digits(value) -> str:
    return re.sub(r"\D", "", text(value))


def norm(value) -> str:
    value = unicodedata.normalize("NFKC", text(value))
    value = "".join(ch for ch in value if unicodedata.category(ch) != "Cf")
    return re.sub(r"\s+", " ", value).strip().upper()


def key(value) -> str:
    return re.sub(r"[^A-Z0-9]", "", norm(value))


def name_key(value) -> str:
    value = norm(value)
    patterns = [
        r",?\s*GR\.?\s*$",
        r",?\s*S\.?\s*P\.?\s*D\.?\s*K?\.?\s*$",
        r",?\s*S\.?\s*PD\.?\s*K?\.?\s*$",
        r",?\s*S\.?\s*M\.?\s*$",
        r",?\s*S\.?\s*SI\.?\s*$",
        r",?\s*S\.?\s*SOS\.?\s*$",
        r",?\s*S\.?\s*E\.?\s*$",
        r",?\s*S\.?\s*KOM\.?\s*$",
        r",?\s*S\.?\s*ST\.?\s*$",
        r",?\s*S\.?\s*T\.?\s*$",
        r",?\s*A\.?\s*MD\.?\s*$",
        r",?\s*SS\.?\s*$",
        r",?\s*M\.?\s*M\.?\s*$",
        r",?\s*M\.?\s*PD\.?\s*$",
        r",?\s*S\.?\s*TP\.?\s*$",
    ]
    changed = True
    while changed:
        changed = False
        for pattern in patterns:
            new_value = re.sub(pattern, "", value, flags=re.IGNORECASE)
            if new_value != value:
                value = new_value
                changed = True
    return key(value.strip(" ,"))


def region_key(value) -> str:
    value = norm(value)
    value = re.sub(r"^KAB(?:UPATEN)?\.?\s+", "", value)
    value = re.sub(r"^KOTA\s+", "", value)
    return key(value)


def school_key(value) -> str:
    value = re.sub(r"\([^)]*\)", "", norm(value))
    value = re.sub(r"\(FULL\).*$", "", value)
    value = re.sub(r"\bNEGRI\b", "NEGERI", value)
    replacements = [
        (r"\bSEKOLAH MENENGAH KEJURUAN\s*(?:\(SMK\)\s*)?NEGERI\b", "SMK NEGERI"),
        (r"\bSEKOLAH MENENGAH ATAS\s*(?:\(SMA\)\s*)?NEGERI\b", "SMA NEGERI"),
        (r"\bSEKOLAH LUAR BIASA\s*(?:\(SLB\)\s*)?NEGERI\b", "SLB NEGERI"),
        (r"\bSEKOLAH MENENGAH PERTAMA\s*(?:\(SMP\)\s*)?NEGERI\b", "SMP NEGERI"),
        (r"\bSEKOLAH DASAR\s*(?:\(SD\)\s*)?NEGERI\b", "SD NEGERI"),
        (r"\bSEKOLAH MENENGAH KEJURUAN\s*(?:\(SMK\)\s*)?SWASTA\b", "SMK SWASTA"),
        (r"\bSEKOLAH MENENGAH ATAS\s*(?:\(SMA\)\s*)?SWASTA\b", "SMA SWASTA"),
    ]
    for pattern, replacement in replacements:
        value = re.sub(pattern, replacement, value)
    for old, new in [
        ("SMA NEGERI", "SMAN"),
        ("SMK NEGERI", "SMKN"),
        ("SLB NEGERI", "SLBN"),
        ("SMP NEGERI", "SMPN"),
        ("SD NEGERI", "SDN"),
        ("SMA SWASTA", "SMAS"),
        ("SMK SWASTA", "SMKS"),
    ]:
        value = re.sub(r"\b" + old + r"\b", new, value)
    value = re.sub(r"\b(SMA|SMK|SLB|SMP|SD)\s*N\s*", r"\1N ", value)
    value = re.sub(r"\b0+(\d+)\b", r"\1", value)
    return key(value)


def date_variants(value) -> set[str]:
    if isinstance(value, datetime):
        return {value.date().isoformat()}
    if isinstance(value, date):
        return {value.isoformat()}
    raw = norm(value)
    if not raw:
        return {""}
    variants: set[str] = set()
    for fmt in ("%Y-%m-%d", "%d/%m/%Y", "%d-%m-%Y", "%Y/%m/%d", "%m/%d/%Y"):
        try:
            parsed = datetime.strptime(raw, fmt).date()
        except ValueError:
            continue
        variants.add(parsed.isoformat())
        if parsed.day != parsed.month:
            try:
                swapped = parsed.replace(month=parsed.day, day=parsed.month)
                variants.add(swapped.isoformat())
            except ValueError:
                pass
    return variants or {raw}


def date_key(value) -> str:
    return sorted(date_variants(value))[0]


def date_match(left, right) -> bool:
    return bool(date_variants(left) & date_variants(right))


def document_key(value) -> str:
    value = re.sub(r"^NOMOR\s*:?\s*", "", norm(value))
    return key(value)


def kecamatan_key(value) -> str:
    value = re.sub(r"^KECAMATAN\s+", "", norm(value))
    return key(value)


def display_date(value) -> str:
    if isinstance(value, datetime):
        return value.strftime("%d/%m/%Y")
    if isinstance(value, date):
        return value.strftime("%d/%m/%Y")
    parsed = date_key(value)
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", parsed):
        return datetime.strptime(parsed, "%Y-%m-%d").strftime("%d/%m/%Y")
    return text(value)


def phone_key(value) -> str:
    value = digits(value)
    if value.startswith("62"):
        value = "0" + value[2:]
    elif value.startswith("8") and len(value) <= 13:
        value = "0" + value
    return value


def phone_match(left, right) -> bool:
    left, right = phone_key(left), phone_key(right)
    if not left or not right:
        return not left and not right
    if left == right:
        return True
    if min(len(left), len(right)) >= 9 and (left.endswith(right) or right.endswith(left)):
        return True
    return False


def jabatan_match(google_value, management_row: dict) -> bool:
    google = norm(google_value)
    google = re.sub(r"^GURU\s+", "", google)
    candidates = [
        management_row["Jabatan PTK"],
        management_row["Mata Pelajaran Diajarkan"],
    ]
    for candidate in candidates:
        candidate = norm(candidate)
        candidate = re.sub(r"^GURU\s+", "", candidate)
        if google and candidate and key(google) == key(candidate):
            return True
    return False


def read_records(ws) -> tuple[dict[str, int], list[dict]]:
    rows = ws.iter_rows(values_only=True)
    headers = [norm(value) for value in next(rows)]
    idx = {header: position for position, header in enumerate(headers)}
    records = []
    for row_number, row in enumerate(rows, 2):
        if not any(value is not None and text(value).strip() for value in row):
            continue
        records.append({"row": row_number, "values": row})
    return idx, records


def style_header(ws, columns: int) -> None:
    for cell in ws[1][:columns]:
        cell.fill = PatternFill("solid", fgColor="1F4E78")
        cell.font = Font(color="FFFFFF", bold=True)
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    ws.row_dimensions[1].height = 34


def set_widths(ws, widths: dict[int, float]) -> None:
    for column, width in widths.items():
        ws.column_dimensions[get_column_letter(column)].width = width


def add_title(ws, title: str, subtitle: str, last_col: int = 6) -> None:
    ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=last_col)
    ws.cell(1, 1, title)
    ws.cell(1, 1).font = Font(size=16, bold=True, color="FFFFFF")
    ws.cell(1, 1).fill = PatternFill("solid", fgColor="1F4E78")
    ws.cell(1, 1).alignment = Alignment(horizontal="center", vertical="center")
    ws.row_dimensions[1].height = 30
    ws.merge_cells(start_row=2, start_column=1, end_row=2, end_column=last_col)
    ws.cell(2, 1, subtitle)
    ws.cell(2, 1).font = Font(italic=True, color="595959")
    ws.cell(2, 1).alignment = Alignment(wrap_text=True, vertical="center")
    ws.row_dimensions[2].height = 32


def verify(input_path: Path, output_path: Path) -> dict:
    if not input_path.exists():
        raise FileNotFoundError(f"File input tidak ditemukan: {input_path}")

    source = load_workbook(input_path, data_only=True, read_only=True)
    required_sheets = {"Data Manajemen Dinas", "Data Google Form"}
    if not required_sheets.issubset(set(source.sheetnames)):
        raise ValueError("Workbook harus memiliki sheet Data Manajemen Dinas dan Data Google Form.")

    idx_m, management_records = read_records(source["Data Manajemen Dinas"])
    idx_g, google_records = read_records(source["Data Google Form"])
    source.close()

    required_management = ["NAMA", "NIK", "NIP", "TEMPAT TUGAS", "NPSN", "KABUPATEN/KOTA", "KECAMATAN", "SK PENGANGKATAN", "TMT PENGANGKATAN", "JABATAN PTK", "MATA PELAJARAN DIAJARKAN", "STATUS KEPEGAWAIAN"]
    required_google = ["NAMA PPPK PW", "NIK PPPK PW", "NIP PPPK PW", "NOMOR HP AKTIF", "NOMOR SK PENGANGKATAN PPPK PW", "TMT SK PENGANGKATAN PPPK PW", "MAPEL YANG DIAJARKAN", "KABUPATEN/KOTA", "KECAMATAN", "NAMA SATUAN PENDIDIKAN", "NPSN"]
    missing_m = [header for header in required_management if header not in idx_m]
    missing_g = [header for header in required_google if header not in idx_g]
    if missing_m or missing_g:
        raise ValueError(f"Kolom wajib tidak ditemukan. Manajemen={missing_m}, Google Form={missing_g}")

    # Record Manajemen ternormalisasi.
    management: list[dict] = []
    for record in management_records:
        row = record["values"]
        item = {
            "row": record["row"],
            "Nama": text(row[idx_m["NAMA"]]),
            "NIK": digits(row[idx_m["NIK"]]),
            "NIP": digits(row[idx_m["NIP"]]),
            "No HP": text(row[idx_m["NOMOR HP"]]),
            "SK Pengangkatan": text(row[idx_m["SK PENGANGKATAN"]]),
            "TMT Pengangkatan": row[idx_m["TMT PENGANGKATAN"]],
            "Jabatan PTK": text(row[idx_m["JABATAN PTK"]]),
            "Mata Pelajaran Diajarkan": text(row[idx_m["MATA PELAJARAN DIAJARKAN"]]),
            "Kabupaten/Kota": text(row[idx_m["KABUPATEN/KOTA"]]),
            "Kecamatan": text(row[idx_m["KECAMATAN"]]),
            "Sekolah": text(row[idx_m["TEMPAT TUGAS"]]),
            "NPSN": digits(row[idx_m["NPSN"]]),
            "Status Kepegawaian": text(row[idx_m["STATUS KEPEGAWAIAN"]]),
        }
        item["_name"] = name_key(item["Nama"])
        item["_school"] = school_key(item["Sekolah"])
        item["_region"] = region_key(item["Kabupaten/Kota"])
        management.append(item)

    nik_map: dict[str, list[dict]] = defaultdict(list)
    nip_map: dict[str, list[dict]] = defaultdict(list)
    name_school_map: dict[tuple[str, str], list[dict]] = defaultdict(list)
    name_npsn_map: dict[tuple[str, str], list[dict]] = defaultdict(list)
    for item in management:
        if len(item["NIK"]) == 16:
            nik_map[item["NIK"]].append(item)
        if len(item["NIP"]) == 18:
            nip_map[item["NIP"]].append(item)
        if item["_name"] and item["_school"]:
            name_school_map[(item["_name"], item["_school"])].append(item)
        if item["_name"] and item["NPSN"]:
            name_npsn_map[(item["_name"], item["NPSN"])].append(item)

    # Duplikasi ID Google Form.
    google_nik_counts = Counter()
    google_nip_counts = Counter()
    for record in google_records:
        row = record["values"]
        nik = digits(row[idx_g["NIK PPPK PW"]])
        nip = digits(row[idx_g["NIP PPPK PW"]])
        if len(nik) == 18 and len(nip) == 16:
            nik, nip = nip, nik
        if nik:
            google_nik_counts[nik] += 1
        if nip:
            google_nip_counts[nip] += 1

    duplicate_rows: list[list] = []
    verification_rows: list[list] = []
    difference_rows: list[list] = []
    not_found_rows: list[list] = []
    method_counts: Counter[str] = Counter()
    result_counts: Counter[str] = Counter()
    employment_counts: Counter[str] = Counter()
    field_difference_counts: Counter[str] = Counter()

    critical_fields = {"Nama", "NIK", "NIP", "SK Pengangkatan", "TMT Pengangkatan", "NPSN", "Sekolah", "Status Kepegawaian"}

    for record in google_records:
        row = record["values"]
        g = {
            "row": record["row"],
            "Timestamp": text(row[idx_g["TIMESTAMP"]]),
            "Nama": text(row[idx_g["NAMA PPPK PW"]]),
            "NIK": digits(row[idx_g["NIK PPPK PW"]]),
            "NIP": digits(row[idx_g["NIP PPPK PW"]]),
            "No HP": text(row[idx_g["NOMOR HP AKTIF"]]),
            "SK Pengangkatan": text(row[idx_g["NOMOR SK PENGANGKATAN PPPK PW"]]),
            "TMT Pengangkatan": row[idx_g["TMT SK PENGANGKATAN PPPK PW"]],
            "Mapel": text(row[idx_g["MAPEL YANG DIAJARKAN"]]),
            "Kabupaten/Kota": text(row[idx_g["KABUPATEN/KOTA"]]),
            "Kecamatan": text(row[idx_g["KECAMATAN"]]),
            "Sekolah": text(row[idx_g["NAMA SATUAN PENDIDIKAN"]]),
            "NPSN": digits(row[idx_g["NPSN"]]),
        }
        g["_name"] = name_key(g["Nama"])
        g["_school"] = school_key(g["Sekolah"])
        g["_region"] = region_key(g["Kabupaten/Kota"])

        swap_note = False
        if len(g["NIK"]) == 18 and len(g["NIP"]) == 16:
            g["NIK"], g["NIP"] = g["NIP"], g["NIK"]
            swap_note = True

        if google_nik_counts[g["NIK"]] > 1:
            duplicate_rows.append(["NIK", g["NIK"], google_nik_counts[g["NIK"]], g["row"], g["Nama"], g["NIP"], g["Sekolah"]])
        if google_nip_counts[g["NIP"]] > 1:
            duplicate_rows.append(["NIP", g["NIP"], google_nip_counts[g["NIP"]], g["row"], g["Nama"], g["NIK"], g["Sekolah"]])

        match = None
        method = "Tidak Ditemukan"
        candidates_note = ""

        # 1. NIK exact.
        nik_candidates = nik_map.get(g["NIK"], []) if len(g["NIK"]) == 16 else []
        if len(nik_candidates) == 1:
            match = nik_candidates[0]
            method = "NIK"
        elif len(nik_candidates) > 1:
            narrowed = [item for item in nik_candidates if g["NIP"] and item["NIP"] == g["NIP"]]
            if len(narrowed) == 1:
                match = narrowed[0]
                method = "NIK + NIP"
            else:
                candidates_note = f"NIK ambigu: {len(nik_candidates)} kandidat"

        # 2. NIP exact.
        if match is None:
            nip_candidates = nip_map.get(g["NIP"], []) if len(g["NIP"]) == 18 else []
            if len(nip_candidates) == 1:
                match = nip_candidates[0]
                method = "NIP"
            elif len(nip_candidates) > 1:
                narrowed = [item for item in nip_candidates if g["NIK"] and item["NIK"] == g["NIK"]]
                if not narrowed:
                    narrowed = [item for item in nip_candidates if g["_name"] == item["_name"] and g["_school"] == item["_school"]]
                if len(narrowed) == 1:
                    match = narrowed[0]
                    method = "NIP + Identitas"
                else:
                    candidates_note = f"NIP ambigu: {len(nip_candidates)} kandidat"

        # 3. Nama + sekolah/NPSN.
        if match is None:
            fallback: dict[int, dict] = {}
            for item in name_school_map.get((g["_name"], g["_school"]), []):
                fallback[item["row"]] = item
            for item in name_npsn_map.get((g["_name"], g["NPSN"]), []):
                fallback[item["row"]] = item
            if len(fallback) == 1:
                match = next(iter(fallback.values()))
                method = "Nama + Sekolah/NPSN"
            elif len(fallback) > 1:
                candidates_note = f"Nama+sekolah ambigu: {len(fallback)} kandidat"

        differences: list[str] = []
        critical_difference = False
        notes: list[str] = []
        if candidates_note:
            notes.append(candidates_note)
        if swap_note:
            notes.append("NIK dan NIP pada sumber tertukar; nilai ditukar untuk pencocokan")

        if match is None:
            result = "Tidak Ditemukan"
            employment_status = "Tidak Ditemukan"
            employment_check = "Tidak Ditemukan"
            method_counts["Tidak Ditemukan"] += 1
            not_found_rows.append([
                g["row"], g["Nama"], g["NIK"], g["NIP"], g["Sekolah"], g["Kabupaten/Kota"],
                g["NPSN"], candidates_note or "Tidak ditemukan kandidat",
            ])
            m_values = {field: "" for field in ["Nama", "NIK", "NIP", "Status Kepegawaian"]}
            management_row = ""
        else:
            m = match
            management_row = m["row"]
            employment_status = m["Status Kepegawaian"] or "(kosong)"
            employment_check = "Sesuai" if norm(m["Status Kepegawaian"]) == norm(TARGET_STATUS) else "Belum Sesuai"
            method_counts[method] += 1

            tmt_exact = date_key(g["TMT Pengangkatan"]) == date_key(m["TMT Pengangkatan"])
            tmt_possible = date_match(g["TMT Pengangkatan"], m["TMT Pengangkatan"])
            comparisons = [
                ("Nama", g["Nama"], m["Nama"], g["_name"] == m["_name"], "Identitas"),
                ("NIK", g["NIK"], m["NIK"], (not g["NIK"] and not m["NIK"]) or g["NIK"] == m["NIK"], "Identitas"),
                ("NIP", g["NIP"], m["NIP"], (not g["NIP"] and not m["NIP"]) or g["NIP"] == m["NIP"], "Identitas"),
                ("No HP", g["No HP"], m["No HP"], phone_match(g["No HP"], m["No HP"]), "Kontak"),
                ("SK Pengangkatan", g["SK Pengangkatan"], m["SK Pengangkatan"], document_key(g["SK Pengangkatan"]) == document_key(m["SK Pengangkatan"]), "Administrasi"),
                ("TMT Pengangkatan", display_date(g["TMT Pengangkatan"]), display_date(m["TMT Pengangkatan"]), tmt_possible, "Administrasi"),
                ("Mapel/Jabatan", g["Mapel"], m["Jabatan PTK"], jabatan_match(g["Mapel"], m), "Jabatan"),
                ("Kabupaten/Kota", g["Kabupaten/Kota"], m["Kabupaten/Kota"], g["_region"] == m["_region"], "Wilayah"),
                ("Kecamatan", g["Kecamatan"], m["Kecamatan"], kecamatan_key(g["Kecamatan"]) == kecamatan_key(m["Kecamatan"]), "Wilayah"),
                ("Sekolah", g["Sekolah"], m["Sekolah"], g["_school"] == m["_school"], "Penempatan"),
                ("NPSN", g["NPSN"], m["NPSN"], (not g["NPSN"] and not m["NPSN"]) or g["NPSN"] == m["NPSN"], "Penempatan"),
                ("Status Kepegawaian", TARGET_STATUS, m["Status Kepegawaian"], employment_check == "Sesuai", "Kepegawaian"),
            ]
            for field, google_value, management_value, equal, category in comparisons:
                if equal:
                    continue
                differences.append(field)
                field_difference_counts[field] += 1
                if field in critical_fields:
                    critical_difference = True
                difference_rows.append([
                    g["row"], g["Nama"], g["NIK"], method, management_row, m["Nama"], field,
                    google_value or "(kosong)", management_value or "(kosong)", category,
                ])

            if method in {"Nama + Sekolah/NPSN", "NIP + Identitas"}:
                notes.append("Pencocokan fallback, perlu diperiksa")
            if tmt_possible and not tmt_exact:
                notes.append("TMT Pengangkatan cocok jika format tanggal GG/BB ditukar dengan BB/GG")
            if employment_check == "Belum Sesuai":
                notes.append(f"Status kepegawaian belum {TARGET_STATUS}")
            if critical_difference:
                notes.append("Terdapat selisih field penting")

            result = "Perlu Review" if critical_difference or method in {"Nama + Sekolah/NPSN", "NIP + Identitas"} else "Cocok"
            m_values = m

        result_counts[result] += 1
        employment_counts[employment_check] += 1
        verification_rows.append([
            g["row"], g["Timestamp"], g["Nama"], g["NIK"], g["NIP"], g["No HP"], g["SK Pengangkatan"],
            display_date(g["TMT Pengangkatan"]), g["Mapel"], g["Kabupaten/Kota"], g["Kecamatan"], g["Sekolah"], g["NPSN"],
            result, method, management_row, m_values.get("Nama", ""), m_values.get("NIK", ""), m_values.get("NIP", ""),
            employment_status, employment_check, len(differences), "; ".join(differences) if differences else "-",
            "; ".join(notes) if notes else "-",
        ])

    # Workbook output.
    wb = Workbook()
    ws_summary = wb.active
    ws_summary.title = "Ringkasan"
    ws_result = wb.create_sheet("Hasil Verifikasi")
    ws_missing = wb.create_sheet("Tidak Ditemukan")
    ws_diff = wb.create_sheet("Selisih Data")
    ws_dup = wb.create_sheet("Duplikat ID")

    result_headers = [
        "Baris Google Form", "Timestamp", "Nama Google Form", "NIK Google Form", "NIP Google Form", "No HP",
        "SK Pengangkatan", "TMT Pengangkatan", "Mapel", "Kabupaten/Kota", "Kecamatan", "Sekolah", "NPSN",
        "Hasil", "Metode", "Baris Manajemen", "Nama Manajemen", "NIK Manajemen", "NIP Manajemen",
        "Status Kepegawaian", "Cek Status Kepegawaian", "Jumlah Selisih", "Selisih Kolom", "Catatan",
    ]
    ws_result.append(result_headers)
    for row in verification_rows:
        ws_result.append(row)
    style_header(ws_result, len(result_headers))
    ws_result.freeze_panes = "A2"
    ws_result.auto_filter.ref = f"A1:X{ws_result.max_row}"
    set_widths(ws_result, {
        1: 16, 2: 22, 3: 36, 4: 20, 5: 22, 6: 18, 7: 36, 8: 16, 9: 32, 10: 24, 11: 24,
        12: 40, 13: 14, 14: 18, 15: 30, 16: 18, 17: 36, 18: 20, 19: 22, 20: 28, 21: 26,
        22: 14, 23: 52, 24: 64,
    })
    for row in ws_result.iter_rows(min_row=2):
        result = text(row[13].value)
        color = STATUS_COLORS[result]
        for cell in row:
            cell.fill = PatternFill("solid", fgColor=color)
            font = copy(cell.font)
            font.color = "000000"
            if cell.column in (14, 21):
                font.bold = True
            cell.font = font
            cell.alignment = Alignment(vertical="top", wrap_text=cell.column in (7, 9, 12, 17, 20, 23, 24))
        for column in (4, 5, 13, 18, 19):
            row[column - 1].number_format = "@"
        employment_color = EMPLOYMENT_COLORS.get(text(row[20].value))
        if employment_color:
            row[20].fill = PatternFill("solid", fgColor=employment_color)

    ws_missing.append(["Baris Google Form", "Nama", "NIK", "NIP", "Sekolah", "Kabupaten/Kota", "NPSN", "Catatan"])
    for row in not_found_rows:
        ws_missing.append(row)
    style_header(ws_missing, 8)
    ws_missing.freeze_panes = "A2"
    ws_missing.auto_filter.ref = f"A1:H{ws_missing.max_row}"
    set_widths(ws_missing, {1: 16, 2: 36, 3: 20, 4: 22, 5: 40, 6: 24, 7: 14, 8: 52})
    for row in ws_missing.iter_rows(min_row=2):
        for cell in row:
            cell.fill = PatternFill("solid", fgColor=STATUS_COLORS["Tidak Ditemukan"])
            font = copy(cell.font)
            font.color = "000000"
            cell.font = font
        row[2].number_format = "@"
        row[3].number_format = "@"

    ws_diff.append(["Baris Google Form", "Nama Google Form", "NIK Google Form", "Metode", "Baris Manajemen", "Nama Manajemen", "Field", "Nilai Google Form", "Nilai Manajemen", "Kategori"])
    for row in difference_rows:
        ws_diff.append(row)
    style_header(ws_diff, 10)
    ws_diff.freeze_panes = "A2"
    ws_diff.auto_filter.ref = f"A1:J{ws_diff.max_row}"
    set_widths(ws_diff, {1: 16, 2: 36, 3: 20, 4: 30, 5: 18, 6: 36, 7: 24, 8: 48, 9: 48, 10: 22})
    for row in ws_diff.iter_rows(min_row=2):
        row[2].number_format = "@"
        for cell in row:
            cell.alignment = Alignment(vertical="top", wrap_text=cell.column in (8, 9))

    ws_dup.append(["Jenis ID", "Nilai ID", "Jumlah Pemakaian", "Baris Google Form", "Nama", "NIP/NIK Lawan", "Sekolah"])
    for row in duplicate_rows:
        ws_dup.append(row)
    style_header(ws_dup, 7)
    ws_dup.freeze_panes = "A2"
    ws_dup.auto_filter.ref = f"A1:G{ws_dup.max_row}"
    set_widths(ws_dup, {1: 14, 2: 22, 3: 18, 4: 18, 5: 36, 6: 22, 7: 40})
    for row in ws_dup.iter_rows(min_row=2):
        row[1].number_format = "@"
        row[5].number_format = "@"

    # Ringkasan.
    add_title(ws_summary, "RINGKASAN VERIFIKASI PW", f"Sumber: {input_path.name} | Output: {output_path.name}", 6)
    ws_summary.sheet_view.showGridLines = False
    metrics = [
        ("Jumlah Data Google Form", len(google_records)),
        ("Jumlah Data Manajemen Dinas", len(management_records)),
        ("Cocok", result_counts["Cocok"]),
        ("Perlu Review", result_counts["Perlu Review"]),
        ("Tidak Ditemukan", result_counts["Tidak Ditemukan"]),
        ("Status kepegawaian Sesuai", employment_counts["Sesuai"]),
        ("Status kepegawaian Belum Sesuai", employment_counts["Belum Sesuai"]),
        ("Status kepegawaian Tidak Ditemukan", employment_counts["Tidak Ditemukan"]),
        ("Jumlah baris selisih", len(difference_rows)),
        ("Jumlah baris duplikat ID", len(duplicate_rows)),
    ]
    ws_summary["A4"] = "METRIK UTAMA"
    ws_summary["A4"].font = Font(bold=True, color="FFFFFF")
    ws_summary["A4"].fill = PatternFill("solid", fgColor="1F4E78")
    ws_summary.merge_cells("A4:B4")
    for row_number, (label, value) in enumerate(metrics, 5):
        ws_summary.cell(row_number, 1, label).font = Font(bold=True)
        ws_summary.cell(row_number, 2, value)

    ws_summary["D4"] = "METODE PENCOCOKAN"
    ws_summary["D4"].font = Font(bold=True, color="FFFFFF")
    ws_summary["D4"].fill = PatternFill("solid", fgColor="1F4E78")
    ws_summary.merge_cells("D4:E4")
    for row_number, (label, value) in enumerate(method_counts.items(), 5):
        ws_summary.cell(row_number, 4, label)
        ws_summary.cell(row_number, 5, value)

    ws_summary["A17"] = "SELISIH PER FIELD"
    ws_summary["A17"].font = Font(bold=True, color="FFFFFF")
    ws_summary["A17"].fill = PatternFill("solid", fgColor="1F4E78")
    ws_summary.merge_cells("A17:B17")
    for row_number, (label, value) in enumerate(field_difference_counts.items(), 18):
        ws_summary.cell(row_number, 1, label)
        ws_summary.cell(row_number, 2, value)

    ws_summary["D17"] = "CATATAN"
    ws_summary["D17"].font = Font(bold=True, color="FFFFFF")
    ws_summary["D17"].fill = PatternFill("solid", fgColor="1F4E78")
    ws_summary.merge_cells("D17:F17")
    notes = [
        "Prioritas pencocokan: NIK, NIP, lalu Nama + Sekolah/NPSN.",
        "Pencocokan fallback selalu ditandai Perlu Review.",
        f"Target status kepegawaian: {TARGET_STATUS}.",
        "File sumber tidak diubah.",
        "Warna baris menggunakan fill statis agar tampil di Excel dan WPS.",
    ]
    for row_number, note in enumerate(notes, 18):
        ws_summary.merge_cells(start_row=row_number, start_column=4, end_row=row_number, end_column=6)
        ws_summary.cell(row_number, 4, note)
        ws_summary.cell(row_number, 4).alignment = Alignment(wrap_text=True, vertical="top")

    set_widths(ws_summary, {1: 38, 2: 16, 3: 3, 4: 36, 5: 16, 6: 36})
    ws_summary.freeze_panes = "A4"

    wb.active = wb.sheetnames.index("Ringkasan")
    output_path.parent.mkdir(parents=True, exist_ok=True)
    wb.save(output_path)

    # Validasi output.
    check = load_workbook(output_path, data_only=True, read_only=True)
    assert check["Hasil Verifikasi"].max_row == len(google_records) + 1
    assert check["Tidak Ditemukan"].max_row == len(not_found_rows) + 1
    assert check["Selisih Data"].max_row == len(difference_rows) + 1
    assert check["Duplikat ID"].max_row == len(duplicate_rows) + 1
    check.close()

    return {
        "google_form": len(google_records),
        "manajemen": len(management_records),
        "cocok": result_counts["Cocok"],
        "perlu_review": result_counts["Perlu Review"],
        "tidak_ditemukan": result_counts["Tidak Ditemukan"],
        "status_sesuai": employment_counts["Sesuai"],
        "status_belum_sesuai": employment_counts["Belum Sesuai"],
        "selisih_baris": len(difference_rows),
        "duplikat_baris": len(duplicate_rows),
        "metode": dict(method_counts),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Verifikasi Data Google Form terhadap Data Manajemen Dinas pada PW.xlsx.")
    parser.add_argument("input", nargs="?", type=Path, default=DEFAULT_INPUT)
    parser.add_argument("output", nargs="?", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args()
    summary = verify(args.input, args.output)
    print(f"Output: {args.output}")
    for key_name, value in summary.items():
        print(f"{key_name}: {value}")


if __name__ == "__main__":
    main()
