"""Generate assets/app.ico (multi-size) for the desktop shortcut / launcher."""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "assets" / "app.ico"
S = 512
ACCENT = (55, 229, 164)
BG_TOP = (18, 30, 42)
BG_BOT = (7, 11, 17)
TEXT = (238, 247, 255)


def rounded(size, radius_ratio=0.22):
    mask = Image.new("L", (size, size), 0)
    d = ImageDraw.Draw(mask)
    r = int(size * radius_ratio)
    d.rounded_rectangle((0, 0, size - 1, size - 1), radius=r, fill=255)
    return mask


def build():
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # vertical gradient background inside a rounded square
    grad = Image.new("RGB", (S, S))
    gd = ImageDraw.Draw(grad)
    for y in range(S):
        k = y / (S - 1)
        gd.line([(0, y), (S, y)],
                fill=tuple(int(BG_TOP[i] + (BG_BOT[i] - BG_TOP[i]) * k) for i in range(3)))
    img.paste(grad, (0, 0), rounded(S))

    # radar rings (clipped to the rounded square)
    rings = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    rd = ImageDraw.Draw(rings)
    cx = cy = S // 2
    for r, width, alpha in ((196, 4, 70), (140, 3, 55), (86, 3, 45)):
        rd.ellipse((cx - r, cy - r, cx + r, cy + r), outline=ACCENT + (alpha,), width=width)
    rd.line((cx - 210, cy, cx + 210, cy), fill=ACCENT + (38,), width=3)
    rd.line((cx, cy - 210, cx, cy + 210), fill=ACCENT + (38,), width=3)
    rd.ellipse((cx - 10, cy - 10, cx + 10, cy + 10), fill=ACCENT + (150,))
    img.alpha_composite(rings)

    # bottom accent bar + text
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((S * 0.30, S * 0.655, S * 0.70, S * 0.675), radius=6,
                        fill=ACCENT + (200,))
    font = None
    for name in ("segoeuib.ttf", "arialbd.ttf", "seguisb.ttf"):
        try:
            font = ImageFont.truetype(f"C:/Windows/Fonts/{name}", 150)
            break
        except OSError:
            continue
    if font is None:
        font = ImageFont.load_default()
    text = "CS2"
    box = d.textbbox((0, 0), text, font=font)
    tw, th = box[2] - box[0], box[3] - box[1]
    d.text(((S - tw) / 2 - box[0], S * 0.455 - th / 2 - box[1]), text, font=font, fill=TEXT)

    small = ImageFont.truetype("C:/Windows/Fonts/segoeui.ttf", 44) if Path("C:/Windows/Fonts/segoeui.ttf").exists() else None
    if small:
        sub = "DEMO ANALYZER"
        b2 = d.textbbox((0, 0), sub, font=small)
        d.text(((S - (b2[2] - b2[0])) / 2 - b2[0], S * 0.745), sub, font=small,
               fill=(150, 170, 190, 255))

    OUT.parent.mkdir(parents=True, exist_ok=True)
    sizes = [(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (16, 16)]
    img.save(OUT, format="ICO", sizes=sizes)
    # a png preview for docs/screenshots
    img.resize((256, 256), Image.LANCZOS).save(OUT.with_suffix(".png"))
    print("icon:", OUT, OUT.stat().st_size, "bytes")


if __name__ == "__main__":
    build()