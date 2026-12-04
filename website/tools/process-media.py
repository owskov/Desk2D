"""Compress raw Desk2D captures into self-hosted, web-ready media for website/src/media/.

Requires: Python 3.10+, Pillow, numpy, imageio-ffmpeg (bundled ffmpeg binary).

  python -I website/tools/process-media.py video <recording.mp4> <name> [--auto-trim] [--start S] [--end S]
         [--crop X:Y:W:H] [--width 1600] [--loop-from S] [--poster-at S]
  python -I website/tools/process-media.py image <screenshot.png> <name> [--crop X:Y:W:H] [--widths 2400,1600,960]

Videos are re-encoded at real-time speed (never sped up) to H.264 MP4 + VP9 WebM, muted, with a WebP poster.
Screenshots become WebP at several widths for srcset.
"""
import argparse
import os
import subprocess
import sys

import imageio_ffmpeg
import numpy as np
from PIL import Image

FF = imageio_ffmpeg.get_ffmpeg_exe()
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.normpath(os.path.join(HERE, '..', 'src', 'media'))


def run(cmd):
    r = subprocess.run(cmd, capture_output=True)
    if r.returncode != 0:
        sys.stderr.write(r.stderr.decode(errors='replace')[-3000:])
        raise SystemExit(f'ffmpeg failed: {" ".join(cmd[:6])} ...')
    return r


def motion_bounds(src, fps=30.0, thresh=2.0):
    w, h = 320, 180
    raw = run([FF, '-v', 'error', '-i', src, '-vf', f'fps={fps},scale={w}:{h}', '-f', 'rawvideo', '-pix_fmt', 'gray', '-']).stdout
    n = len(raw) // (w * h)
    fr = np.frombuffer(raw[: n * w * h], dtype=np.uint8).reshape(n, h, w).astype(np.int16)
    d = np.array([0.0] + [float(np.abs(fr[i] - fr[i - 1]).mean()) for i in range(1, n)])
    moving = np.where(d > thresh)[0]
    if len(moving) == 0:
        return 0.0, n / fps
    return moving[0] / fps, moving[-1] / fps


def video(a):
    os.makedirs(OUT, exist_ok=True)
    start, end = a.start, a.end
    if a.auto_trim:
        m0, m1 = motion_bounds(a.src)
        start = max(0.0, m0 - a.lead) if start is None else start
        end = m1 + a.tail if end is None else end
    vf = []
    if a.crop:
        x, y, w, h = a.crop.split(':')
        vf.append(f'crop={w}:{h}:{x}:{y}')
    vf.append(f'scale={a.width}:-2:flags=lanczos')
    vf.append('format=yuv420p')
    trim = []
    if start is not None:
        trim += ['-ss', f'{start:.3f}']
    if end is not None:
        trim += ['-to', f'{end:.3f}']
    base = os.path.join(OUT, a.name)
    if a.loop_from is not None:
        # Rotate the (looping) clip so playback and poster start at loop_from: [loop_from..end] + [start..loop_from].
        # Frames are only reordered at the original loop seam — nothing is cut, sped up or retouched.
        s0, s1, mid = start or 0.0, end, a.loop_from
        graph = (f'[0:v]trim=start={mid}:end={s1},setpts=PTS-STARTPTS[a];'
                 f'[0:v]trim=start={s0}:end={mid},setpts=PTS-STARTPTS[b];'
                 f'[a][b]concat=n=2:v=1:a=0,{",".join(vf)}[v]')
        common = [FF, '-y', '-v', 'error', '-i', a.src, '-an', '-filter_complex', graph, '-map', '[v]', '-r', '30']
        poster_at = mid
    else:
        common = [FF, '-y', '-v', 'error'] + trim + ['-i', a.src, '-an', '-vf', ','.join(vf), '-r', '30']
        poster_at = start
    run(common + ['-c:v', 'libx264', '-profile:v', 'high', '-preset', 'slow', '-crf', str(a.crf), '-movflags', '+faststart', base + '.mp4'])
    if a.webm:
        run(common + ['-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', str(a.crf + 13), '-row-mt', '1', '-deadline', 'good', '-cpu-used', '2', base + '.webm'])
    # Poster = first frame of the clip as played, or the "result" frame given by --poster-at (source time),
    # so a visitor who never plays the clip (phones, reduced motion) still sees what the command does
    if a.poster_at is not None:
        poster_at = a.poster_at
    poster_png = base + '.poster.png'
    run([FF, '-y', '-v', 'error'] + (['-ss', f'{poster_at:.3f}'] if poster_at is not None else []) + ['-i', a.src, '-frames:v', '1', '-vf', ','.join(vf[:-1]), poster_png])
    Image.open(poster_png).convert('RGB').save(base + '-poster.webp', 'WEBP', quality=80, method=6)
    os.remove(poster_png)
    for ext in ('.mp4', '.webm', '-poster.webp') if a.webm else ('.mp4', '-poster.webp'):
        print(f'{a.name}{ext}: {os.path.getsize(base + ext) / 1024:.0f} kB')
    print(f'trim: start={start} end={end}')


def image(a):
    os.makedirs(OUT, exist_ok=True)
    im = Image.open(a.src).convert('RGB')
    if a.crop:
        x, y, w, h = map(int, a.crop.split(':'))
        im = im.crop((x, y, x + w, y + h))
    for w in [int(v) for v in a.widths.split(',')]:
        if w > im.width:
            continue
        h = round(im.height * w / im.width)
        out = os.path.join(OUT, f'{a.name}-{w}.webp')
        im.resize((w, h), Image.LANCZOS).save(out, 'WEBP', quality=a.quality, method=6)
        print(f'{a.name}-{w}.webp {w}x{h}: {os.path.getsize(out) / 1024:.0f} kB')


def main():
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest='kind', required=True)
    v = sub.add_parser('video')
    v.add_argument('src')
    v.add_argument('name')
    v.add_argument('--auto-trim', action='store_true')
    v.add_argument('--start', type=float)
    v.add_argument('--end', type=float)
    v.add_argument('--lead', type=float, default=0.6)
    v.add_argument('--tail', type=float, default=0.9)
    v.add_argument('--crop')
    v.add_argument('--width', type=int, default=1600)
    v.add_argument('--crf', type=int, default=27)
    v.add_argument('--loop-from', type=float, help='start the looping clip (and its poster) at this time; needs --start/--end')
    v.add_argument('--poster-at', type=float, help='take the poster from this source time (e.g. the finished result) instead of the first frame')
    v.add_argument('--webm', action='store_true', help='also emit a VP9 WebM (usually larger than the MP4 for UI captures)')
    i = sub.add_parser('image')
    i.add_argument('src')
    i.add_argument('name')
    i.add_argument('--crop')
    i.add_argument('--widths', default='2400,1600,960')
    i.add_argument('--quality', type=int, default=84)
    a = p.parse_args()
    video(a) if a.kind == 'video' else image(a)


if __name__ == '__main__':
    main()
