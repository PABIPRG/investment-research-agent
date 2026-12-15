"""为两个 DSH 客户端构建同一份离线下载资源。只收录清单内的文件。"""
import base64
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
SKILL = ROOT / 'product' / 'huohuo-strategy-author'
PLUGINS = Path('huohuo/strategies/plugins')
sys.path.insert(0, str(SKILL / 'scripts'))
from strategy import archive, checked_manifest, package


def encoded(content):
    return base64.b64encode(content).decode('ascii')


def text_bytes(path):
    return path.read_text(encoding='utf-8').encode('utf-8')


def downloads():
    files = {name: text_bytes(SKILL / name) for name in (
        'SKILL.md', 'agents/openai.yaml', 'references/guide.md', 'scripts/strategy.py',
    )}
    for name in ('LICENSE', 'LICENSES/PolyForm-Noncommercial-1.0.0.md',
                 'LICENSES/Huohuo-Personal-Investment-1.0.0.md'):
        files[name] = text_bytes(ROOT / name)
    # 保留校验器相对导入，排除实例、数据库和注册表装配。
    for folder in ('huohuo', 'huohuo/strategies', PLUGINS.as_posix()):
        files[f'scripts/{folder}/__init__.py'] = b''
    for name in ('contracts.py', 'manifest.py', 'dsl.py', 'installer.py'):
        files[f'scripts/{PLUGINS.as_posix()}/{name}'] = text_bytes(ROOT / 'sidecar' / PLUGINS / name)
    demos = []
    for slug, level in [('ma-cross', '入门'), ('breakout', '进阶'), ('ma-atr', '高级')]:
        source = SKILL / 'assets' / (slug + '.json')
        manifest = checked_manifest(source)
        data = package(manifest)
        filename = slug + '.hhstrat.zip'
        files['assets/' + source.name] = text_bytes(source)
        files['examples/' + filename] = data
        demos.append({'file': filename, 'name': manifest['display_name'], 'level': level,
                      'summary': manifest['summary'], 'base64': encoded(data)})
    return dict(demos=demos, guide=files['references/guide.md'].decode('utf-8'),
                kit=encoded(archive({f'{SKILL.name}/{name}': data for name, data in files.items()})))


if __name__ == '__main__':
    print(json.dumps(downloads(), ensure_ascii=False))
