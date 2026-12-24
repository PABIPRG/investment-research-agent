/** 旧版受管实例离线备份。使用备份 API 包含 WAL 中已提交的数据，并校验副本。 */
export const backupProgram = String.raw`
import hashlib,json,os,pathlib,shutil,sqlite3,sys,uuid
source,target=map(pathlib.Path,sys.argv[1:3]);request=sys.argv[3]
def sha(path):
 with path.open('rb') as stream:return hashlib.file_digest(stream,'sha256').hexdigest()
if target.exists():
 if (target/'backup-manifest.json').exists():
  report=json.loads((target/'backup-manifest.json').read_text())
  if report['request']!=request or report['source']!=str(source):raise RuntimeError('备份归属不符')
  for f in report['files']:
   relative=pathlib.Path(f['path'])
   if relative.is_absolute() or '..' in relative.parts:raise RuntimeError('备份路径无效')
   if sha(target/relative)!=f['sha256']:raise RuntimeError('备份校验失败')
  sys.exit(0)
 owner=json.loads((target/'.backup-in-progress.json').read_text())
 if owner!={'request':request,'source':str(source)}:raise RuntimeError('不接管未知备份目录')
 target.rename(target.with_name(target.name+'.incomplete-'+str(uuid.uuid4())))
target.mkdir(mode=0o700,parents=True)
(target/'.backup-in-progress.json').write_text(json.dumps({'request':request,'source':str(source)}))
(target/'.backup-in-progress.json').chmod(0o600)
files=[]
for root,dirs,names in os.walk(source,followlinks=False):
 dirs[:]=sorted(d for d in dirs if d not in ('node_modules','cache','python','__pycache__'))
 if any((pathlib.Path(root)/d).is_symlink() for d in dirs):raise RuntimeError('实例备份不接管未知目录链接')
 for name in sorted(names):
  item=pathlib.Path(root)/name
  if item.is_symlink():raise RuntimeError('实例备份不接管未知符号链接')
  if name.endswith(('-wal','-shm')):continue
  out=target/item.relative_to(source);out.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
  with item.open('rb') as stream:sqlite=stream.read(16)==bytes.fromhex('53514c69746520666f726d6174203300')
  if sqlite:
   src=sqlite3.connect(item.as_uri()+'?mode=ro',uri=True);dst=sqlite3.connect(out)
   try:
    src.backup(dst)
    if dst.execute('PRAGMA integrity_check').fetchone()[0]!='ok':raise RuntimeError('SQLite 备份不可读')
   finally:src.close();dst.close()
  else:shutil.copyfile(item,out)
  out.chmod(0o600)
  with out.open('rb') as stream:os.fsync(stream.fileno())
  files.append({'path':str(item.relative_to(source)),'sha256':sha(out),'sqlite':sqlite})
  if len(files)>200000:raise RuntimeError('备份文件数超出已支持范围')
with (target/'backup-manifest.json').open('x') as stream:
 json.dump({'format':1,'request':request,'source':str(source),'files':files},stream);stream.flush();os.fsync(stream.fileno())
(target/'backup-manifest.json').chmod(0o600)
`
