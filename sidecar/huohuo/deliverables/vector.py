"""静态图的公共画布。所有文字仅为 UTF-8 文本节点，不接受 SVG 片段、样式或外部资源。"""
from html import escape
import re
from unicodedata import east_asian_width, combining

from ..contracts import Invalid

INK = '#162e40'
MUTED = '#486173'
TEAL = '#006e63'
PAPER = '#ffffff'
COLORS = (TEAL, '#2953a1', '#965212', '#794989')


def xml(value):
    if re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]', value):
        raise Invalid('图中含有无效字符')
    return escape(value)


def measure(value):
    """按字体 em 估计占宽。为不同平台的中文、宽拉丁字母及符号留出余量。"""
    return sum(0 if combining(c) else 1.05 if east_asian_width(c) in 'WFA' or c in 'MW@%&mw'
               else .8 if c.isupper() else .67 for c in value)


def wrap(value, width, size):
    result = []
    for paragraph in value.splitlines() or ['']:
        line, used = '', 0
        for char in paragraph:
            delta = measure(char) * size
            if used + delta > width and line:
                result.append(line)
                line, used = '', 0
            line += char
            used += delta
        result.append(line)
    return result


def label(x, y, value, size=15, color=INK, *, bold=False, anchor='start'):
    return (f'<text x="{x:g}" y="{y:g}" text-anchor="{anchor}" fill="{color}" '
            f'font-size="{size}" font-weight="{600 if bold else 400}">{xml(value)}</text>')


def rect(x, y, width, height, color=PAPER, radius=0, border='none'):
    return (f'<rect x="{x:g}" y="{y:g}" width="{width:g}" height="{height:g}" rx="{radius}" '
            f'fill="{color}" stroke="{border}"/>')


def canvas(title, kind, origin, graphic, notes, *, prefix, standalone):
    """标题、内容与注释共享静态画布，嵌到报告时沿用报告标题与来源区域。"""
    w, h, drawing = graphic
    width = max(800 if standalone else 560, w + 80)
    top, header = 24, ''
    if standalone:
        header = rect(0, 0, width, 6, TEAL)
        header += label(40, 48, '火火投研伙伴   /   ' + kind, 16, TEAL, bold=True)
        header += label(width - 40, 48, origin, 15, MUTED, anchor='end')
        top = 98
        for line in wrap(title, width - 88, 34):
            header += label(40, top, line, 34, bold=True)
            top += 45
    bottom = top + h + 26
    footer = ''
    if standalone:
        footer = rect(40, bottom, width - 80, 1, '#cfdbdf')
        bottom += 32
        for note in notes:
            for line in wrap(note, width - 88, 15):
                footer += label(40, bottom, line, 15, MUTED)
                bottom += 23
            bottom += 5
    height = bottom + (14 if standalone else 0)
    if width > 12000 or height > 16000 or width * height > 32_000_000:
        raise Invalid('图形尺寸过大，请分成多张图或精简说明')
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" '
            f'viewBox="0 0 {width} {height}" role="img" aria-labelledby="{prefix}-title" '
            'font-family="system-ui, PingFang SC, Microsoft YaHei, sans-serif">'
            f'<title id="{prefix}-title">{xml(title)} · {kind}</title>'
            f'{rect(0, 0, width, height)}{header}'
            f'<g transform="translate({(width-w)/2:g} {top})">{drawing}</g>{footer}</svg>')
