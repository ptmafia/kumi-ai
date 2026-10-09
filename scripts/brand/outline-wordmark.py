"""把字标「Kumi」转成轮廓（SVG path），写进 scripts/brand/wordmark.json，运行时不依赖字体加载。

只在换字体 / 字重时手动跑一次（开发工具，不进运行时依赖）：
  python3 -m venv /tmp/kumi-font && /tmp/kumi-font/bin/pip install fonttools uharfbuzz
  curl -LO "https://github.com/google/fonts/raw/main/ofl/newsreader/Newsreader%5Bopsz,wght%5D.ttf"
  /tmp/kumi-font/bin/python -I scripts/brand/outline-wordmark.py "Newsreader[opsz,wght].ttf"

字体：Newsreader 1.003（Production Type，SIL OFL 1.1），实例 wght=560、opsz=42——与品牌图里字标逐像素比对
（IoU 0.81，见 docs/brand.md「字标」）选出来的；许可见 THIRD_PARTY_NOTICES.txt。
"""
import json, sys, io, pathlib
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.boundsPen import BoundsPen
import uharfbuzz as hb

TEXT, WGHT, OPSZ = "Kumi", 560, 42
src = sys.argv[1]
font = instantiateVariableFont(TTFont(src), {"wght": WGHT, "opsz": OPSZ})
buf = io.BytesIO(); font.save(buf); data = buf.getvalue()
upem = font["head"].unitsPerEm
face = hb.Face(data); hbfont = hb.Font(face)
b = hb.Buffer(); b.add_str(TEXT); b.guess_segment_properties()
hb.shape(hbfont, b, {"kern": True, "liga": False})
gs = font.getGlyphSet(); order = font.getGlyphOrder()
pen = SVGPathPen(gs, lambda v: f"{round(v, 1):g}")
bounds = BoundsPen(gs)
x = 0
for info, pos in zip(b.glyph_infos, b.glyph_positions):
    name = order[info.codepoint]
    # 字体坐标 y 向上，SVG y 向下：以基线为 y=0 翻转
    for target in (pen, bounds):
        gs[name].draw(TransformPen(target, (1, 0, 0, -1, x + pos.x_offset, -pos.y_offset)))
    x += pos.x_advance
os2 = font["OS/2"]
out = {
    "font": f"Newsreader 1.003 wght={WGHT} opsz={OPSZ}",
    "unitsPerEm": upem,
    "advance": x,
    "capHeight": os2.sCapHeight,
    "xHeight": os2.sxHeight,
    # 墨迹外框 [xMin, yMin, xMax, yMax]（SVG 坐标，y 向下；K 的顶比 capHeight 高出衬线）
    "bbox": [round(v, 1) for v in bounds.bounds],
    "d": pen.getCommands(),
}
p = pathlib.Path(__file__).with_name("wordmark.json")
p.write_text(json.dumps(out, indent=2) + "\n")
print("wrote", p, "advance", x, "cap", os2.sCapHeight)
