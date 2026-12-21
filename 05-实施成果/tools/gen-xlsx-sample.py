# -*- coding: utf-8 -*-
"""生成合成名单样例 data/roster-sample.xlsx（v1.2 新增）。

只依赖 Python 标准库（zipfile），不含任何第三方库、凭据或真实学号：
全部学号取自 99000000xx 合成段，姓名与备注均为虚构。
表结构与 data/roster-sample.csv 保持一致（序号,学号,姓名,专业,状态,备注），
并刻意包含：共享字符串、内联字符串、数值单元格、空单元格、带引号/逗号的备注，
用于验证内置 .xlsx 解析器能把单元格还原为 CSV 文本并交给 parseRosterText。

用法：python tools/gen-xlsx-sample.py
"""
import os
import sys
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "data", "roster-sample.xlsx")

HEADER = ["序号", "学号", "姓名", "专业", "状态", "备注"]
# 学号一律写成字符串（Excel 里学号应设为文本，避免前导零丢失）；序号写成数值单元格
ROWS = [
    [1, "9900000001", "张明远", "信息资源管理", "正常", "合成样本数据"],
    [2, "9900000002", "李思远", "图书馆学", "正常", ""],
    [3, "9900000003", "王书瑶", "档案学", "正常", ""],
    [4, "9900000004", "陈嘉禾", "信息资源管理", "正常", ""],
    [5, "9900000005", "刘知微", "图书馆学", "正常", "第二外语德语"],
    [6, "9900000006", "赵砚舟", "档案学", "正常", ""],
    [7, "9900000007", "孙立秋", "信息资源管理", "正常", ""],
    [8, "9900000008", "周牧野", "图书馆学", "正常", ""],
    [9, "9900000009", "吴清越", "档案学", "正常", ""],
    [10, "9900000010", "郑时雨", "信息资源管理", "正常", ""],
    [11, "9900000011", "冯朗", "图书馆学", "正常", ""],
    [12, "9900000012", "蒋听白", "档案学", "正常", ""],
    [13, "9900000013", "韩明", "信息资源管理", "正常", ""],
    [14, "9900000003", "沈砚", "图书馆学", "正常", "与第 3 行学号重复 预期整行跳过"],
    [15, "9900000015", "陆知遥", "", "正常", "专业列为空 预期填「未填写」并标记待确认"],
    [16, "990000001", "姚见山", "图书馆学", "正常", "学号位数不足 预期标记待确认"],
    [17, "25-034-08001", "秦望舒", "档案学", "正常", "学号含分隔符 预期标记待确认"],
    [18, "9900000018", "许南山", "档案学", "正常", ""],
    [19, "", "尤听澜", "信息资源管理", "正常", "学号缺失 预期标记待确认"],
    [20, "9900000020", "", "图书馆学", "正常", "姓名缺失 预期标记待确认"],
    [21, "9900000021", "何昭", "档案学", "正常", ""],
    [22, "9900000022", "高云锦", "信息资源管理", "正常", ""],
    [23, "9900000023", "林晚晴", "图书馆学", "正常", ""],
    [24, "9900000024", "罗见微", "档案学", "正常", ""],
    [25, "9900000025", "梁书宁", "信息资源管理", "正常", ""],
    [26, "9900000026", "宋知野", "图书馆学", "正常", ""],
    [27, "9900000027", "谢明棠", "档案学", "正常", ""],
    [28, "9900000028", "唐见山", "信息资源管理", "正常", ""],
    [29, "9900000029", "韩雨舟", "图书馆学", "正常", ""],
    [30, "9900000030", "冯知白", "档案学", "正常", "含逗号,与\"引号\"的备注"],
    [31, "", "", "", "", ""],
    [32, "9900000032", "曹观澜", "信息资源管理", "正常", ""],
]


def esc(s):
    return (s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
             .replace('"', "&quot;"))


def col_letter(i):
    s = ""
    i += 1
    while i:
        i, r = divmod(i - 1, 26)
        s = chr(65 + r) + s
    return s


def build_sheet(rows, shared_index):
    out = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
           '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
           '<sheetData>']
    for r, row in enumerate(rows, start=1):
        cells = []
        for c, val in enumerate(row):
            ref = col_letter(c) + str(r)
            if val is None or val == "":
                continue
            if isinstance(val, int):
                cells.append('<c r="%s"><v>%d</v></c>' % (ref, val))
            else:
                if r == 1:
                    # 表头使用共享字符串
                    idx = shared_index[val]
                    cells.append('<c r="%s" t="s"><v>%d</v></c>' % (ref, idx))
                else:
                    # 数据行使用内联字符串，覆盖另一种常见写法
                    cells.append('<c r="%s" t="inlineStr"><is><t xml:space="preserve">%s</t></is></c>' % (ref, esc(val)))
        out.append('<row r="%d">%s</row>' % (r, "".join(cells)))
    out.append('</sheetData></worksheet>')
    return "".join(out)


def main():
    shared = [h for h in HEADER]
    shared_index = {s: i for i, s in enumerate(shared)}
    si = "".join("<si><t>%s</t></si>" % esc(s) for s in shared)
    shared_xml = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                  '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="%d" uniqueCount="%d">%s</sst>'
                  % (len(shared), len(shared), si))
    workbook_xml = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
                    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
                    '<sheets><sheet name="学生名单" sheetId="1" r:id="rId1"/></sheets></workbook>')
    rels_xml = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
                '</Relationships>')
    content_types = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                     '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                     '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                     '<Default Extension="xml" ContentType="application/xml"/>'
                     '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
                     '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
                     '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>'
                     '</Types>')
    root_rels = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                 '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                 '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
                 '</Relationships>')
    all_rows = [HEADER] + ROWS
    sheet_xml = build_sheet(all_rows, shared_index)

    parts = [
        ("[Content_Types].xml", content_types),
        ("_rels/.rels", root_rels),
        ("xl/workbook.xml", workbook_xml),
        ("xl/_rels/workbook.xml.rels", rels_xml),
        ("xl/sharedStrings.xml", shared_xml),
        ("xl/worksheets/sheet1.xml", sheet_xml),
    ]
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in parts:
            z.writestr(name, data.encode("utf-8"))
    print("written:", os.path.abspath(OUT), os.path.getsize(OUT), "bytes,", len(all_rows), "rows")


if __name__ == "__main__":
    sys.exit(main())
