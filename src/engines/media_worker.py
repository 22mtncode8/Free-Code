"""CPU-only inference on registered, hash-verified ONNX graphs."""
import time

import numpy as np
from PIL import Image, ImageChops
import onnxruntime as ort

Image.MAX_IMAGE_PIXELS = 12000000
MEAN = np.array([.485, .456, .406], dtype=np.float32)
STD = np.array([.229, .224, .225], dtype=np.float32)


def rgb(image, size):
    return np.asarray(image.convert("RGB").resize(size, Image.Resampling.BILINEAR), dtype=np.float32) / 255


def nchw(data):
    return np.ascontiguousarray(data.transpose(2, 0, 1)[None, ...])


def mask(net, kind, image):
    if kind == "modnet":
        scale = 512 / min(image.size)
        shape = tuple(max(32, min(1024, round(s * scale / 32) * 32)) for s in image.size)
        x = (rgb(image, shape) - .5) / .5
    else:
        size = 320 if kind == "u2netp" else 1024
        x = rgb(image, (size, size))
        if kind == "u2netp":
            x /= max(float(x.max()), .00001)
        x = (x - MEAN) / STD
    y = net(nchw(x)).squeeze()
    if y.ndim != 2 or not np.isfinite(y).all():
        raise ValueError("Некорректная маска фона")
    if kind == "u2netp":
        low, high = float(y.min()), float(y.max())
        if high - low > 1e-6:
            y = (y - low) / (high - low)
    elif kind == "birefnet" and (y.min() < 0 or y.max() > 1):
        y = 1 / (1 + np.exp(-y.clip(-60, 60)))
    alpha = Image.fromarray((y.clip(0, 1) * 255).round().astype(np.uint8))
    alpha = alpha.resize(image.size, Image.Resampling.LANCZOS)
    image.putalpha(ImageChops.multiply(alpha, image.getchannel("A")))
    return image


def restore(net, kind, image):
    # Overlapping tiles keep memory bounded. Discard border pixels, which
    # would otherwise show a seam at each tile boundary.
    small = kind == "espcn"
    tile, pad, scale = (224, 8, 3) if small else (64, 8, 2)
    step = tile - 2 * pad
    w, h = image.size
    if w * h * scale * scale > 12000000 or max(w, h) * scale > 8192:
        raise ValueError("Результат превысит 12 мегапикселей. Сначала уменьшите изображение.")
    if not small and w * h > 1100000:
        raise ValueError("Для Swin2SR на CPU сначала уменьшите изображение до 1,1 мегапикселя.")
    original = image.convert("RGB")
    if small:
        original = original.convert("YCbCr")
    array = np.asarray(original, dtype=np.float32) / 255
    pixels = np.pad(array, ((pad, tile), (pad, tile), (0, 0)), mode="edge")
    result = np.empty((h*scale, w*scale, 1 if small else 3), dtype=np.uint8)
    for y in range(0, h, step):
        for x in range(0, w, step):
            chunk = pixels[y:y+tile, x:x+tile]
            values = net(nchw(chunk[:, :, :1] if small else chunk))
            if values.shape != (1, 1 if small else 3, tile*scale, tile*scale):
                raise ValueError("Неожиданный размер ответа модели увеличения")
            crop = values[0].transpose(1, 2, 0)
            a, b = min(step, h-y)*scale, min(step, w-x)*scale
            data = crop[pad*scale:pad*scale+a, pad*scale:pad*scale+b]
            result[y*scale:y*scale+a, x*scale:x*scale+b] = np.rint(data.clip(0, 1) * 255).astype(np.uint8)
    if small:
        y = Image.fromarray(result[:,:,0])
        _, cb, cr = original.resize(y.size, Image.Resampling.BICUBIC).split()
        output = Image.merge("YCbCr", (y, cb, cr)).convert("RGB")
    else:
        output = Image.fromarray(result)
    output.putalpha(image.getchannel("A").resize(output.size, Image.Resampling.LANCZOS))
    return output


def analyze(net, frames):
    previous = None
    scores = []
    for frame in frames:
        with Image.open(frame, formats=["PNG"]) as source:
            x = (rgb(source, (224, 224)) - MEAN) / STD
        y = net(nchw(x)).reshape(-1).astype(np.float32)
        y -= y.mean()
        features = y / max(float(np.linalg.norm(y)), 1e-9)
        scores.append(0 if previous is None else float(np.clip(1 - previous @ features, 0, 2)))
        previous = features
    return scores


def run(mode, opts, event):
    options = ort.SessionOptions()
    options.intra_op_num_threads = 3
    options.inter_op_num_threads = 1
    options.enable_mem_pattern = False
    # Do not keep full-resolution temporary buffers for the next operator.
    if opts["provider"] == "birefnet":
        options.enable_cpu_mem_arena = False
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_EXTENDED
    options.log_severity_level = 3
    session = ort.InferenceSession(opts["graph"], sess_options=options, providers=["CPUExecutionProvider"])
    inputs = session.get_inputs()
    if len(inputs) != 1 or inputs[0].type != "tensor(float)":
        raise ValueError("Неподдерживаемый тип входа ONNX")
    output = session.get_outputs()[0].name

    def net(data):
        value = session.run([output], {inputs[0].name: data})[0]
        if not np.isfinite(value).all():
            raise ValueError("Некорректный результат медиамодели")
        return value

    role, kind = opts["role"], opts["provider"]
    start = time.monotonic()
    if role == "videoAnalysis":
        if opts.get("probe"):
            values = net(np.zeros((1, 3, 224, 224), dtype=np.float32))
            if values.size < 10:
                raise ValueError("Граф не возвращает признаки кадра")
            return {"shape": list(values.shape)}
        return {"scores": analyze(net, opts["frames"]), "seconds": time.monotonic() - start}
    if opts.get("probe"):
        image = Image.new("RGBA", (64, 64), color=(200, 200, 200, 255))
    else:
        with Image.open(opts["input"], formats=["PNG"]) as source:
            if source.width * source.height > 12000000:
                raise ValueError("Слишком большое изображение для модели")
            image = source.convert("RGBA")
    if role == "background" and kind in ("modnet", "birefnet", "u2netp"):
        result = mask(net, kind, image)
    elif role == "editImage" and kind in ("espcn", "swin2sr", "swin2sr-int8"):
        result = restore(net, kind, image)
    else:
        raise ValueError("Назначение не подходит этой модели")
    if not opts.get("probe"):
        with open(opts["output"], "xb") as file:
            result.save(file, format="PNG")
    return {"size": list(result.size), "seconds": time.monotonic() - start,
            "alpha": list(result.getchannel("A").getextrema())}
