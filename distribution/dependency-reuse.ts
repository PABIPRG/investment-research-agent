/** Local-only reuse. Never imports source packages or mutates the source environment. */
export type DependencyContract = Record<string, string>
export const dependencyContractRunner = String.raw`import hashlib,json,pathlib,re,sys
from pip._vendor.packaging.requirements import Requirement
from pip._vendor.packaging.utils import canonicalize_name,canonicalize_version
pins = {}
for lock in sys.argv[1:]:
    for line in pathlib.Path(lock).read_text(encoding='utf-8').replace(chr(92) + chr(10), ' ').splitlines():
        line = line.strip()
        if not line or line.startswith('#'):
            continue
        req = Requirement(re.split(r'\s+--hash=', line, maxsplit=1)[0])
        specs = list(req.specifier)
        if req.url or req.extras or len(specs) != 1 or specs[0].operator != '==' or '*' in specs[0].version:
            raise ValueError('Reuse requires exact pins')
        if req.marker and not req.marker.evaluate():
            continue
        hashes = set(re.findall(r'--hash=sha256:([a-f0-9]{64})(?=\s|$)', line))
        if not hashes:
            raise ValueError('Reuse requires locked artifact hashes')
        name,version = canonicalize_name(req.name),canonicalize_version(specs[0].version)
        if name in pins:
            old_version,old_hashes = pins[name]
            if old_version != version:
                raise ValueError('Conflicting pins')
            hashes &= old_hashes
            if not hashes:
                raise ValueError('Conflicting artifact hashes')
        pins[name] = version,hashes
print(json.dumps({name:hashlib.sha256(json.dumps([version,sorted(hashes)]).encode()).hexdigest() for name,(version,hashes) in sorted(pins.items())}), flush=True)`

// Copy only RECORD-verified distributions with unchanged pins AND artifact hashes.
// Build a fresh venv first: its interpreter, pip, paths and launchers stay local.
// Unknown layouts, editable installs, .pth files and incomplete RECORDs use pip.
export const dependencyReuseRunner = String.raw`import base64,csv,hashlib,importlib.metadata as metadata,json,os,pathlib,shutil,sys,sysconfig
from pip._vendor.distlib.scripts import ScriptMaker
from pip._vendor.packaging.utils import canonicalize_name
source = pathlib.Path(sys.argv[1]).resolve()
target = pathlib.Path(sys.prefix).resolve()
allowed = set(json.loads(sys.argv[2])) - {'pip'}
if source == target:
    raise ValueError('Reuse source must be separate')
sites = {pathlib.Path(sysconfig.get_path(key)).resolve() for key in ('purelib','platlib')}
source_sites = [source / site.relative_to(target) for site in sorted(sites)]
reused = []
def file_record(path):
    with path.open('rb') as stream:
        digest = hashlib.file_digest(stream,'sha256').digest()
    return base64.urlsafe_b64encode(digest).rstrip(b'=').decode(),path.stat().st_size
def safe_file(path, root):
    if not path.resolve().is_relative_to(root):
        return False
    return all(not item.is_symlink() for item in [path,*path.parents] if item != root and item.is_relative_to(root))
for dist in metadata.distributions(path=[str(site) for site in source_sites]):
    name = canonicalize_name(dist.metadata.get('Name',''))
    if name not in allowed:
        continue
    files = dist.files
    if not files or not dist.read_text('WHEEL') or dist.read_text('direct_url.json'):
        continue
    entries = {ep.name:ep for ep in dist.entry_points if ep.group in ('console_scripts','gui_scripts')}
    pending,records,scripts = [],[],[]
    valid = True
    for item in files:
        old = pathlib.Path(dist.locate_file(item))
        if item.suffix == '.pyc' or '__pycache__' in item.parts:
            continue
        if item.suffix == '.pth' or not old.is_file() or not safe_file(old, source):
            valid = False; break
        relative = old.resolve().relative_to(source)
        dest = target / relative
        if dest.exists() or dest.is_symlink():
            valid = False; break
        checksum,size = file_record(old)
        if item.hash:
            if item.hash.mode != 'sha256' or checksum != item.hash.value:
                valid = False; break
        elif item.name != 'RECORD':
            valid = False; break
        if item.size is not None and item.size != size:
            valid = False; break
        if not any(old.resolve().is_relative_to(site) for site in source_sites):
            # Only declared entry-point scripts can be relocated safely.
            stem = old.name.removesuffix('.exe').removesuffix('-script.py')
            if old.parent.resolve() != source / ('Scripts' if os.name == 'nt' else 'bin') or stem not in entries:
                valid = False; break
            scripts.append(stem)
            continue
        if item.name == 'RECORD':
            record_dest = dest
        else:
            pending.append((old,dest,str(item),checksum,size))
    if not valid or not any(item.name == 'RECORD' for item in files):
        continue
    # No writes until every file in this distribution has been verified.
    for old,dest,relative,checksum,size in pending:
        dest.parent.mkdir(parents=True,exist_ok=True)
        shutil.copyfile(old,dest)
        shutil.copymode(old,dest)
        if file_record(dest) != (checksum,size):
            raise ValueError('Source dependency changed during copying')
        records.append([relative,'sha256=' + checksum,str(size)])
    maker = ScriptMaker(None,str(target / ('Scripts' if os.name == 'nt' else 'bin')))
    maker.executable = sys.executable
    maker.variants = {''}
    maker.clobber = False
    for script in sorted(set(scripts)):
        ep = entries[script]
        for generated in maker.make(ep.name + ' = ' + ep.value, {'gui':ep.group == 'gui_scripts'}):
            path = pathlib.Path(generated)
            checksum,size = file_record(path)
            records.append([os.path.relpath(path,record_dest.parent.parent),'sha256=' + checksum,str(size)])
    records.append([os.path.relpath(record_dest,record_dest.parent.parent),'',''])
    record_dest.parent.mkdir(parents=True,exist_ok=True)
    with record_dest.open('w',newline='',encoding='utf-8') as stream:
        csv.writer(stream).writerows(records)
    reused.append(name)
print(json.dumps(sorted(reused)),flush=True)`
