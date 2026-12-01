#!/usr/bin/env python3
"""Makes the cover of a scenario in the Wildcard Group house style (new file, 1 December 2026, GNU GPL v3).

A cover is 4:3 (800 x 600), has no text in it and is own artwork: a navy field with the Wildcard Group wave bundle (the same
algorithm as the bands of the game page, tools/generate_bands.py) and one simple motif in teal, white and orange. Brand colours
only: navy #0B2641, teal #005670, orange #E7853C, never black.

    python3 tools/make_cover.py captcha ../bnb-scenarios/covers/<scenario-id>.webp
    python3 tools/make_cover.py --list
    python3 tools/make_cover.py captcha cover.svg          # an .svg output skips the conversion

Needs macOS (sips renders the SVG) and cwebp for .webp. The SVG itself is plain and can be opened in any editor or in Canva.
"""
import argparse
import os
import shutil
import subprocess
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from generate_bands import wave_band, dot_grid, STOPS_NAVY  # noqa: E402

W, H = 800, 600
NAVY, TEAL, ORANGE, WHITE, MIST = '#0B2641', '#005670', '#E7853C', '#FFFFFF', '#9CC7D6'
PANEL = '#12395E'   # navy, lifted, for windows and screens


def key(x, y, w, h, inner=''):
    return ('<g transform="translate(%d,%d)"><rect width="%d" height="%d" rx="12" fill="%s" stroke="%s" stroke-width="4"/>%s</g>'
            % (x, y, w, h, NAVY, ORANGE, inner))


def motif_captcha():
    window = ('<rect x="-190" y="-150" width="380" height="250" rx="16" fill="%s" stroke="%s" stroke-width="4"/>'
              '<path d="M-190,-110 H190" stroke="%s" stroke-width="3"/>'
              '<circle cx="-166" cy="-130" r="6" fill="%s"/><circle cx="-146" cy="-130" r="6" fill="%s"/><circle cx="-126" cy="-130" r="6" fill="%s"/>'
              '<rect x="-150" y="-80" width="72" height="72" rx="10" fill="%s" stroke="%s" stroke-width="4"/>'
              '<path d="M-134,-44 L-120,-28 L-92,-62" fill="none" stroke="%s" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>'
              '<rect x="-56" y="-70" width="190" height="14" rx="7" fill="%s" opacity=".8"/>'
              '<rect x="-56" y="-44" width="140" height="14" rx="7" fill="%s" opacity=".5"/>'
              '<rect x="-150" y="20" width="280" height="12" rx="6" fill="%s" opacity=".35"/>'
              '<rect x="-150" y="44" width="220" height="12" rx="6" fill="%s" opacity=".35"/>'
              % (PANEL, WHITE, WHITE, MIST, MIST, MIST, NAVY, WHITE, ORANGE, WHITE, MIST, MIST, MIST))
    win = ('<g fill="%s"><rect x="14" y="14" width="14" height="14" rx="2"/><rect x="32" y="14" width="14" height="14" rx="2"/>'
           '<rect x="14" y="32" width="14" height="14" rx="2"/><rect x="32" y="32" width="14" height="14" rx="2"/></g>' % WHITE)
    clip = ('<rect x="14" y="14" width="34" height="38" rx="5" fill="none" stroke="%s" stroke-width="4"/>'
            '<rect x="22" y="8" width="18" height="10" rx="4" fill="%s"/>' % (WHITE, ORANGE))
    enter = '<path d="M50,16 V38 H16 M28,26 L16,38 L28,50" fill="none" stroke="%s" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>' % WHITE
    keys = key(-170, 96, 62, 62, win) + key(-80, 96, 62, 62, clip) + key(10, 96, 88, 62, '<g transform="translate(14,0)">' + enter + '</g>')
    return window + keys


def motif_alerts():
    out = ''
    for i, (x, y, s, c) in enumerate([(-130, -80, 1.0, ORANGE), (20, -110, .8, WHITE), (110, 10, 1.1, ORANGE), (-60, 40, .8, MIST),
                                      (-170, 70, .6, WHITE), (60, 90, .7, MIST), (160, -90, .6, WHITE)]):
        out += ('<g transform="translate(%d,%d) scale(%.2f)"><path d="M0,-52 L50,38 H-50 Z" fill="%s" stroke="%s" stroke-width="5" stroke-linejoin="round"/>'
                '<path d="M0,-20 V14" stroke="%s" stroke-width="9" stroke-linecap="round"/><circle cx="0" cy="28" r="6" fill="%s"/></g>'
                % (x, y, s, PANEL, c, c, c))
    return out


def motif_insider():
    return ('<rect x="40" y="-140" width="150" height="250" rx="10" fill="%s" stroke="%s" stroke-width="5"/>'
            '<path d="M40,-140 L100,-120 V90 L40,110" fill="%s" stroke="%s" stroke-width="5" stroke-linejoin="round"/>'
            '<circle cx="-100" cy="-70" r="40" fill="%s" stroke="%s" stroke-width="5"/>'
            '<path d="M-170,110 C-170,20 -30,20 -30,110 Z" fill="%s" stroke="%s" stroke-width="5" stroke-linejoin="round"/>'
            '<path d="M-10,40 H70 M40,16 L70,40 L40,64" fill="none" stroke="%s" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>'
            % (PANEL, WHITE, TEAL, WHITE, PANEL, WHITE, PANEL, WHITE, ORANGE))


def motif_laptop():
    return ('<rect x="-150" y="-130" width="300" height="190" rx="14" fill="%s" stroke="%s" stroke-width="5"/>'
            '<path d="M-190,60 H190 L160,100 H-160 Z" fill="%s" stroke="%s" stroke-width="5" stroke-linejoin="round"/>'
            '<rect x="-50" y="-80" width="100" height="100" rx="10" fill="none" stroke="%s" stroke-width="5"/>'
            '<g stroke="%s" stroke-width="5" stroke-linecap="round"><path d="M-30,-100 V-80 M0,-100 V-80 M30,-100 V-80 M-30,20 V40 M0,20 V40 M30,20 V40 M-70,-50 H-50 M-70,-20 H-50 M50,-50 H70 M50,-20 H70"/></g>'
            '<circle cx="0" cy="-30" r="16" fill="%s"/>' % (PANEL, WHITE, TEAL, WHITE, ORANGE, ORANGE, ORANGE))


def motif_sim():
    return ('<rect x="-90" y="-150" width="180" height="300" rx="26" fill="%s" stroke="%s" stroke-width="5"/>'
            '<rect x="-70" y="-120" width="140" height="210" rx="10" fill="%s"/>'
            '<circle cx="0" cy="118" r="12" fill="none" stroke="%s" stroke-width="4"/>'
            '<path d="M-30,-90 H20 L40,-70 V-10 H-30 Z" fill="%s" stroke="%s" stroke-width="4" stroke-linejoin="round"/>'
            '<rect x="-16" y="-62" width="28" height="30" rx="4" fill="none" stroke="%s" stroke-width="3"/>'
            '<path d="M110,-40 H190 M160,-70 L190,-40 L160,-10 M190,60 H110 M140,30 L110,60 L140,90" fill="none" stroke="%s" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>'
            % (PANEL, WHITE, NAVY, WHITE, TEAL, WHITE, WHITE, ORANGE))


def motif_ransom():
    return ('<circle cx="70" cy="-20" r="110" fill="%s" stroke="%s" stroke-width="5"/>'
            '<path d="M70,-20 V-90 M70,-20 L122,10" fill="none" stroke="%s" stroke-width="9" stroke-linecap="round"/>'
            '<g stroke="%s" stroke-width="4" stroke-linecap="round"><path d="M70,-120 V-108 M70,80 V68 M-30,-20 H-18 M158,-20 H170"/></g>'
            '<path d="M-150,10 V-40 A50,50 0 0 1 -50,-40 V10" fill="none" stroke="%s" stroke-width="12" stroke-linecap="round"/>'
            '<rect x="-175" y="0" width="150" height="120" rx="14" fill="%s" stroke="%s" stroke-width="5"/>'
            '<circle cx="-100" cy="52" r="14" fill="%s"/><path d="M-100,60 V88" stroke="%s" stroke-width="9" stroke-linecap="round"/>'
            % (PANEL, WHITE, ORANGE, MIST, WHITE, TEAL, WHITE, NAVY, NAVY))


# ---- motifs for the scenarios of the starter set (each follows the cover_alt text of its scenario) -------------------------------
def motif_finance():
    """A finance desk late in the evening: stacked folders, a laptop and a desk phone under one lamp."""
    return (f'<path d="M-210,118 H210" stroke="{WHITE}" stroke-width="5"/>'
            f'<path d="M96,-44 L150,-30 L236,118 H60 Z" fill="{WHITE}" opacity=".07"/>'                                   # cone of light
            f'<rect x="-190" y="84" width="140" height="34" rx="6" fill="{PANEL}" stroke="{WHITE}" stroke-width="4"/>'
            f'<rect x="-180" y="50" width="140" height="34" rx="6" fill="{PANEL}" stroke="{WHITE}" stroke-width="4"/>'
            f'<rect x="-170" y="16" width="140" height="34" rx="6" fill="{PANEL}" stroke="{ORANGE}" stroke-width="4"/>'
            f'<path d="M-170,16 V8 H-140 V16" fill="{ORANGE}"/>'
            f'<rect x="-20" y="-40" width="130" height="92" rx="8" fill="{PANEL}" stroke="{WHITE}" stroke-width="4"/>'
            f'<path d="M-6,-24 H96 M-6,-8 H70 M-6,8 H84" stroke="{MIST}" stroke-width="5" stroke-linecap="round" opacity=".7"/>'
            f'<path d="M-40,56 H130 L118,70 H-28 Z" fill="{TEAL}" stroke="{WHITE}" stroke-width="4" stroke-linejoin="round"/>'
            f'<rect x="130" y="84" width="60" height="34" rx="8" fill="{PANEL}" stroke="{WHITE}" stroke-width="4"/>'       # desk phone
            f'<path d="M138,84 C144,60 176,60 182,84" fill="none" stroke="{ORANGE}" stroke-width="9" stroke-linecap="round"/>'
            f'<rect x="196" y="108" width="40" height="10" rx="3" fill="{WHITE}"/>'                                         # lamp: base, stem, arm, shade
            f'<path d="M216,108 V10 L150,-50" fill="none" stroke="{WHITE}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>'
            f'<g transform="translate(128,-58) rotate(28)"><path d="M-40,-8 H34 L48,28 H-54 Z" fill="{ORANGE}" stroke="{WHITE}" stroke-width="4" stroke-linejoin="round"/></g>')


def motif_chair():
    """An empty executive chair in a glass meeting room, a phone face down on the table."""
    return (f'<rect x="-210" y="-150" width="420" height="270" rx="10" fill="none" stroke="{MIST}" stroke-width="3" opacity=".45"/>'
            f'<path d="M0,-150 V120" stroke="{MIST}" stroke-width="3" opacity=".35"/>'
            f'<rect x="-190" y="60" width="380" height="16" rx="6" fill="{TEAL}" stroke="{WHITE}" stroke-width="4"/>'
            f'<rect x="-40" y="-110" width="100" height="130" rx="34" fill="{PANEL}" stroke="{WHITE}" stroke-width="5"/>'
            f'<rect x="-52" y="22" width="124" height="28" rx="12" fill="{PANEL}" stroke="{WHITE}" stroke-width="5"/>'
            f'<path d="M10,50 V86 M-40,100 L10,86 L60,100" stroke="{WHITE}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>'
            f'<g transform="translate(90,30) rotate(-8)"><rect width="58" height="30" rx="6" fill="{NAVY}" stroke="{ORANGE}" stroke-width="4"/>'
            f'<circle cx="46" cy="9" r="4" fill="{ORANGE}"/></g>')


def motif_dominoes():
    """A row of falling dominoes across an architect's drawing table."""
    out = (f'<path d="M-210,100 L-170,40 H190 L230,100 Z" fill="{TEAL}" stroke="{WHITE}" stroke-width="4" stroke-linejoin="round"/>'
           f'<path d="M-130,40 L-150,100 M-40,40 L-50,100 M50,40 L50,100 M140,40 L150,100 M-190,70 H210" stroke="{MIST}" stroke-width="2" opacity=".5"/>')
    # dominoes: standing at the left, then tilting more and more to the right, the last one lies flat
    for i, ang in enumerate([0, 0, 8, 22, 40, 62, 90]):
        x = -150 + i * 52
        col = ORANGE if i == 6 else WHITE
        out += (f'<g transform="translate({x},40) rotate({ang})"><rect x="-14" y="-100" width="28" height="100" rx="5" fill="{PANEL}" stroke="{col}" stroke-width="4"/>'
                f'<path d="M-14,-50 H14" stroke="{col}" stroke-width="3"/><circle cx="0" cy="-75" r="4" fill="{col}"/><circle cx="0" cy="-25" r="4" fill="{col}"/></g>')
    return out


def motif_box():
    """A half-packed cardboard box, a laptop still logged in and a farewell card."""
    return (f'<path d="M-210,118 H210" stroke="{WHITE}" stroke-width="5"/>'
            f'<path d="M-190,0 L-150,-40 H-30 L10,0 Z" fill="{TEAL}" stroke="{WHITE}" stroke-width="4" stroke-linejoin="round"/>'          # open flaps
            f'<rect x="-190" y="0" width="200" height="118" rx="6" fill="{PANEL}" stroke="{WHITE}" stroke-width="4"/>'
            f'<rect x="-150" y="-66" width="50" height="70" rx="5" fill="{PANEL}" stroke="{ORANGE}" stroke-width="4" transform="rotate(-8 -125 -30)"/>'   # folder sticking out
            f'<circle cx="-50" cy="-34" r="20" fill="{PANEL}" stroke="{WHITE}" stroke-width="4"/><path d="M-62,-34 H-38 M-50,-46 V-22" stroke="{MIST}" stroke-width="4"/>'
            f'<rect x="50" y="-40" width="150" height="100" rx="8" fill="{PANEL}" stroke="{WHITE}" stroke-width="4"/>'                         # laptop, logged in
            f'<circle cx="125" cy="-8" r="14" fill="none" stroke="{ORANGE}" stroke-width="5"/><path d="M99,40 C103,18 147,18 151,40" fill="none" stroke="{ORANGE}" stroke-width="5" stroke-linecap="round"/>'
            f'<path d="M30,64 H220 L206,80 H44 Z" fill="{TEAL}" stroke="{WHITE}" stroke-width="4" stroke-linejoin="round"/>'
            f'<g transform="translate(96,84) rotate(-6)"><rect width="84" height="34" rx="4" fill="{WHITE}"/><path d="M42,0 V34" stroke="{NAVY}" stroke-width="2"/>'
            f'<path d="M62,17 l5,-7 l5,7 l-5,6 z" fill="{ORANGE}"/></g>')


def motif_horse():
    """A wooden horse in a server room, a vendor badge on its chest."""
    racks = ''.join(f'<rect x="{x}" y="-150" width="70" height="250" rx="6" fill="{PANEL}" stroke="{MIST}" stroke-width="3" opacity=".8"/>'
                    + ''.join(f'<circle cx="{x+14}" cy="{y}" r="4" fill="{TEAL if (i+j) % 3 else MIST}"/><path d="M{x+26},{y} h34" stroke="{MIST}" stroke-width="3" opacity=".6"/>'
                              for j, y in enumerate(range(-120, 90, 30)))
                    for i, x in enumerate((-250, 180)))
    return (racks +
            f'<rect x="-150" y="104" width="250" height="14" rx="4" fill="{PANEL}" stroke="{WHITE}" stroke-width="4"/>'                 # platform
            f'<circle cx="-110" cy="128" r="13" fill="{PANEL}" stroke="{WHITE}" stroke-width="4"/><circle cx="50" cy="128" r="13" fill="{PANEL}" stroke="{WHITE}" stroke-width="4"/>'
            f'<g fill="{TEAL}" stroke="{WHITE}" stroke-width="5" stroke-linejoin="round">'
            f'<path d="M-120,56 H-96 V106 H-120 Z M-70,56 H-46 V106 H-70 Z M10,56 H34 V106 H10 Z M52,56 H76 V106 H52 Z"/>'            # legs
            f'<path d="M-130,-14 Q-130,-30 -110,-30 H20 Q50,-30 62,-62 L72,-112 L112,-132 L146,-112 L152,-84 L116,-72 L100,-56 L92,-30 Q96,-12 84,56 H-100 Q-130,56 -130,26 Z"/>'
            f'</g>'
            f'<path d="M-130,-8 Q-168,10 -158,56" fill="none" stroke="{WHITE}" stroke-width="5" stroke-linecap="round"/>'               # tail
            f'<path d="M80,-118 L84,-146 L98,-124 Z" fill="{TEAL}" stroke="{WHITE}" stroke-width="4" stroke-linejoin="round"/>'          # ear
            f'<path d="M66,-70 L56,-26 M74,-100 L62,-62" stroke="{ORANGE}" stroke-width="6" stroke-linecap="round"/>'                  # mane
            f'<circle cx="122" cy="-100" r="5" fill="{WHITE}"/>'
            f'<path d="M72,-20 L76,2" stroke="{WHITE}" stroke-width="4" stroke-linecap="round"/>'                                       # lanyard
            f'<rect x="56" y="2" width="42" height="52" rx="6" fill="{ORANGE}" stroke="{WHITE}" stroke-width="4"/><circle cx="77" cy="18" r="7" fill="{NAVY}"/><path d="M66,42 H88" stroke="{NAVY}" stroke-width="4"/>')


def motif_factory():
    """A die-casting line in a dim factory hall, a crate of rejected castings in front."""
    return (f'<path d="M-210,118 H210" stroke="{WHITE}" stroke-width="5"/>'
            f'<path d="M-210,118 V-20 L-150,-60 V-20 L-90,-60 V-20 L-30,-60 V-20 L30,-60 V118" fill="{PANEL}" stroke="{WHITE}" stroke-width="5" stroke-linejoin="round"/>'  # sawtooth hall
            f'<rect x="-170" y="-130" width="26" height="76" fill="{PANEL}" stroke="{WHITE}" stroke-width="5"/>'
            f'<path d="M-170,-150 H-144" stroke="{MIST}" stroke-width="5" opacity=".6"/>'
            f'<rect x="-180" y="30" width="190" height="14" rx="4" fill="{TEAL}"/>'                                                         # conveyor
            f'<rect x="-120" y="-30" width="76" height="60" rx="6" fill="{TEAL}" stroke="{WHITE}" stroke-width="4"/>'                       # press
            f'<path d="M-82,-30 V-52" stroke="{WHITE}" stroke-width="8" stroke-linecap="round"/>'
            f'<path d="M-170,76 H-30" stroke="{MIST}" stroke-width="3" opacity=".5"/>'
            f'<path d="M60,118 V10 H110 V-20 H150 V118" fill="none" stroke="{MIST}" stroke-width="3" opacity=".0"/>'
            f'<path d="M60,70 L90,50 H190 L200,70 V118 H60 Z" fill="{PANEL}" stroke="{ORANGE}" stroke-width="5" stroke-linejoin="round"/>'  # crate
            + ''.join(f'<circle cx="{x}" cy="{y}" r="13" fill="{TEAL}" stroke="{WHITE}" stroke-width="3"/>' for x, y in ((92, 50), (128, 44), (164, 50), (110, 24), (146, 22)))
            + f'<path d="M80,86 H180 M80,102 H180" stroke="{ORANGE}" stroke-width="4" opacity=".8"/>')


MOTIFS = {'captcha': motif_captcha, 'alerts': motif_alerts, 'insider': motif_insider, 'laptop': motif_laptop, 'sim': motif_sim,
          'ransom': motif_ransom, 'finance': motif_finance, 'chair': motif_chair, 'dominoes': motif_dominoes, 'box': motif_box,
          'horse': motif_horse, 'factory': motif_factory}


def cover_svg(name, seed=20261201):
    wave = wave_band('c', W, H, t=7.0, seed=seed, strength=0.9, stops=STOPS_NAVY, sy=1.5, lane_gap=26, particles=300,
                     center_scale=0.6, spread=1.1)
    return ('<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d" viewBox="0 0 %d %d">\n'
            '<!-- Wildcard Group scenario cover, own artwork (wave bundle style of the Service Portfolio and the game bands). No text. -->\n'
            '<defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="%s"/><stop offset="1" stop-color="#0E3552"/></linearGradient></defs>\n'
            '<rect width="%d" height="%d" fill="url(#bg)"/>\n%s\n%s\n'
            '<rect x="0" y="%d" width="%d" height="6" fill="%s"/>\n'
            '<g transform="translate(%d,%d)" stroke-linecap="round" stroke-linejoin="round">%s</g>\n</svg>\n'
            % (W, H, W, H, NAVY, W, H, dot_grid('dots', W, H, step=14, r=0.8, op=0.22), wave, H - 6, W, TEAL, W // 2, H // 2 - 10, MOTIFS[name]()))


def render(svg_text, out):
    if out.endswith('.svg'):
        with open(out, 'w', encoding='utf-8') as f:
            f.write(svg_text)
        return
    tmp = tempfile.mkdtemp(prefix='cover-')
    try:
        svg = os.path.join(tmp, 'cover.svg')
        with open(svg, 'w', encoding='utf-8') as f:
            f.write(svg_text)
        small = os.path.join(tmp, 'cover.png')
        subprocess.run(['sips', '-s', 'format', 'png', svg, '--out', small], check=True, capture_output=True)
        if out.endswith('.webp'):
            subprocess.run(['cwebp', '-q', '84', small, '-o', out], check=True, capture_output=True)
        else:
            shutil.copy(small, out)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('motif', nargs='?', help='one of: ' + ', '.join(MOTIFS))
    ap.add_argument('out', nargs='?', help='output file (.webp, .png or .svg)')
    ap.add_argument('--seed', type=int, default=20261201, help='the wave bundle is the same for the same seed')
    ap.add_argument('--list', action='store_true')
    a = ap.parse_args()
    if a.list or not a.motif:
        print('\n'.join(MOTIFS))
        return 0
    if a.motif not in MOTIFS or not a.out:
        ap.error('give a motif (%s) and an output file' % ', '.join(MOTIFS))
    render(cover_svg(a.motif, a.seed), a.out)
    print('wrote', a.out, '(%d KB)' % (os.path.getsize(a.out) // 1024))
    return 0


if __name__ == '__main__':
    sys.exit(main())
