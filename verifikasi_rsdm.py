#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
verifikasi_rsdm.py
==================

Verifikasi Data GTK terhadap Data PTK RSDM.

Setiap baris pada sheet "Data GTK" dicocokkan ke sheet "Data PTK RSDM"
dengan urutan kunci NIK -> NIP -> Nama, lalu diperiksa apakah status
kepegawaian di RSDM sama dengan target "PPPK Paruh Waktu".

Hasil ditulis ke sheet baru "Verifikasi RSDM" (detail per baris + ringkasan).
Selain itu, kolom "Status Kepegawaian RSDM" ditambahkan di akhir sheet
"Data GTK" (warna: hijau = sama dengan kolom Status Kepegawaian, kuning =
berbeda, merah = tidak ditemukan). Kolom lain tidak diubah.

Contoh pemakaian:
    python verifikasi_rsdm.py
    python verifikasi_rsdm.py --input "Verifikasi PW - Status - Static.xlsx"
    python verifikasi_rsdm.py --dry-run
    python verifikasi_rsdm.py --output salinan.xlsx --sheet "Verifikasi RSDM"
    python verifikasi_rsdm.py --backup
"""

from __future__ import annotations

import argparse
import os
import re
import sys
import time
import unicodedata
from collections import Counter, defaultdict
from difflib import SequenceMatcher
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
DEFAULT_INPUT = SCRIPT_DIR / "Verifikasi PW - Status - Static.xlsx"

SHEET_GTK = "Data GTK"
SHEET_RSDM = "Data PTK RSDM"
DEFAULT_RESULT_SHEET = "Verifikasi RSDM"
DEFAULT_TARGET = "PPPK Paruh Waktu"
NAME_SIMILARITY_THRESHOLD = 0.85
GTK_COLUMN_HEADER = "Status Kepegawaian RSDM"

# Indeks kolom (0-based) pada sheet sumber
GTK_NO = 0
GTK_NAMA = 1
GTK_NIK = 4
GTK_NIP = 5
GTK_SEKOLAH = 12
GTK_KAB = 13
GTK_STATUS = 28

RSDM_NAMA = 0
RSDM_STATUS = 2
RSDM_SEKOLAH = 4
RSDM_KAB = 8
RSDM_NIK = 10
RSDM_NUPTK = 11
RSDM_NIP = 12

HASIL_PPPK = "Ditemukan - PPPK Paruh Waktu"
HASIL_LAIN = "Ditemukan - Status Lain"
HASIL_TIDAK = "Tidak Ditemukan"

DETAIL_HEADERS = [
    "No",
    "Nama GTK",
    "NIK GTK",
    "NIP GTK",
    "Sekolah GTK",
    "Kab. GTK",
    "Status Kepegawaian GTK",
    "Metode Cocok",
    "Jumlah Kandidat",
    "Nama di RSDM",
    "NIK / NIP RSDM",
    "Sekolah RSDM",
    "Kab. RSDM",
    "Status Kepegawaian RSDM",
    "Hasil Verifikasi",
    "Flag Review",
    "Catatan",
]

# Lebar kolom tabel detail (A..Q)
DETAIL_WIDTHS = {
    1: 6,    # No
    2: 30,   # Nama GTK
    3: 20,   # NIK GTK
    4: 20,   # NIP GTK
    5: 34,   # Sekolah GTK
    6: 15,   # Kab. GTK
    7: 24,   # Status Kepegawaian GTK
    8: 14,   # Metode Cocok
    9: 10,   # Jumlah Kandidat
    10: 30,  # Nama di RSDM
    11: 34,  # NIK / NIP RSDM
    12: 34,  # Sekolah RSDM
    13: 15,  # Kab. RSDM
    14: 24,  # Status Kepegawaian RSDM
    15: 30,  # Hasil Verifikasi
    16: 30,  # Flag Review
    17: 46,  # Catatan
}

_INVISIBLE = dict.fromkeys(map(ord, "\u200b\u200c\u200d\u2060\ufeff"), None)


# --------------------------------------------------------------------------- #
# Normalisasi
# --------------------------------------------------------------------------- #
def clean_text(value) -> str:
    """Bersihkan whitespace, karakter tak terlihat, dan nilai None."""
    if value is None:
        return ""
    text = str(value).translate(_INVISIBLE).replace("\xa0", " ")
    return re.sub(r"\s+", " ", text).strip()


def norm_id(value) -> str:
    """NIK/NIP -> digit saja."""
    return re.sub(r"\D", "", clean_text(value))


def norm_name(value) -> str:
    """Nama -> uppercase, tanpa tanda baca, spasi tunggal."""
    text = unicodedata.normalize("NFKD", clean_text(value)).upper()
    text = re.sub(r"[^A-Z0-9]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def similarity(a: str, b: str) -> float:
    if not a or not b:
        return 0.0
    return SequenceMatcher(None, a, b).ratio()


def cell(row, index) -> str:
    if row is None or index >= len(row):
        return ""
    return clean_text(row[index])


def format_number(value: int) -> str:
    return f"{value:,}".replace(",", ".")


# --------------------------------------------------------------------------- #
# Pembacaan data & indeks pencarian
# --------------------------------------------------------------------------- #
def read_rows(worksheet) -> list:
    """Ambil baris data (mulai baris 2), lewati baris kosong."""
    rows = []
    for row in worksheet.iter_rows(min_row=2, values_only=True):
        if row is None:
            continue
        if all(clean_text(value) == "" for value in row):
            continue
        rows.append(row)
    return rows


def read_numbered_rows(worksheet) -> list:
    """Ambil baris data beserta nomor baris Excel aslinya."""
    rows = []
    for number, row in enumerate(
        worksheet.iter_rows(min_row=2, values_only=True), start=2
    ):
        if row is None:
            continue
        if all(clean_text(value) == "" for value in row):
            continue
        rows.append((number, row))
    return rows


class RsdmIndex:
    """Indeks Data PTK RSDM berdasarkan NIK, NIP, dan nama ternormalisasi."""

    def __init__(self, rows):
        self.rows = rows
        self.by_nik = defaultdict(list)
        self.by_nip = defaultdict(list)
        self.by_name = defaultdict(list)
        for position, row in enumerate(rows):
            nik = norm_id(cell(row, RSDM_NIK))
            nip = norm_id(cell(row, RSDM_NIP))
            name = norm_name(cell(row, RSDM_NAMA))
            if nik:
                self.by_nik[nik].append(position)
            if nip:
                self.by_nip[nip].append(position)
            if name:
                self.by_name[name].append(position)


def find_candidates(gtk_row, index: RsdmIndex):
    """Cari kandidat RSDM. Urutan: NIK -> NIP -> Nama."""
    nik = norm_id(cell(gtk_row, GTK_NIK))
    nip = norm_id(cell(gtk_row, GTK_NIP))
    name = norm_name(cell(gtk_row, GTK_NAMA))

    for method, key, lookup in (
        ("NIK", nik, index.by_nik),
        ("NIP", nip, index.by_nip),
        ("Nama", name, index.by_name),
    ):
        if key and key in lookup:
            return method, [index.rows[pos] for pos in lookup[key]]
    return "", []


def choose_candidate(candidates, target: str):
    """Pilih kandidat; utamakan yang statusnya sesuai target."""
    if not candidates:
        return None
    for candidate in candidates:
        if cell(candidate, RSDM_STATUS) == target:
            return candidate
    return candidates[0]


# --------------------------------------------------------------------------- #
# Verifikasi satu baris
# --------------------------------------------------------------------------- #
def verify_row(gtk_row, index, target, nik_duplicates):
    nik = norm_id(cell(gtk_row, GTK_NIK))
    method, candidates = find_candidates(gtk_row, index)
    chosen = choose_candidate(candidates, target)

    flags = []
    notes = []

    if chosen is None:
        return {
            "method": method,
            "candidates": candidates,
            "chosen": None,
            "result": HASIL_TIDAK,
            "flags": flags,
            "notes": notes,
        }

    status = cell(chosen, RSDM_STATUS)
    result = HASIL_PPPK if status == target else HASIL_LAIN

    if method == "Nama":
        flags.append("Cocok via nama")
        notes.append("Tidak ada kecocokan NIK/NIP; dicocokkan lewat nama lengkap.")

    if len(candidates) > 1:
        flags.append(f"Kandidat ganda ({len(candidates)})")
        notes.append(f"Ditemukan {len(candidates)} baris dengan NIK/NIP yang sama di RSDM.")

    statuses = {cell(candidate, RSDM_STATUS) for candidate in candidates}
    if len(statuses) > 1:
        flags.append("Status kandidat berbeda")
        notes.append("Status antar kandidat berbeda; dipilih yang sesuai target bila ada.")

    if not nik:
        flags.append("NIK GTK kosong")
        notes.append("NIK tidak tersedia di Data GTK.")

    if nik and nik_duplicates.get(nik, 0) > 1:
        flags.append("NIK ganda di GTK")
        notes.append(f"NIK ini muncul {nik_duplicates[nik]} kali di Data GTK.")

    if method in ("NIK", "NIP"):
        score = similarity(
            norm_name(cell(gtk_row, GTK_NAMA)),
            norm_name(cell(chosen, RSDM_NAMA)),
        )
        if score < NAME_SIMILARITY_THRESHOLD:
            flags.append("Nama berbeda")
            notes.append(
                f"Nama di RSDM: \"{cell(chosen, RSDM_NAMA)}\" "
                f"(kemiripan {score * 100:.0f}%)."
            )

    return {
        "method": method,
        "candidates": candidates,
        "chosen": chosen,
        "result": result,
        "flags": flags,
        "notes": notes,
    }


def build_records(gtk_rows, index, target):
    nik_counter = Counter(
        norm_id(cell(row, GTK_NIK))
        for _, row in gtk_rows
        if norm_id(cell(row, GTK_NIK))
    )
    records = []
    for excel_row, gtk_row in gtk_rows:
        outcome = verify_row(gtk_row, index, target, nik_counter)
        chosen = outcome["chosen"]
        if chosen is None:
            rsdm_name = rsdm_ids = rsdm_school = rsdm_kab = rsdm_status = ""
        else:
            rsdm_name = cell(chosen, RSDM_NAMA)
            rsdm_ids = " / ".join(
                part
                for part in (norm_id(cell(chosen, RSDM_NIK)), norm_id(cell(chosen, RSDM_NIP)))
                if part
            )
            rsdm_school = cell(chosen, RSDM_SEKOLAH)
            rsdm_kab = cell(chosen, RSDM_KAB)
            rsdm_status = cell(chosen, RSDM_STATUS)

        records.append(
            {
                "excel_row": excel_row,
                "gtk_name": cell(gtk_row, GTK_NAMA),
                "gtk_nik": norm_id(cell(gtk_row, GTK_NIK)),
                "gtk_nip": norm_id(cell(gtk_row, GTK_NIP)),
                "gtk_school": cell(gtk_row, GTK_SEKOLAH),
                "gtk_kab": cell(gtk_row, GTK_KAB),
                "gtk_status": cell(gtk_row, GTK_STATUS),
                "method": outcome["method"],
                "candidate_count": len(outcome["candidates"]),
                "rsdm_name": rsdm_name,
                "rsdm_ids": rsdm_ids,
                "rsdm_school": rsdm_school,
                "rsdm_kab": rsdm_kab,
                "rsdm_status": rsdm_status,
                "result": outcome["result"],
                "flags": outcome["flags"],
                "notes": outcome["notes"],
            }
        )
    return records


# --------------------------------------------------------------------------- #
# Statistik ringkasan
# --------------------------------------------------------------------------- #
def build_statistics(records, gtk_total, rsdm_total, target):
    result_counter = Counter(record["result"] for record in records)
    method_counter = Counter(record["method"] for record in records if record["method"])
    status_counter = Counter(
        record["rsdm_status"] for record in records if record["result"] != HASIL_TIDAK
    )
    flag_counter = Counter()
    for record in records:
        for flag in record["flags"]:
            flag_counter[re.sub(r" \(\d+\)$", "", flag)] += 1
    flagged_rows = sum(1 for record in records if record["flags"])

    return {
        "gtk_total": gtk_total,
        "rsdm_total": rsdm_total,
        "result": result_counter,
        "method": method_counter,
        "status": status_counter,
        "flags": flag_counter,
        "flagged_rows": flagged_rows,
        "target": target,
    }


def print_statistics(stats):
    print(f"Total baris Data GTK      : {format_number(stats['gtk_total'])}")
    print(f"Total baris Data PTK RSDM : {format_number(stats['rsdm_total'])}")
    print(f"Target status             : {stats['target']}")
    print("")
    print("Hasil verifikasi:")
    for label in (HASIL_PPPK, HASIL_LAIN, HASIL_TIDAK):
        print(f"  {label:<34} {format_number(stats['result'].get(label, 0)):>6}")
    print("")
    print("Metode pencocokan:")
    for method in ("NIK", "NIP", "Nama"):
        print(f"  {method:<34} {format_number(stats['method'].get(method, 0)):>6}")
    print("")
    print("Status kepegawaian di Data PTK RSDM (yang ditemukan):")
    for status, count in stats["status"].most_common():
        print(f"  {status:<34} {format_number(count):>6}")
    print("")
    print(f"Baris dengan flag review  : {format_number(stats['flagged_rows'])}")
    for flag, count in stats["flags"].most_common():
        print(f"  {flag:<34} {format_number(count):>6}")


# --------------------------------------------------------------------------- #
# Kolom 'Status Kepegawaian RSDM' pada sheet Data GTK
# --------------------------------------------------------------------------- #
def find_gtk_column(worksheet):
    """Kembalikan (indeks kolom, sudah_ada) untuk kolom Status Kepegawaian RSDM."""
    for header in worksheet[1]:
        if clean_text(header.value) == GTK_COLUMN_HEADER:
            return header.column, True
    return worksheet.max_column + 1, False


def gtk_column_state(record) -> str:
    """Kategori isi kolom AE: Sama / Berbeda / Tidak Ditemukan."""
    if record["result"] == HASIL_TIDAK or not record["rsdm_status"]:
        return "Tidak Ditemukan"
    if clean_text(record["rsdm_status"]).casefold() == clean_text(
        record["gtk_status"]
    ).casefold():
        return "Sama"
    return "Berbeda"


def gtk_column_value(record) -> str:
    return HASIL_TIDAK if gtk_column_state(record) == "Tidak Ditemukan" else record["rsdm_status"]


def gtk_column_statistics(records):
    states = Counter(gtk_column_state(record) for record in records)
    values = Counter(gtk_column_value(record) for record in records)
    return states, values


def write_gtk_column(workbook, sheet_name, records, style_mode="warnai"):
    """Tulis/segarkan kolom Status Kepegawaian RSDM pada sheet Data GTK."""
    from copy import copy

    from openpyxl.styles import Alignment, PatternFill
    from openpyxl.utils import get_column_letter

    worksheet = workbook[sheet_name]
    column, existed = find_gtk_column(worksheet)
    letter = get_column_letter(column)

    header = worksheet.cell(row=1, column=column, value=GTK_COLUMN_HEADER)
    if not existed:
        neighbor = worksheet.cell(row=1, column=column - 1) if column > 1 else None
        if neighbor is not None and neighbor.has_style:
            header.font = copy(neighbor.font)
            header.fill = copy(neighbor.fill)
            header.border = copy(neighbor.border)
            header.alignment = copy(neighbor.alignment)
            header.number_format = neighbor.number_format
        else:
            header.font = copy(worksheet.cell(row=1, column=1).font)
        worksheet.column_dimensions[letter].width = 30

    fills = {
        "Sama": PatternFill("solid", fgColor="FFC6E0B4"),
        "Berbeda": PatternFill("solid", fgColor="FFFFE699"),
        "Tidak Ditemukan": PatternFill("solid", fgColor="FFFFC7CE"),
    }
    counts = Counter()
    for record in records:
        row = record["excel_row"]
        state = gtk_column_state(record)
        value = gtk_column_value(record)
        target = worksheet.cell(row=row, column=column, value=value)
        if style_mode == "warnai":
            target.fill = fills[state]
        neighbor = worksheet.cell(row=row, column=column - 1)
        if neighbor.has_style:
            target.border = copy(neighbor.border)
            target.alignment = copy(neighbor.alignment)
        counts[state] += 1

    headers = [cell_obj.column for cell_obj in worksheet[1] if clean_text(cell_obj.value)]
    last_column = max(headers) if headers else column
    if records:
        worksheet.auto_filter.ref = (
            f"A1:{get_column_letter(last_column)}{worksheet.max_row}"
        )

    return letter, existed, counts


# --------------------------------------------------------------------------- #
# Penulisan sheet hasil
# --------------------------------------------------------------------------- #
def write_result_sheet(worksheet, records, stats, gtk_column_letter=None):
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
    from openpyxl.utils import get_column_letter

    thin = Side(style="thin", color="FFBFBFBF")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    yellow_fill = PatternFill("solid", fgColor="FFFFFF00")
    header_font = Font(bold=True)
    title_font = Font(bold=True, size=14)
    note_font = Font(italic=True, color="FF595959")
    section_font = Font(bold=True, size=11)
    flag_font = Font(bold=True, color="FF9C0006")

    fill_pppk = PatternFill("solid", fgColor="FFC6E0B4")
    fill_lain = PatternFill("solid", fgColor="FFFFE699")
    fill_tidak = PatternFill("solid", fgColor="FFFFC7CE")
    fill_grey = PatternFill("solid", fgColor="FFF2F2F2")

    result_fills = {
        HASIL_PPPK: fill_pppk,
        HASIL_LAIN: fill_lain,
        HASIL_TIDAK: fill_tidak,
    }

    def box(row1, col1, row2, col2):
        for row in range(row1, row2 + 1):
            for col in range(col1, col2 + 1):
                worksheet.cell(row, col).border = border

    def put(row, col, value, font=None, fill=None, align=None, merge_to=None):
        target = worksheet.cell(row=row, column=col, value=value)
        if font is not None:
            target.font = font
        if fill is not None:
            target.fill = fill
        if align is not None:
            target.alignment = align
        if merge_to is not None:
            worksheet.merge_cells(
                start_row=row, start_column=col, end_row=row, end_column=merge_to
            )
            box(row, col, row, merge_to)
        return target

    row = 1
    put(row, 1, "VERIFIKASI DATA GTK TERHADAP DATA PTK RSDM", font=title_font, merge_to=6)
    row += 1
    put(
        row,
        1,
        (
            f"Sumber: '{SHEET_GTK}' ({format_number(stats['gtk_total'])} baris) vs "
            f"'{SHEET_RSDM}' ({format_number(stats['rsdm_total'])} baris)  |  "
            f"Kunci: NIK -> NIP -> Nama  |  Target: {stats['target']}"
        ),
        font=note_font,
        merge_to=6,
    )
    row += 1
    if gtk_column_letter:
        source_note = (
            f"Data sumber tidak diubah, kecuali penambahan kolom "
            f"'{GTK_COLUMN_HEADER}' di sheet '{SHEET_GTK}' (kolom {gtk_column_letter})."
        )
    else:
        source_note = (
            "Data sumber tidak diubah. Status kepegawaian hanya diperiksa, bukan disesuaikan."
        )
    put(row, 1, source_note, font=note_font, merge_to=6)
    row += 2

    # --- Ringkasan hasil verifikasi ---
    put(row, 1, "HASIL VERIFIKASI", font=section_font, fill=yellow_fill, merge_to=2)
    put(row, 3, "Jumlah", font=header_font, fill=yellow_fill,
        align=Alignment(horizontal="center"))
    put(row, 4, "Keterangan", font=header_font, fill=yellow_fill, merge_to=6)
    box(row, 1, row, 6)
    row += 1

    descriptions = {
        HASIL_PPPK: "Ditemukan di Data PTK RSDM dengan status PPPK Paruh Waktu.",
        HASIL_LAIN: "Ditemukan, tetapi status kepegawaian di RSDM berbeda.",
        HASIL_TIDAK: "Tidak memiliki pencocokan NIK/NIP/nama di Data PTK RSDM.",
    }
    for label in (HASIL_PPPK, HASIL_LAIN, HASIL_TIDAK):
        count = stats["result"].get(label, 0)
        fill = result_fills[label]
        put(row, 1, label, fill=fill, merge_to=2,
            align=Alignment(vertical="center"))
        put(row, 3, count, fill=fill, align=Alignment(horizontal="center"))
        put(row, 4, descriptions[label], fill=fill, merge_to=6,
            align=Alignment(vertical="center", wrap_text=True))
        box(row, 1, row, 6)
        row += 1
    put(row, 1, "Total", font=header_font, fill=fill_grey, merge_to=2)
    put(row, 3, stats["gtk_total"], font=header_font, fill=fill_grey,
        align=Alignment(horizontal="center"))
    put(row, 4, "Jumlah baris Data GTK yang diverifikasi.", fill=fill_grey, merge_to=6)
    box(row, 1, row, 6)
    row += 2

    # --- Distribusi status RSDM ---
    put(row, 1, "STATUS KEPEGAWAIAN DI DATA PTK RSDM (yang ditemukan)",
        font=section_font, fill=yellow_fill, merge_to=2)
    put(row, 3, "Jumlah", font=header_font, fill=yellow_fill,
        align=Alignment(horizontal="center"))
    put(row, 4, "Keterangan", font=header_font, fill=yellow_fill, merge_to=6)
    box(row, 1, row, 6)
    row += 1

    total_found = sum(stats["status"].values())
    if stats["status"]:
        for status, count in stats["status"].most_common():
            is_target = status == stats["target"]
            fill = fill_pppk if is_target else fill_grey
            put(row, 1, status, fill=fill, merge_to=2)
            put(row, 3, count, fill=fill, align=Alignment(horizontal="center"))
            put(
                row,
                4,
                "Sesuai target." if is_target else "Berbeda dari target.",
                fill=fill,
                merge_to=6,
            )
            box(row, 1, row, 6)
            row += 1
    else:
        put(row, 1, "(tidak ada data)", merge_to=6, font=note_font)
        row += 1
    put(row, 1, "Total ditemukan", font=header_font, fill=fill_grey, merge_to=2)
    put(row, 3, total_found, font=header_font, fill=fill_grey,
        align=Alignment(horizontal="center"))
    put(row, 4, "Baris GTK yang memiliki pasangan di Data PTK RSDM.",
        fill=fill_grey, merge_to=6)
    box(row, 1, row, 6)
    row += 2

    # --- Metode pencocokan ---
    put(row, 1, "METODE PENCOCOKAN", font=section_font, fill=yellow_fill, merge_to=2)
    put(row, 3, "Jumlah", font=header_font, fill=yellow_fill,
        align=Alignment(horizontal="center"))
    put(row, 4, "Keterangan", font=header_font, fill=yellow_fill, merge_to=6)
    box(row, 1, row, 6)
    row += 1

    method_notes = {
        "NIK": "Cocok berdasarkan NIK (kunci utama).",
        "NIP": "NIK tidak cocok/tidak ada; cocok berdasarkan NIP.",
        "Nama": "NIK dan NIP tidak cocok; cocok berdasarkan nama lengkap.",
    }
    for method in ("NIK", "NIP", "Nama"):
        count = stats["method"].get(method, 0)
        put(row, 1, method, fill=fill_grey, merge_to=2)
        put(row, 3, count, fill=fill_grey, align=Alignment(horizontal="center"))
        put(row, 4, method_notes[method], fill=fill_grey, merge_to=6)
        box(row, 1, row, 6)
        row += 1
    put(row, 1, "Tidak ditemukan", font=header_font, fill=fill_grey, merge_to=2)
    put(row, 3, stats["result"].get(HASIL_TIDAK, 0), font=header_font,
        fill=fill_grey, align=Alignment(horizontal="center"))
    put(row, 4, "Tidak ada kandidat pada ketiga metode.", fill=fill_grey, merge_to=6)
    box(row, 1, row, 6)
    row += 2

    # --- Flag review ---
    put(row, 1, "FLAG REVIEW", font=section_font, fill=yellow_fill, merge_to=2)
    put(row, 3, "Jumlah", font=header_font, fill=yellow_fill,
        align=Alignment(horizontal="center"))
    put(row, 4, "Keterangan", font=header_font, fill=yellow_fill, merge_to=6)
    box(row, 1, row, 6)
    row += 1

    flag_notes = {
        "Nama berbeda": "Nama GTK dan RSDM berbeda cukup jauh (kemiripan < 85%).",
        "Cocok via nama": "Pencocokan hanya berdasarkan nama, bukan NIK/NIP.",
        "Kandidat ganda": "Lebih dari satu baris RSDM memiliki NIK/NIP yang sama.",
        "Status kandidat berbeda": "Status antar kandidat RSDM tidak konsisten.",
        "NIK GTK kosong": "Data GTK tidak memiliki NIK.",
        "NIK ganda di GTK": "NIK yang sama dipakai lebih dari satu baris Data GTK.",
    }
    if stats["flags"]:
        for flag, count in stats["flags"].most_common():
            put(row, 1, flag, fill=fill_lain, merge_to=2)
            put(row, 3, count, fill=fill_lain, align=Alignment(horizontal="center"))
            put(row, 4, flag_notes.get(flag, ""), fill=fill_lain, merge_to=6)
            box(row, 1, row, 6)
            row += 1
    else:
        put(row, 1, "(tidak ada flag)", merge_to=6, font=note_font)
        row += 1
    row += 1

    # --- Catatan ---
    put(row, 1, "CATATAN", font=section_font, fill=yellow_fill, merge_to=6)
    box(row, 1, row, 6)
    row += 1
    notes = [
        "Kolom A: ringkasan hasil verifikasi; tabel detail dimulai di bawah.",
        "Baris detail mengikuti urutan sheet 'Data GTK'; data sumber tidak diubah.",
        "Hijau = ditemukan dengan status PPPK Paruh Waktu.",
        "Kuning = ditemukan dengan status lain atau perlu review manual.",
        "Merah = tidak ditemukan di Data PTK RSDM.",
        "Gunakan filter pada kolom 'Hasil Verifikasi' / 'Flag Review' untuk menindaklanjuti.",
    ]
    if gtk_column_letter:
        notes.append(
            f"Kolom {gtk_column_letter} pada '{SHEET_GTK}' berisi status kepegawaian dari RSDM: "
            "hijau = sama dengan kolom AC, kuning = berbeda, merah = tidak ditemukan."
        )
    for text in notes:
        put(row, 1, f"- {text}", font=note_font, merge_to=6)
        row += 1
    row += 1

    # --- Tabel detail ---
    header_row = row
    for column, header in enumerate(DETAIL_HEADERS, start=1):
        target = worksheet.cell(row=header_row, column=column, value=header)
        target.font = header_font
        target.fill = yellow_fill
        target.border = border
        target.alignment = Alignment(
            horizontal="center", vertical="center", wrap_text=True
        )
    worksheet.row_dimensions[header_row].height = 32

    wrap_columns = {2, 5, 10, 12, 16, 17}
    for offset, record in enumerate(records, start=1):
        current = header_row + offset
        values = [
            offset,
            record["gtk_name"],
            record["gtk_nik"],
            record["gtk_nip"],
            record["gtk_school"],
            record["gtk_kab"],
            record["gtk_status"],
            record["method"],
            record["candidate_count"],
            record["rsdm_name"],
            record["rsdm_ids"],
            record["rsdm_school"],
            record["rsdm_kab"],
            record["rsdm_status"],
            record["result"],
            "; ".join(record["flags"]),
            " | ".join(record["notes"]),
        ]
        fill = result_fills[record["result"]]
        for column, value in enumerate(values, start=1):
            if column == 1:
                value = offset
            target = worksheet.cell(row=current, column=column, value=value)
            target.fill = fill
            target.border = border
            target.alignment = Alignment(
                vertical="top",
                wrap_text=column in wrap_columns,
                horizontal="center" if column in (1, 9) else None,
            )
            if column in (3, 4, 11):
                target.number_format = "@"
        if record["flags"]:
            worksheet.cell(row=current, column=16).font = flag_font

    last_row = header_row + len(records)
    last_column = get_column_letter(len(DETAIL_HEADERS))

    for column, width in DETAIL_WIDTHS.items():
        worksheet.column_dimensions[get_column_letter(column)].width = width
    worksheet.freeze_panes = f"D{header_row + 1}"
    if records:
        worksheet.auto_filter.ref = f"A{header_row}:{last_column}{last_row}"

    return header_row, last_row


# --------------------------------------------------------------------------- #
# Main
# --------------------------------------------------------------------------- #
def parse_args(argv=None):
    parser = argparse.ArgumentParser(
        description="Verifikasi Data GTK terhadap Data PTK RSDM (target: PPPK Paruh Waktu)."
    )
    parser.add_argument(
        "--input",
        default=str(DEFAULT_INPUT),
        help=f"File Excel sumber (default: {DEFAULT_INPUT.name})",
    )
    parser.add_argument(
        "--output",
        default=None,
        help="File Excel hasil (default: sama dengan --input, ditulis ulang).",
    )
    parser.add_argument(
        "--sheet",
        default=DEFAULT_RESULT_SHEET,
        help=f"Nama sheet hasil (default: {DEFAULT_RESULT_SHEET}).",
    )
    parser.add_argument(
        "--target",
        default=DEFAULT_TARGET,
        help=f"Status kepegawaian target (default: {DEFAULT_TARGET}).",
    )
    parser.add_argument(
        "--threshold",
        type=float,
        default=NAME_SIMILARITY_THRESHOLD,
        help="Ambang kemiripan nama untuk flag review (default: 0.85).",
    )
    parser.add_argument(
        "--backup",
        action="store_true",
        help="Buat salinan .bak.xlsx sebelum menimpa file input.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Hitung dan tampilkan ringkasan tanpa menulis file.",
    )
    parser.add_argument(
        "--no-gtk-column",
        action="store_true",
        help=f"Jangan tambahkan kolom '{GTK_COLUMN_HEADER}' di sheet Data GTK.",
    )
    parser.add_argument(
        "--gtk-column-style",
        choices=("warnai", "polos"),
        default="warnai",
        help="Pewarnaan kolom baru di Data GTK (default: warnai).",
    )
    return parser.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)

    global NAME_SIMILARITY_THRESHOLD
    NAME_SIMILARITY_THRESHOLD = args.threshold

    try:
        import openpyxl
    except ImportError:
        print("ERROR: openpyxl belum terpasang. Jalankan: pip install openpyxl", file=sys.stderr)
        return 2

    input_path = Path(args.input).expanduser()
    if not input_path.is_absolute():
        input_path = (Path.cwd() / input_path).resolve()
    if not input_path.is_file():
        print(f"ERROR: file tidak ditemukan: {input_path}", file=sys.stderr)
        return 2

    output_path = Path(args.output).expanduser() if args.output else input_path
    if not output_path.is_absolute():
        output_path = (Path.cwd() / output_path).resolve()

    started = time.time()
    print(f"Membaca  : {input_path}")
    workbook = openpyxl.load_workbook(input_path)

    for required in (SHEET_GTK, SHEET_RSDM):
        if required not in workbook.sheetnames:
            print(f"ERROR: sheet '{required}' tidak ada di {input_path.name}", file=sys.stderr)
            return 2

    gtk_rows = read_numbered_rows(workbook[SHEET_GTK])
    rsdm_rows = read_rows(workbook[SHEET_RSDM])
    print(f"Data GTK : {format_number(len(gtk_rows))} baris")
    print(f"PTK RSDM : {format_number(len(rsdm_rows))} baris")

    index = RsdmIndex(rsdm_rows)
    records = build_records(gtk_rows, index, args.target)
    stats = build_statistics(records, len(gtk_rows), len(rsdm_rows), args.target)

    print("")
    print_statistics(stats)

    gtk_column_letter = None
    if not args.no_gtk_column:
        from openpyxl.utils import get_column_letter

        gtk_column_index, gtk_column_existed = find_gtk_column(workbook[SHEET_GTK])
        gtk_column_letter = get_column_letter(gtk_column_index)
        states, _ = gtk_column_statistics(records)
        print("")
        print(
            f"Kolom '{GTK_COLUMN_HEADER}' di {SHEET_GTK}: kolom {gtk_column_letter} "
            f"({'diperbarui' if gtk_column_existed else 'baru'})"
        )
        for state in ("Sama", "Berbeda", "Tidak Ditemukan"):
            print(f"  {state:<34} {format_number(states.get(state, 0)):>6}")

    if args.dry_run:
        print("")
        print("Dry-run: tidak ada file yang ditulis.")
        return 0

    sheet_name = args.sheet
    if sheet_name in workbook.sheetnames:
        print("")
        print(f"Sheet '{sheet_name}' sudah ada -> dibuat ulang.")
        del workbook[sheet_name]

    position = workbook.sheetnames.index(SHEET_RSDM) + 1
    worksheet = workbook.create_sheet(title=sheet_name, index=position)
    header_row, last_row = write_result_sheet(
        worksheet, records, stats, gtk_column_letter=gtk_column_letter
    )

    if gtk_column_letter:
        letter, existed, counts = write_gtk_column(
            workbook, SHEET_GTK, records, args.gtk_column_style
        )
        print("")
        print(
            f"Kolom '{GTK_COLUMN_HEADER}' ditulis di {SHEET_GTK}!{letter} "
            f"({'diperbarui' if existed else 'baru'})"
        )

    if args.backup and output_path == input_path:
        backup_path = input_path.with_name(input_path.stem + ".bak.xlsx")
        print(f"Backup   : {backup_path}")
        import shutil

        shutil.copy2(input_path, backup_path)

    temp_path = output_path.with_name(output_path.stem + ".tmp.xlsx")
    print(f"Menulis  : {output_path}")
    workbook.save(temp_path)
    try:
        os.replace(temp_path, output_path)
    except PermissionError:
        print("", file=sys.stderr)
        print(f"ERROR: tidak bisa menimpa '{output_path.name}'.", file=sys.stderr)
        print("       File kemungkinan sedang terbuka di Excel.", file=sys.stderr)
        print("       Tutup file tersebut, lalu jalankan ulang perintah ini.", file=sys.stderr)
        print(f"       Hasil sementara tersimpan di: {temp_path}", file=sys.stderr)
        return 3
    except OSError as error:
        print(f"ERROR: gagal menyimpan hasil: {error}", file=sys.stderr)
        print(f"       Hasil sementara tersimpan di: {temp_path}", file=sys.stderr)
        return 3

    elapsed = time.time() - started
    print("")
    print(f"Selesai dalam {elapsed:.1f} detik.")
    print(
        f"Sheet '{sheet_name}': header baris {header_row}, "
        f"data baris {header_row + 1}-{last_row} ({format_number(len(records))} baris)."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
