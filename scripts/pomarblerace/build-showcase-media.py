# build-showcase-media.py - annotates stills and builds looping GIFs from capture-showcase.mjs frames.
# annotate_and_build_gifs.py â€” generates annotated PNGs and crisp looping GIFs from scratch/frames
import os
import subprocess
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "SCREENSHOTS" / "261223-pomarblerace-showcase"
FRAMES = OUT / "frames"
OUT.mkdir(parents=True, exist_ok=True)


def get_font(size):
    for name in ("segoeui.ttf", "segoeuib.ttf", "arial.ttf", "arialbd.ttf"):
        p = Path("C:/Windows/Fonts") / name
        if p.exists():
            try:
                return ImageFont.truetype(str(p), size)
            except Exception:
                pass
    return ImageFont.load_default()


FONT_TITLE = get_font(18)
FONT_LABEL = get_font(15)
FONT_PIN = get_font(16)


def draw_callouts(img_path, out_name, badge_text, callouts):
    im = Image.open(img_path).convert("RGBA")
    W, H = im.size
    overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(overlay)

    # Top title banner pill
    bw = d.textlength(badge_text, font=FONT_TITLE) + 34
    d.rounded_rectangle([20, 18, 20 + bw, 56], radius=18, fill=(15, 23, 42, 220), outline=(56, 189, 248, 210), width=2)
    d.text((37, 26), badge_text, fill=(241, 245, 249, 255), font=FONT_TITLE)

    for idx, (px_f, py_f, lx_f, ly_f, label, accent) in enumerate(callouts, 1):
        px, py = int(px_f * W), int(py_f * H)
        lx, ly = int(lx_f * W), int(ly_f * H)
        tw = d.textlength(label, font=FONT_LABEL)
        pill_w = tw + 46
        pill_h = 34
        rx = max(14, min(W - pill_w - 14, lx))
        ry = max(68, min(H - pill_h - 14, ly))
        cx = rx + 18 if px > rx + pill_w / 2 else rx + pill_w - 18
        cy = ry + pill_h // 2

        # Soft shadow + leader line
        d.line([(px, py), (cx, cy)], fill=(15, 23, 42, 200), width=5)
        d.line([(px, py), (cx, cy)], fill=accent + (245,), width=2)
        # Anchor pin dot
        d.ellipse([px - 11, py - 11, px + 11, py + 11], fill=(15, 23, 42, 230), outline=accent + (255,), width=3)
        d.text((px - 5, py - 10), str(idx), fill=(255, 255, 255, 255), font=FONT_PIN)
        # Label pill
        d.rounded_rectangle([rx, ry, rx + pill_w, ry + pill_h], radius=17, fill=(15, 23, 42, 228), outline=accent + (220,), width=2)
        d.ellipse([rx + 8, ry + 6, rx + 30, ry + 28], fill=accent + (255,))
        d.text((rx + 14, ry + 7), str(idx), fill=(15, 23, 42, 255), font=FONT_PIN)
        d.text((rx + 36, ry + 8), label, fill=(241, 245, 249, 255), font=FONT_LABEL)

    final = Image.alpha_composite(im, overlay).convert("RGB")
    out_path = OUT / out_name
    final.save(out_path, optimize=True)
    print(f"Saved {out_path.name} ({out_path.stat().st_size:,} bytes)")


def build_gif(folder_name, out_name, fps=6, width=760):
    seq_dir = FRAMES / folder_name
    files = sorted(seq_dir.glob("f_*.png"))
    if not files:
        print(f"WARN: no frames in {seq_dir}")
        return
    pattern = str(seq_dir / "f_%03d.png")
    palette = str(FRAMES / f"{folder_name}_pal.png")
    out_gif = str(OUT / out_name)
    vf_pal = f"fps={fps},scale={width}:-1:flags=lanczos,palettegen=max_colors=128:stats_mode=diff"
    vf_use = f"fps={fps},scale={width}:-1:flags=lanczos[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=3"
    subprocess.run(["ffmpeg", "-y", "-framerate", str(fps), "-i", pattern, "-vf", vf_pal, palette], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    subprocess.run(["ffmpeg", "-y", "-framerate", str(fps), "-i", pattern, "-i", palette, "-lavfi", vf_use, out_gif], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    sz = os.path.getsize(out_gif)
    print(f"Saved {out_name} ({sz:,} bytes, {len(files)} frames)")


def main():
    if (FRAMES / "still_terrains.png").exists():
        draw_callouts(
            FRAMES / "still_terrains.png",
            "sunlit-terrains-annotated.png",
            "Natural Outdoor Sunlight, 3D Ground & Sculpted Rock Walls",
            [
                (0.52, 0.62, 0.06, 0.72, "Bumpy 3D surface texture catches real sunlight", (251, 191, 36)),
                (0.18, 0.34, 0.04, 0.14, "Sculpted cliff walls with mossy/snowy tops", (74, 222, 128)),
                (0.84, 0.25, 0.56, 0.14, "Roadside trees & boulders frame the canyon", (56, 189, 248)),
                (0.55, 0.11, 0.32, 0.84, "Soft drifting clouds & true sun direction", (248, 250, 252)),
            ],
        )

    if (FRAMES / "still_puddles.png").exists():
        draw_callouts(
            FRAMES / "still_puddles.png",
            "puddles-glass-marbles-annotated.png",
            "Clean Optical Glass Marbles & Rippling Clear Water",
            [
                (0.46, 0.68, 0.04, 0.74, "Clear glass marbles â€” no distracting neon halos", (244, 114, 182)),
                (0.62, 0.52, 0.58, 0.20, "Rippling puddles show depth & sky reflections", (56, 189, 248)),
                (0.28, 0.56, 0.04, 0.28, "Zero screen sparkles, dots, or white rings", (74, 222, 128)),
                (0.44, 0.80, 0.56, 0.82, "Wet & muddy coatings wear onto rolling marbles", (251, 191, 36)),
            ],
        )

    if (FRAMES / "still_mobile.png").exists():
        draw_callouts(
            FRAMES / "still_mobile.png",
            "hud-mobile-controls-annotated.png",
            "Clean Mobile Portrait View & Touch Controls",
            [
                (0.50, 0.12, 0.08, 0.20, "Simple top bar keeps view wide open", (56, 189, 248)),
                (0.50, 0.50, 0.12, 0.58, "Full-screen sunlit race without clutter", (74, 222, 128)),
                (0.80, 0.88, 0.12, 0.78, "Crisp one-tap SPIN button on phones", (251, 191, 36)),
            ],
        )

    build_gif("flyover", "start-flyover-anim.gif", fps=6, width=720)
    build_gif("terrains", "smooth-slowmo-terrains-anim.gif", fps=6, width=720)
    build_gif("action", "pack-action-finish-anim.gif", fps=6, width=720)


if __name__ == "__main__":
    main()

