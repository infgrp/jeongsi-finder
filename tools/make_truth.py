# -*- coding: utf-8 -*-
"""엑셀(COM)로 분석기를 계산해 학생별 정답을 저장한다 (계산 엔진 검증용, 개발 전용, Windows + Excel 필요).

사용: py -3.12 -I tools/make_truth.py <분석기.xlsb> <석차순.xlsx> <출력폴더> [시작 끝]
- 분석기 원본은 건드리지 않는다: 출력 폴더에 복사본을 만들어 읽기 전용으로 열고, 저장하지 않는다.
- 매크로·외부 연결이 든 파일은 열지 않는다.
- 출력 폴더에는 학생 성적이 담기므로 저장소 밖(임시 폴더)에 둔다. 이름은 저장하지 않는다.
- 인증 칸(수능입력 O1:Q2)은 비워서 저장하고, INFO 시트는 저장하지 않는다.
그다음: node tools/verify.mjs <분석기.xlsb> <출력폴더> --students=<석차순.xlsx>
"""
import gzip
import json
import os
import shutil
import sys
import time
import zipfile

import openpyxl
import win32com.client as wc
import win32process

sys.stdout.reconfigure(encoding="utf-8")

XLERR = {-2146826288: "#NULL!", -2146826281: "#DIV/0!", -2146826273: "#VALUE!",
         -2146826265: "#REF!", -2146826259: "#NAME?", -2146826252: "#NUM!",
         -2146826246: "#N/A"}
KOR = {"화법과작문": "국어(화작)", "언어와매체": "국어(언매)"}
MATH = {"미적분": "수학(미적)", "기하": "수학(기하)", "확률과통계": "수학(확통)"}


def norm(s):
    s = str(s or "").strip()
    for a, b in (("Ⅰ", "1"), ("Ⅱ", "2"), (" ", ""), ("·", ""), ("ㆍ", ""), (".", "")):
        s = s.replace(a, b)
    return s


def conv(v):
    if isinstance(v, bool) or v is None or isinstance(v, (float, str)):
        return v
    if isinstance(v, int):
        return "#ERR:" + XLERR.get(v, str(v)) if v in XLERR else float(v)
    return str(v)


def grid(t):
    if not isinstance(t, tuple):
        return [[conv(t)]]
    return [[conv(v) for v in row] for row in t]


def load_students(path):
    """2027학년도_수능_석차순.xlsx 모양(4행부터 B 반, C 번호, E~V 영역별 점수)을 읽는다."""
    wb = openpyxl.load_workbook(path, data_only=True)
    ws = wb.worksheets[0]
    out = []
    for r in ws.iter_rows(min_row=4, values_only=True):
        if not isinstance(r[1], (int, float)) or not isinstance(r[2], (int, float)):
            continue
        out.append({
            "ban": int(r[1]), "num": int(r[2]),
            "kor": (r[4], r[5]), "math": (r[8], r[9]), "eng": r[12], "his": r[13],
            "t1": (r[14], r[15]), "t2": (r[18], r[19]),
        })
    return out


def inputs_for(st, rowmap):
    """수능입력 C9:C43 (35칸) 에 넣을 값. 수식 칸(C11, C15)은 None 으로 두고 쓰지 않는다."""
    vals = {}
    sel, v = st["kor"]
    if sel in KOR and isinstance(v, (int, float)):
        vals[rowmap[norm(KOR[sel])]] = float(v)
    sel, v = st["math"]
    if sel in MATH and isinstance(v, (int, float)):
        vals[rowmap[norm(MATH[sel])]] = float(v)
    if isinstance(st["eng"], (int, float)):
        vals[rowmap["영어"]] = float(st["eng"])
    if isinstance(st["his"], (int, float)):
        vals[rowmap["한국사"]] = float(st["his"])
    for key in ("t1", "t2"):
        sel, v = st[key]
        if sel and isinstance(v, (int, float)):
            vals[rowmap[norm(sel)]] = float(v)
    return vals


def main():
    src, stu_path, outdir = sys.argv[1], sys.argv[2], sys.argv[3]
    a = int(sys.argv[4]) if len(sys.argv) > 4 else 0
    b = int(sys.argv[5]) if len(sys.argv) > 5 else 10 ** 9
    os.makedirs(outdir, exist_ok=True)
    names = zipfile.ZipFile(src).namelist()
    bad = [n for n in names if any(k in n.lower() for k in
                                   ("vbaproject", "externallink", "connections", "oleobject",
                                    "activex", "embeddings", "querytable"))]
    if bad:
        raise SystemExit("위험 항목이 있어 열지 않음: %s" % bad)
    copy = os.path.join(outdir, "analyzer_copy.xlsb")
    if not os.path.exists(copy):
        shutil.copyfile(src, copy)
    students = load_students(stu_path)
    print("학생", len(students))

    xl = wc.DispatchEx("Excel.Application")
    _, pid = win32process.GetWindowThreadProcessId(xl.Hwnd)
    print("엑셀 PID", pid, "버전", xl.Version, flush=True)
    xl.Visible = False
    xl.DisplayAlerts = False
    xl.ScreenUpdating = False
    xl.EnableEvents = False
    xl.AskToUpdateLinks = False
    xl.AutomationSecurity = 3   # 매크로 강제 사용 안 함
    try:
        t0 = time.time()
        wb = xl.Workbooks.Open(copy, 0, True)
        print("열기 %.1fs" % (time.time() - t0), flush=True)
        xl.Calculation = -4135
        xl.CalculateFull()
        ws_in = wb.Worksheets("수능입력")
        names = [norm(r[0]) for r in ws_in.Range("B9:B43").Value2]
        rowmap = {n: i for i, n in enumerate(names)}    # 0..34 (C9 기준)
        ws_ns = wb.Worksheets("내신입력")
        ws_hw = wb.Worksheets("환산총점계산")
        ws_av = wb.Worksheets("분석값")
        res = {3: wb.Worksheets("전체기준분석결과"), 4: wb.Worksheets("이과기준분석결과"),
               5: wb.Worksheets("문과기준분석결과")}

        static_path = os.path.join(outdir, "static.json.gz")
        if not os.path.exists(static_path):
            st = {"av_ae": grid(ws_av.Range("AE1:AM6497").Value2)}
            for k, w in res.items():
                st["r%d_jo" % k] = grid(w.Range("J6:O6499").Value2)
            with gzip.open(static_path, "wt", encoding="utf-8") as f:
                json.dump(st, f, ensure_ascii=False)

        for idx in range(a, min(b, len(students))):
            st = students[idx]
            vals = inputs_for(st, rowmap)
            col = [vals.get(i) for i in range(35)]
            t0 = time.time()
            ws_in.Range("C9:C10").Value2 = tuple((v,) for v in col[0:2])
            ws_in.Range("C12:C14").Value2 = tuple((v,) for v in col[3:6])
            ws_in.Range("C16:C43").Value2 = tuple((v,) for v in col[7:35])
            xl.Calculate()
            t1 = time.time()
            su = grid(ws_in.Range("A1:Q43").Value2)
            for r in (0, 1):            # 인증 칸은 저장하지 않는다
                for c in (14, 15, 16):
                    su[r][c] = None
            rec = {"idx": idx, "ban": st["ban"], "num": st["num"], "inputs": col, "su": su,
                   "ns": grid(ws_ns.Range("A1:AA40").Value2),
                   "hw": grid(ws_hw.Range("A1:UW71").Value2),
                   "av": grid(ws_av.Range("A1:AC575").Value2)}
            for k, w in res.items():
                rec["r%d" % k] = grid(w.Range("D6:I6499").Value2)
            with gzip.open(os.path.join(outdir, "s%03d.json.gz" % idx), "wt", encoding="utf-8") as f:
                json.dump(rec, f, ensure_ascii=False)
            print("학생 %d (%d반 %d번) 계산 %.1fs 읽기 %.1fs" % (idx, st["ban"], st["num"], t1 - t0,
                                                         time.time() - t1), flush=True)
        wb.Close(False)
    finally:
        xl.Quit()


if __name__ == "__main__":
    main()
