"""Rebuild the exact app archive consumed by both Harvey menu entry points."""
from pathlib import Path
import gzip
import hashlib
import io
import re
import sys
import tarfile

here = Path(__file__).resolve().parent
files = ["Dockerfile", "requirements.txt", "compose.yaml", "manager.sh", "app.py", "feishu.py", "patrol.py"]
files += [p.relative_to(here).as_posix() for folder in ("templates", "static") for p in (here/folder).iterdir() if p.is_file()]
if sys.argv[1:] == ["--check"]:
    entries = [here.parents[1] / name for name in ("harvey.sh", "cn/harvey.sh")]
    digests = {re.search(r'local tikivo_digest="([0-9a-f]{64})"', p.read_text(encoding="utf8"))[1] for p in entries}
    assert len(digests) == 1, "Chinese menu version mismatch"
    digest = digests.pop()
    data = (here / "releases" / (digest + ".tar.gz")).read_bytes()
    assert hashlib.sha256(data).hexdigest() == digest, "Package checksum mismatch"
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        assert sorted(archive.getnames()) == sorted("app/" + f for f in files)
        for name in files:
            assert archive.extractfile("app/" + name).read() == (here/name).read_bytes().replace(b"\r\n", b"\n"), name
    print("Archive contents and both menu checksums verified")
    sys.exit(0)
out = io.BytesIO()
with gzip.GzipFile(fileobj=out, mode="wb", mtime=0, filename="") as zipped:
    with tarfile.open(fileobj=zipped, mode="w", format=tarfile.USTAR_FORMAT) as archive:
        for name in sorted(files):
            content = (here / name).read_bytes().replace(b"\r\n", b"\n")
            entry = tarfile.TarInfo("app/" + name)
            entry.size = len(content)
            entry.mode = 0o644
            archive.addfile(entry, io.BytesIO(content))
digest = hashlib.sha256(out.getvalue()).hexdigest()
(here / "releases").mkdir(exist_ok=True)
(here / "releases" / (digest + ".tar.gz")).write_bytes(out.getvalue())
for script in (here.parents[1] / "harvey.sh", here.parents[1] / "cn/harvey.sh"):
    source = script.read_text(encoding="utf8")
    source, count = re.subn(r'local tikivo_digest="(?:[0-9a-f]{64}|@DIGEST@)"', f'local tikivo_digest="{digest}"', source)
    if count != 1:
        raise ValueError(f"Missing Tikivo menu in {script}")
    script.write_text(source, encoding="utf8", newline="\n")
print(digest)
