#!/usr/bin/env python3
import sys,os,json,time,shlex
from pathlib import Path
root=Path(__file__).resolve().parent
assert str(root).startswith('/private/tmp/huohuo-plugin-phase5-preparation'), 'isolated preparation acceptance only'
real=json.loads((root/'preparation-fixture.json').read_text())['python']
a=sys.argv[1:]
if a[:2]==['-m','venv']:
 p=Path(a[2])/'bin';p.mkdir(parents=True,exist_ok=True)
 wrapper=p/'python';wrapper.write_text('#!/bin/sh\nexec '+shlex.quote(str(Path(__file__)))+' "$@"\n');wrapper.chmod(0o700);sys.exit(0)
if a and a[0]=='-c' and 'json.dumps' in a[1] and 'version_info' in a[1]:
 print(json.dumps({'executable':str(Path(__file__)),'version':[3,13,11]}));sys.exit(0)
if 'install' in a and '--require-hashes' in a:
 if a[-1].endswith('build-requirements.lock'):
  print('Collecting setuptools==80.9.0',flush=True);print('Installing collected packages: setuptools',flush=True);sys.exit(0)
 print('Collecting numpy==2.5.4',flush=True);print('  Downloading numpy.whl (8 MB)',flush=True)
 count=0;previous=''
 while True:
  mode=(root/'preparation-mode').read_text().strip()
  if mode=='download' and count<4194304:
   count+=524288;print(f'Progress {count} of 8388608',flush=True)
  if mode=='retry' and previous!=mode: print('WARNING: Retrying (Retry(total=3)) after connection broken',flush=True)
  if mode=='fail': print('ERROR: connection timed out at https://example.invalid/private-test',flush=True);sys.exit(1)
  if mode=='ready': print('Installing collected packages: numpy',flush=True);sys.exit(0)
  previous=mode;time.sleep(1)
os.execv(real,[real,*a])
