"""Bounded, explicit reads from safetensors. No pickle, mmap or repository code."""
import json
import math
import os
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import re
import stat
import struct
import threading
import numpy as np


MIB = 1024 * 1024
ROW_BLOCK = 2 * MIB
DTYPES = {"BF16": ("<u2", 2), "F16": ("<f2", 2), "F32": ("<f4", 4)}


def regular(file):
    attr = file.lstat()
    if (getattr(attr, "st_file_attributes", 0) & 1024 or not stat.S_ISREG(attr.st_mode)
            or file.is_symlink() or file.resolve() != file):
        raise ValueError("Недопустимый путь к весам")
    return attr.st_size


def unique(items):
    result = {}
    for key, value in items:
        if key in result:
            raise ValueError("Повтор записи в заголовке модели")
        result[key] = value
    return result


def metadata(root, file, maximum=8 * MIB):
    target = root / file
    if not 0 < regular(target) <= maximum:
        raise ValueError("Неверный размер конфигурации модели")
    return json.loads(target.read_bytes(), object_pairs_hook=unique)


def read_exact(file, length):
    data = file.read(length)
    if len(data) != length:
        raise ValueError("Неполные веса модели. Проверьте скачанные части.")
    return data


def scan(target):
    total = regular(target)
    with open(target, "rb", buffering=0) as f:
        n = struct.unpack("<Q", read_exact(f, 8))[0]
        if n < 2 or n > min(total - 8, 64 * MIB):
            raise ValueError("Неверный заголовок safetensors")
        header = json.loads(read_exact(f, n), object_pairs_hook=unique)
    header.pop("__metadata__", None)
    if not header or len(header) > 250000:
        raise ValueError("Пустой или слишком большой список весов")
    intervals = []
    result = {}
    for name, spec in header.items():
        dtype, shape = spec["dtype"], tuple(spec["shape"])
        if dtype not in DTYPES:
            raise ValueError("Этот вариант квантования не поддерживается · " + dtype)
        if not (1 <= len(shape) <= 3 and all(type(d) is int and 1 <= d <= 2000000 for d in shape)):
            raise ValueError("Неверная размерность матрицы")
        a, b = spec["data_offsets"]
        if (type(a) is not int or type(b) is not int or a < 0 or b > total - n - 8
                or b - a != math.prod(shape) * DTYPES[dtype][1]):
            raise ValueError("Некорректный диапазон весов")
        result[name] = (target, n + 8 + a, shape, dtype)
        intervals.append((a, b))
    cursor = 0
    for a, b in sorted(intervals):
        if a != cursor:
            raise ValueError("Пересечение или пропуск в таблице тензоров")
        cursor = b
    if n + 8 + cursor != total:
        raise ValueError("Неверный размер части safetensors")
    return result


def index_weights(root):
    index = "model.safetensors.index.json"
    if not (root / index).exists():
        return scan(root / "model.safetensors")
    mapping = metadata(root, index, 64 * MIB)["weight_map"]
    files = set(mapping.values())
    if not 1 <= len(files) <= 4096:
        raise ValueError("Неверное количество частей")
    result = {}
    for name in sorted(files):
        if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*\.safetensors", name):
            raise ValueError("Недопустимое имя файла в индексе")
        tensors = scan(root / name)
        if any(mapping.get(key) != name or key in result for key in tensors):
            raise ValueError("Части не соответствуют индексу")
        result.update(tensors)
    if set(result) != set(mapping):
        raise ValueError("В индексе отсутствует часть весов")
    return result


class Weights:
    def __init__(self, root, cache_mib, prefetch, eager, quantized):
        self.specs = index_weights(root)
        self.limit = cache_mib * MIB
        self.eager = eager
        self.quantized = quantized
        self.pool = ThreadPoolExecutor(1) if prefetch and not eager else None
        self.future = None
        self.cache = OrderedDict()
        self.lock = threading.Lock()
        self.cached = self.peak = self.hits = self.read = self.expert_read = self.prefetched = 0
        self.loaded = set()
        self.handles = OrderedDict()
        self.max_block = 0

    def close(self):
        if self.pool:
            self.pool.shutdown(wait=True, cancel_futures=True)
        for f in self.handles.values():
            f.close()

    def require(self, name, shape):
        if name not in self.specs:
            raise ValueError("В модели нет обязательной матрицы · " + name)
        if self.specs[name][2] != shape:
            raise ValueError("Форма матрицы не соответствует конфигурации · " + name)

    def decode(self, data, dtype, columns):
        arr = np.frombuffer(data, dtype=DTYPES[dtype][0])
        if dtype == "BF16":
            arr = (arr.astype(np.uint32) << 16).view(np.float32)
        else:
            arr = arr.astype(np.float32, copy=False)
        return arr.reshape(-1, columns)

    def fetch(self, name, start, rows, columns, background=False):
        target, offset, shape, dtype = self.specs[name]
        key = (name, start, rows, columns)
        size = DTYPES[dtype][1] * columns
        n = size * rows
        if start < 0 or rows < 1 or (start + rows) * columns > math.prod(shape) or n > ROW_BLOCK:
            raise ValueError("Запрошен слишком большой блок данных")
        with self.lock:
            if key in self.cache:
                self.cache.move_to_end(key)
                self.hits += 1
                return self.cache[key]
            if target not in self.handles:
                if len(self.handles) >= 16:
                    self.handles.popitem(last=False)[1].close()
                self.handles[target] = open(target, "rb", buffering=0)
            self.handles.move_to_end(target)
            f = self.handles[target]
            f.seek(offset + start * size)
            data = read_exact(f, n)
            self.max_block = max(self.max_block, n)
            self.read += n
            if background:
                self.prefetched += n
            if ".experts." in name:
                self.expert_read += n
                self.loaded.add(name)
            if self.eager or n <= self.limit:
                while not self.eager and self.cache and self.cached + n > self.limit:
                    self.cached -= len(self.cache.popitem(last=False)[1])
                self.cache[key] = data
                self.cached += n
                self.peak = max(self.peak, self.cached)
            return data

    def blocks(self, name, start=0, rows=None):
        _, _, shape, dtype = self.specs[name]
        columns = shape[-1]
        rows = rows if rows is not None else math.prod(shape[:-1])
        block = max(1, ROW_BLOCK // (DTYPES[dtype][1] * columns))
        for first in range(start, start + rows, block):
            yield name, first, min(block, start + rows - first), columns

    def preload(self):
        for name in self.specs:
            for args in self.blocks(name):
                self.fetch(*args)

    def ahead(self, name):
        if self.pool and self.limit >= ROW_BLOCK:
            if self.future:
                self.future.result()
            self.future = self.pool.submit(self.fetch, *next(self.blocks(name)), True)

    def vector(self, name, row=0):
        _, _, shape, dtype = self.specs[name]
        if self.eager and len(shape) == 2:
            block = max(1, ROW_BLOCK // (DTYPES[dtype][1] * shape[-1]))
            start = row // block * block
            data = self.fetch(name, start, min(block, shape[0] - start), shape[-1])
            width = shape[-1] * DTYPES[dtype][1]
            data = data[(row - start) * width:(row - start + 1) * width]
        else:
            data = self.fetch(name, row, 1, shape[-1])
        return self.decode(data, dtype, shape[-1])[0]

    def linear(self, name, x, start=0, rows=None):
        _, _, shape, dtype = self.specs[name]
        out = np.empty((*x.shape[:-1], rows or shape[0]), dtype=np.float32)
        for args in self.blocks(name, start, rows):
            _, first, count, columns = args
            mat = self.decode(self.fetch(*args), dtype, columns)
            if self.quantized and ".gate.weight" not in name:
                # A numerical Q8 experiment. No change to files or I/O on disk.
                scale = np.maximum(np.max(np.abs(mat), axis=1, keepdims=True), 1e-9) / 127
                mat = np.rint(mat / scale).clip(-127, 127).astype(np.int8).astype(np.float32) * scale
            # Broadcast one decoded block across the batch. Each product is
            # still a matrix times one column, as in single-token decoding.
            out[..., first - start:first - start + count] = (mat @ x[..., None])[..., 0]
        return out
