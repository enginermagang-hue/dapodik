import openpyxl, re
from openpyxl.styles import Font

def norm(s):
    return re.sub(r'\s+', ' ', str(s).strip().lower()) if s else ''

def clean_npsn(v):
    if v is None: return ''
    s = str(v).strip()
    if s.endswith('.0'): s = s[:-2]
    return s

wb_e = openpyxl.load_workbook('email.xlsx', data_only=True)
ws_e = wb_e['Form Responses 1']

npsn_to = {}
nama_to = {}
for r in range(2, ws_e.max_row+1):
    ts = ws_e.cell(row=r, column=1).value
    npsn = clean_npsn(ws_e.cell(row=r, column=2).value)
    nama = ws_e.cell(row=r, column=3).value
    link = ws_e.cell(row=r, column=8).value  # SPTJM + Lampiran
    if not link: continue
    if npsn:
        if npsn not in npsn_to or (ts and npsn_to[npsn][0] and ts > npsn_to[npsn][0]):
            npsn_to[npsn] = (ts, link, nama)
    k = norm(nama)
    if k:
        if k not in nama_to or (ts and nama_to[k][0] and ts > nama_to[k][0]):
            nama_to[k] = (ts, link, npsn)

wb_s = openpyxl.load_workbook('SPTJM_filled_new.xlsx')
ws_s = wb_s['SPTJM']
start_row, actual_max = 5, 5
for r in range(5, ws_s.max_row+1):
    if ws_s.cell(row=r, column=2).value or ws_s.cell(row=r, column=3).value:
        actual_max = r

font = Font(color='0563C1', underline='single')
n_match_npsn = n_match_nama = 0
for r in range(start_row, actual_max+1):
    npsn = clean_npsn(ws_s.cell(row=r, column=3).value)
    k = norm(ws_s.cell(row=r, column=2).value)
    link = None
    if npsn in npsn_to:
        link = npsn_to[npsn][1]; n_match_npsn+=1
    elif k in nama_to:
        link = nama_to[k][1]; n_match_nama+=1
    else: continue
    c = ws_s.cell(row=r, column=12)  # L = Link SPTJM
    c.value = link
    c.hyperlink = link
    c.font = font

print(f"Matched NPSN: {n_match_npsn}, Nama: {n_match_nama}, Total: {n_match_npsn+n_match_nama}/200")
wb_s.save('SPTJM_filled_new.xlsx')
