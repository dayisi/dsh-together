"""Check the actual archive with the platform Python tarfile implementation; never extract it."""
import copy
import hashlib
import io
import json
from pathlib import Path
import sys
import tarfile


def verify_archive(data, directory_hashes, manifest_hashes, directory_names, manifest_directories):
    assert directory_names == set(manifest_directories), "directory/manifest directory set mismatch"
    assert directory_hashes == manifest_hashes, "directory/manifest file set or hash mismatch"
    seen = set()
    archived = {}
    archived_directories = set()
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        for member in archive:
            name = member.name.rstrip("/") if member.isdir() else member.name
            parts = name.split("/")
            assert "\\" not in name and parts[0] == "together", f"unsafe archive path: {name}"
            assert all(part not in ("", ".", "..") for part in parts), f"unsafe archive path: {name}"
            assert name not in seen, f"duplicate archive member: {name}"
            seen.add(name)
            assert member.isdir() or member.isfile(), f"unsupported archive member: {name}"
            if member.isdir():
                archived_directories.add("/".join(parts[1:]))
            if member.isfile():
                assert len(parts) > 1, f"unsafe archive file: {name}"
                archived["/".join(parts[1:])] = hashlib.sha256(archive.extractfile(member).read()).hexdigest()
    assert archived_directories == directory_names, "archive directory set mismatch"
    assert archived.keys() == directory_hashes.keys(), "archive file set mismatch"
    for name, digest in archived.items():
        assert digest == directory_hashes[name], f"archive content hash mismatch: {name}"
    return len(archived)


directory, archive_path, manifest_path = map(Path, sys.argv[1:])
directory_hashes = {}
directory_names = {""}
for path in directory.rglob("*"):
    assert not path.is_symlink(), f"unexpected directory symlink: {path}"
    if path.is_dir():
        directory_names.add(path.relative_to(directory).as_posix())
        continue
    assert path.is_file(), f"unexpected directory member: {path}"
    directory_hashes[path.relative_to(directory).as_posix()] = hashlib.sha256(path.read_bytes()).hexdigest()
manifest = json.loads(manifest_path.read_text())
manifest_hashes = manifest["togetherPayload"]
manifest_directories = manifest["togetherDirectories"]
data = archive_path.read_bytes()
count = verify_archive(data, directory_hashes, manifest_hashes, directory_names, manifest_directories)

# Mutate actual members, including an AppleDouble file, so a self-hash-only check cannot pass.
with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
    members = [(member, archive.extractfile(member).read() if member.isfile() else None) for member in archive]
target = next(member.name for member, content in members if member.isfile() and Path(member.name).name.startswith("._") and content)


def mutated_archive(kind):
    output = io.BytesIO()
    with tarfile.open(fileobj=output, mode="w:gz", format=tarfile.USTAR_FORMAT) as archive:
        for original, content in members:
            member = copy.copy(original)
            if kind == "missingDirectory" and member.isdir() and member.name.rstrip("/") == "together/compaction-ownership":
                continue
            if member.name == target:
                if kind == "missingAppleDouble":
                    continue
                if kind == "wrongBytes":
                    content = bytes([content[0] ^ 1]) + content[1:]
                if kind == "duplicate":
                    archive.addfile(member, io.BytesIO(content))
                if kind == "traversal":
                    member.name = "together/../outside"
                if kind == "absolutePath":
                    member.name = "/together/outside"
                if kind == "symlink":
                    member.type = tarfile.SYMTYPE
                    member.linkname = "../outside"
                    member.size = 0
                    content = None
                if kind == "extraDirectory":
                    extra = tarfile.TarInfo("together/unexpected-directory")
                    extra.type = tarfile.DIRTYPE
                    archive.addfile(extra)
                if kind == "extraMember":
                    extra = copy.copy(member)
                    extra.name = "together/unexpected-file"
                    archive.addfile(extra, io.BytesIO(content))
            archive.addfile(member, io.BytesIO(content) if content is not None else None)
    return output.getvalue()


rejected = []
for kind, message in [
    ("missingAppleDouble", "archive file set mismatch"),
    ("wrongBytes", "archive content hash mismatch"),
    ("duplicate", "duplicate archive member"),
    ("traversal", "unsafe archive path"),
    ("absolutePath", "unsafe archive path"),
    ("symlink", "unsupported archive member"),
    ("extraMember", "archive file set mismatch"),
    ("missingDirectory", "archive directory set mismatch"),
    ("extraDirectory", "archive directory set mismatch"),
    ("manifestHashDrift", "directory/manifest file set or hash mismatch"),
]:
    changed_manifest = dict(manifest_hashes)
    if kind == "manifestHashDrift":
        changed_manifest[target.removeprefix("together/")] = "0" * 64
    try:
        verify_archive(data if kind == "manifestHashDrift" else mutated_archive(kind), directory_hashes, changed_manifest, directory_names, manifest_directories)
    except AssertionError as error:
        assert message in str(error), f"{kind} failed for the wrong reason: {error}"
        rejected.append(kind)
    else:
        raise AssertionError(f"negative archive check was accepted: {kind}")

print(json.dumps({"archiveFiles": count, "archiveDirectories": len(directory_names), "appleDoubleFiles": sum(Path(name).name.startswith("._") for name in directory_hashes), "directoryManifestAndArchiveHashesEqual": True, "negativeChecksRejected": rejected}))
