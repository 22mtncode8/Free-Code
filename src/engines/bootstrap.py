"""Private CPython entry point. The application supplies a single bounded JSON job."""
import ctypes
import hashlib
import json
from importlib import machinery
import os
from pathlib import Path
import stat
import sys
import threading
import time
import zipfile


def event(kind, **values):
    print(json.dumps({"kind": kind, **values}, ensure_ascii=False, allow_nan=False), flush=True, file=sys.__stdout__)


def digest(file):
    with open(file, "rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def private_path(p):
    props = p.lstat()
    if (getattr(props, "st_file_attributes", 0) & 1024 or stat.S_ISLNK(props.st_mode)
            or (stat.S_ISREG(props.st_mode) and props.st_nlink != 1)):
        raise ValueError("Недопустимая ссылка в папке движка")
    return props


INDEX = ".fc-inventory.json"
SOURCES = {}


def verify_group(root, expected):
    private_path(root)
    manifest = root / INDEX
    if not manifest.exists():
        raise ValueError("Нужно обновить локальные библиотеки движка")
    private_path(manifest)
    payload = manifest.read_bytes()
    if hashlib.sha256(payload).hexdigest() != expected:
        raise ValueError("Изменён перечень библиотек движка")
    remaining = json.loads(payload)

    def visit(directory, prefix):
        with os.scandir(directory) as entries:
            for entry in entries:
                rel = prefix + entry.name
                if rel == INDEX:
                    continue
                props = entry.stat(follow_symlinks=False)
                if getattr(props, "st_file_attributes", 0) & 1024 or entry.is_symlink():
                    raise ValueError("Недопустимая ссылка в папке движка")
                if entry.is_dir(follow_symlinks=False):
                    visit(entry.path, rel + "/")
                    continue
                record = remaining.pop(rel, None)
                if not record or props.st_size != record[0]:
                    raise ValueError("Изменились файлы движка. Восстановите библиотеки.")
                if rel.lower().endswith(".py"):
                    SOURCES[os.path.normcase(entry.path)] = record[1]
                elif rel.lower().endswith((".dll", ".pyd", ".exe", ".zip", ".so", ".dylib")):
                    if digest(entry.path) != record[1]:
                        raise ValueError("Изменена бинарная библиотека движка")
    visit(root, "")
    if remaining:
        raise ValueError("Не все файлы движка на месте. Восстановите библиотеки.")


class CheckedLoader(machinery.SourceFileLoader):
    # Verify exactly the bytes about to be imported. Never load .pyc from a
    # package directory or read 20,000 unused Python modules on every chat.
    def get_code(self, fullname):
        path = self.get_filename(fullname)
        source = self.get_data(path)
        key = os.path.normcase(path)
        if key in SOURCES:
            if hashlib.sha256(source).hexdigest() != SOURCES[key]:
                raise ImportError("Изменён исходный файл библиотеки движка")
        elif Path(path).resolve().parent != Path(__file__).resolve().parent:
            raise ImportError("Непроверенный Python-модуль")
        return self.source_to_code(source, path)


def install(target, wheels):
    root = Path(target)
    private_path(root)
    if any(root.iterdir()):
        raise ValueError("Нужен пустой каталог для распаковки")
    inventory = {}
    for i, wheel in enumerate(wheels):
        event("stage", phase="extract", component=wheel["name"], percent=int(100 * i / len(wheels)))
        src = Path(wheel["file"])
        private_path(src)
        if digest(src) != wheel["sha"]:
            raise ValueError("Повреждён пакет " + wheel["name"])
        with zipfile.ZipFile(src) as z:
            for item in z.infolist():
                parts = item.filename.split("/")
                if (item.is_dir() or item.filename.endswith(".pyc")):
                    continue
                if (any(s in ("", ".", "..") or "\\" in s or ":" in s or s[-1] in " ." for s in parts)
                        or stat.S_ISLNK(item.external_attr >> 16)):
                    raise ValueError("Неверное имя файла пакета")
                if parts[0].endswith(".data"):
                    # No entry points, installers, scripts or external data directories.
                    if len(parts) < 3 or parts[1] not in ("purelib", "platlib"):
                        continue
                    parts = parts[2:]
                dest = root.joinpath(*parts)
                dest.parent.mkdir(parents=True, exist_ok=True)
                with z.open(item) as source, open(dest, "xb") as out:
                    sha = hashlib.sha256()
                    while block := source.read(1024 * 1024):
                        sha.update(block)
                        out.write(block)
                inventory["/".join(parts)] = [item.file_size, sha.hexdigest()]
    payload = json.dumps(inventory, sort_keys=True, separators=(",", ":")).encode("utf-8")
    with open(root / INDEX, "xb") as file:
        file.write(payload)
    return {"hash": hashlib.sha256(payload).hexdigest()}


class MemoryInfo(ctypes.Structure):
    _fields_ = [("cb", ctypes.c_uint32), ("faults", ctypes.c_uint32)] + [
        (field, ctypes.c_size_t) for field in
        ("peak", "ram", "peak_paged", "paged", "peak_pool", "pool", "swap", "peak_swap", "private")]


def memory():
    if os.name != "nt":
        import resource
        return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * 1024
    info = MemoryInfo()
    info.cb = ctypes.sizeof(info)
    if not ctypes.windll.psapi.GetProcessMemoryInfo(ctypes.c_void_p(-1), ctypes.byref(info), info.cb):
        raise OSError("Невозможно измерить память процесса")
    return info.peak


def budget(mib):
    limit = mib * 1024 * 1024
    if os.name != "nt":
        import resource
        resource.setrlimit(resource.RLIMIT_AS, (limit, limit))
        return "rlimit"

    class Limits(ctypes.Structure):
        _fields_ = [("per_process", ctypes.c_int64), ("per_job", ctypes.c_int64),
                    ("flags", ctypes.c_uint32), ("minimum", ctypes.c_size_t),
                    ("maximum", ctypes.c_size_t), ("active", ctypes.c_uint32),
                    ("affinity", ctypes.c_size_t), ("priority", ctypes.c_uint32),
                    ("scheduling", ctypes.c_uint32), ("io", ctypes.c_uint64 * 6),
                    ("process_limit", ctypes.c_size_t), ("job_limit", ctypes.c_size_t),
                    ("peak_process", ctypes.c_size_t), ("peak_job", ctypes.c_size_t)]

    kernel = ctypes.windll.kernel32
    kernel.CreateJobObjectW.restype = ctypes.c_void_p
    job = ctypes.c_void_p(kernel.CreateJobObjectW(None, None))
    params = Limits()
    params.flags = 0x100  # JOB_OBJECT_LIMIT_PROCESS_MEMORY
    params.process_limit = limit
    if (job.value and kernel.SetInformationJobObject(job, 9, ctypes.byref(params), ctypes.sizeof(params))
            and kernel.AssignProcessToJobObject(job, ctypes.c_void_p(-1))):
        return "windows-job"

    # Nested jobs can be forbidden by a host policy. Report this weaker mode.
    def guard():
        while True:
            if memory() > limit:
                os._exit(73)
            time.sleep(.1)
    threading.Thread(target=guard, daemon=True).start()
    return "watchdog"


def main():
    job = json.loads(sys.stdin.buffer.readline(16 * 1024 * 1024))
    mode = job["task"]
    if mode == "install":
        return install(job["target"], job["wheels"])
    ram_mode = budget(job["memoryMiB"])
    for group in job["groups"]:
        folder = Path(group["path"])
        verify_group(folder, group["hash"])
        sys.path.append(str(folder))
    sys.path_hooks.insert(0, machinery.FileFinder.path_hook(
        (machinery.ExtensionFileLoader, machinery.EXTENSION_SUFFIXES),
        (CheckedLoader, machinery.SOURCE_SUFFIXES)))
    # No cwd, user site, project, model directory, PYTHONPATH or .pth startup hooks.
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    if mode == "verify":
        return {"verified": True, "limit": ram_mode}
    if mode in ("disk", "eager"):
        from disk_moe import run
    elif mode in ("reference", "heretic", "inference"):
        from transformers_worker import run
    elif mode == "media":
        from media_worker import run
    else:
        raise ValueError("Неизвестный режим движка")
    start = time.monotonic()
    cpu = time.process_time()
    if mode == "inference" and job.get("resident") is True:
        from transformers_worker import warm_chat
        request = job["input"]
        respond = warm_chat({"model": request["model"]}, event)
        del job
        while True:
            result = respond(request)
            result.update(limit=ram_mode, peakRam=memory(), cpuSeconds=time.process_time() - cpu,
                          wallSeconds=time.monotonic() - start)
            event("done", result=result)
            del request, result
            line = sys.stdin.buffer.readline(16 * 1024 * 1024)
            if not line:
                sys.exit(0)
            start, cpu = time.monotonic(), time.process_time()
            request = json.loads(line)
            del line
    result = run(mode, job["input"], event)
    result.update(limit=ram_mode, peakRam=memory(), cpuSeconds=time.process_time() - cpu,
                  wallSeconds=time.monotonic() - start)
    return result


if __name__ == "__main__":
    try:
        event("done", result=main())
    except MemoryError:
        event("error", message="Исчерпан лимит памяти. Уменьшите кэш или длину контекста.")
        sys.exit(73)
    except Exception as error:
        # Never include prompts, a stack trace or arbitrary environment variables in the UI.
        reason = " ".join(str(error).split())[:480]
        event("error", message=(reason or type(error).__name__))
        sys.exit(1)
