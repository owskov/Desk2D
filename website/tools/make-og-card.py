"""Compose the 1200x630 social preview cards (og-card.png / og-card-da.png) from a real Desk2D screenshot.

  python -I website/tools/make-og-card.py <screenshot.png> <dir-with-Geist-ttf-files> [--lang en|da]

The Geist TTFs come from the `geist` npm package (dist/fonts/geist-sans|geist-mono, SIL OFL 1.1).
"""
import argparse
import glob
import os

from PIL import Image, ImageDraw, ImageFilter, ImageFont

parser = argparse.ArgumentParser()
parser.add_argument('src')
parser.add_argument('font_dir')
parser.add_argument('--lang', choices=('en', 'da'), default='en')
args = parser.parse_args()

src, font_dir, lang = args.src, args.font_dir, args.lang
HERE = os.path.dirname(os.path.abspath(__file__))
out_name = 'og-card-da.png' if lang == 'da' else 'og-card.png'
out = os.path.normpath(os.path.join(HERE, '..', 'src', 'media', out_name))


def font(name, size, weight=None):
    matches = glob.glob(os.path.join(font_dir, '**', name), recursive=True)
    if matches:
        return ImageFont.truetype(matches[0], size)
    # Fallback to self-hosted Geist variable woff2 in font_dir
    var_name = 'GeistMono-Variable.woff2' if 'Mono' in name else 'Geist-Variable.woff2'
    var_matches = glob.glob(os.path.join(font_dir, '**', var_name), recursive=True)
    if not var_matches:
        raise FileNotFoundError(f'Could not find {name} or {var_name} in {font_dir}')
    f = ImageFont.truetype(var_matches[0], size)
    if weight is not None:
        try:
            f.set_variation_by_axes([weight])
        except Exception:
            pass
    return f


W, H = 1200, 630
bg = Image.new('RGB', (W, H), (7, 9, 13))
d = ImageDraw.Draw(bg)
# blueprint grid
for x in range(0, W, 24):
    d.line([(x, 0), (x, H)], fill=(14, 22, 30) if x % 120 else (20, 34, 44))
for y in range(0, H, 24):
    d.line([(0, y), (W, y)], fill=(14, 22, 30) if y % 120 else (20, 34, 44))

shot = Image.open(src).convert('RGB')
# crop the drawing canvas area of the 2400x1350 capture and place it on the right, tilted frame style
crop = shot.crop((620, 230, 1960, 1180)).resize((670, 475), Image.LANCZOS)
glow = Image.new('RGBA', (W, H), (0, 0, 0, 0))
gd = ImageDraw.Draw(glow)
gd.rounded_rectangle([490, 90, 490 + 690, 90 + 495], 18, fill=(63, 224, 255, 70))
glow = glow.filter(ImageFilter.GaussianBlur(40))
bg.paste(glow, (0, 0), glow)
bg.paste(crop, (500, 100))
d = ImageDraw.Draw(bg)
d.rounded_rectangle([499, 99, 500 + 670, 100 + 475], 10, outline=(90, 120, 150), width=1)
# corner marks
c = (63, 224, 255)
d.line([(508, 108), (526, 108)], fill=c, width=2)
d.line([(508, 108), (508, 126)], fill=c, width=2)
d.line([(1162, 567), (1144, 567)], fill=c, width=2)
d.line([(1162, 567), (1162, 549)], fill=c, width=2)

sans_b = font('Geist-SemiBold.ttf', 64, weight=640)
sans = font('Geist-Regular.ttf', 25, weight=400)
mono = font('GeistMono-Regular.ttf', 18, weight=400)
d.text((60, 92), 'Desk2D', font=font('Geist-SemiBold.ttf', 40, weight=640), fill=(232, 238, 246))
if lang == 'da':
    d.text((60, 190), 'Rigtig', font=sans_b, fill=(232, 238, 246))
    d.text((60, 262), '2D CAD.', font=sans_b, fill=(232, 238, 246))
    d.text((60, 334), 'Lokalt.', font=sans_b, fill=(63, 224, 255))
    d.text((60, 432), 'Browser & Windows desktop', font=sans, fill=(169, 182, 199))
    d.text((60, 470), 'DWG · DXF · Vektor-PDF', font=sans, fill=(169, 182, 199))
    d.text((60, 548), 'desk2d.com/da  ·  intet abonnement', font=mono, fill=(125, 139, 160))
else:
    d.text((60, 190), 'Real', font=sans_b, fill=(232, 238, 246))
    d.text((60, 262), '2D CAD.', font=sans_b, fill=(232, 238, 246))
    d.text((60, 334), 'Local.', font=sans_b, fill=(63, 224, 255))
    d.text((60, 432), 'Browser & Windows desktop', font=sans, fill=(169, 182, 199))
    d.text((60, 470), 'DWG · DXF · Vector PDF', font=sans, fill=(169, 182, 199))
    d.text((60, 548), 'desk2d.com  ·  zero subscription', font=mono, fill=(125, 139, 160))
bg.save(out, 'PNG', optimize=True)
print(out, os.path.getsize(out) // 1024, 'kB')
