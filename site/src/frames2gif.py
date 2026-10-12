"""把 record.mjs 录的逐帧截图拼成 GIF（每帧 250ms）。用法：python3 site/src/frames2gif.py <rec 目录>"""
import sys, glob, os
from PIL import Image
root = sys.argv[1]
for d in sorted(glob.glob(os.path.join(root, "*-*-*"))):
    if not os.path.isdir(d):
        continue
    frames = [Image.open(f).convert("RGB") for f in sorted(glob.glob(os.path.join(d, "*.png")))]
    if not frames:
        continue
    w = min(720, frames[0].width)
    frames = [f.resize((w, round(f.height * w / f.width))) for f in frames]
    out = d + ".gif"
    frames[0].save(out, save_all=True, append_images=frames[1:], duration=250, loop=0, optimize=True)
    print(out, len(frames))
