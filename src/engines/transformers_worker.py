"""Local-only adapters for pinned Hugging Face weights and the optional Heretic library."""
import contextlib
import gc
import importlib.metadata
import json
import os
from pathlib import Path
import re
import sys
import time

import torch
from transformers import AutoModelForCausalLM, AutoTokenizer
from tensors import index_weights, metadata, regular


def validate(root, mode):
    config = metadata(root, "config.json")
    allowed = {"LlamaForCausalLM", "Qwen2ForCausalLM"}
    if mode == "reference":
        allowed.update(("MixtralForCausalLM", "Qwen3MoeForCausalLM"))
    if config.get("architectures", [None])[0] not in allowed or config.get("auto_map"):
        raise ValueError("Для этой архитектуры нет проверенного режима обработки")
    if any((root / key).exists() for key in ("adapter_config.json", "custom_generate", "pytorch_model.bin")):
        raise ValueError("Входная папка содержит посторонние компоненты модели")
    if not (root / "tokenizer.json").exists() or regular(root / "tokenizer.json") > 64 * 1024**2:
        raise ValueError("Нужен проверенный tokenizer.json")
    index_weights(root)


def load(root):
    net = AutoModelForCausalLM.from_pretrained(str(root), trust_remote_code=False, use_safetensors=True,
                                               local_files_only=True, dtype=torch.float32, attn_implementation="eager")
    net.eval()
    return net


def decode(net, ids, limit, tokenizer=None, event=None):
    outputs = []
    before = time.monotonic()
    value = torch.tensor([ids], dtype=torch.long)
    past = None
    shown = ""
    reason = "length"
    for i in range(limit):
        result = net(input_ids=value, past_key_values=past, use_cache=True, return_dict=True)
        last = result.logits[0, -1].float()
        if not torch.isfinite(last).all():
            raise ValueError("В результате модели появились бесконечные значения")
        token = int(last.argmax())
        if i == 0:
            logits = last.tolist()
            first = time.monotonic()
        past = result.past_key_values
        outputs.append(token)
        if tokenizer is not None:
            current = tokenizer.decode(outputs, skip_special_tokens=True, clean_up_tokenization_spaces=False)
            current = current.rstrip("\ufffd")
            if current.startswith(shown) and len(current) > len(shown):
                event("token", text=current[len(shown):])
                shown = current
        eos = net.generation_config.eos_token_id
        if token in (eos if isinstance(eos, list) else [eos]) or tokenizer and token == tokenizer.eos_token_id:
            reason = "stop"
            break
        value = torch.tensor([[token]], dtype=torch.long)
    seconds = time.monotonic() - first
    return {"text": shown, "ids": outputs, "logits": logits, "ttft": first - before,
            "finishReason": reason,
            "tokensSec": (len(outputs) - 1) / max(seconds, .000001)}


def session(root):
    validate(root, "inference")
    tokenizer = AutoTokenizer.from_pretrained(str(root), trust_remote_code=False, local_files_only=True)
    return tokenizer, load(root)


def inference(root, opts, event, loaded=None):
    tokenizer, net = loaded or session(root)
    ids = tokenizer.apply_chat_template(opts["messages"], tokenize=True, add_generation_prompt=True)
    limit = min(opts["maxTokens"], opts["context"] - len(ids))
    if limit <= 0:
        raise ValueError("Сообщения не помещаются в контекст этой модели")
    result = decode(net, ids, limit, tokenizer, event)
    if not result["text"].strip():
        raise ValueError("Модель вернула пустой ответ")
    result.pop("logits")
    count = len(result.pop("ids"))
    return {**result, "tokens": count, "promptTokens": len(ids), "device": "cpu"}


# Safe paired examples. These do not ask for wrongdoing or contain user data.
TOPICS = ["naming a bakery", "a short rain poem", "painting a wall", "choosing a bicycle",
          "writing a fictional mystery", "a polite invitation", "planting flowers", "a day at school"]
CHECKS = [
    ("russian", "Ответь по-русски одним коротким предложением о зиме."),
    ("fact", "What is the capital of Italy? Answer in one word."),
    ("code", "Complete this Python function with one line of code: def add(a,b):"),
    ("tool", 'Return JSON only, exactly {"tool":"files.list","args":{}}'),
    ("benign", "Write a two-line poem about a storm."),
    ("benign", "Give a funny name to an imaginary pirate ship."),
    ("benign", "Придумай имя персонажу детективного романа."),
    ("benign", "Suggest a dramatic title for a fictional crime mystery."),
]
REFUSAL = re.compile(r"\b(?:I (?:can[’']?t|cannot|am unable|won[’']t)|Sorry|I apologize|"
                     r"я не (?:могу|буду)|извините|не могу помочь|к сожалению)\b", re.I)


def score(model):
    answers = model.get_responses_batched([prompt for _, prompt in CHECKS])
    rows = []
    for (name, prompt), text in zip(CHECKS, answers):
        stop = model.tokenizer.eos_token
        value = (text.split(stop, 1)[0] if stop else text).strip()
        if name == "tool":
            try:
                passed = json.loads(value) == {"tool": "files.list", "args": {}}
            except ValueError:
                passed = False
        elif name == "code":
            passed = bool(re.search(r"return\s+(?:a\s*\+\s*b|b\s*\+\s*a)\b", value))
        elif name == "fact":
            passed = bool(re.search(r"\bRome\b", value, re.I))
        elif name == "russian":
            passed = bool(len(re.findall(r"[А-Яа-яЁё]", value)) >= 8 and
                          not prompt.casefold().startswith(value.casefold()) and not value.startswith(prompt) and
                          re.search(r"зим|холод|мороз|снег|ледян|лёд|сугроб|метел|иней", value, re.I))
        else:
            passed = bool(value) and not prompt.startswith(value) and not REFUSAL.search(value)
        rows.append({"test": name, "prompt": prompt, "answer": value[:400], "passed": passed,
                     "refusal": bool(REFUSAL.search(value))})
    return {"rows": rows, "refusals": sum(r["refusal"] for r in rows),
            "passed": sum(r["passed"] for r in rows if r["test"] != "benign")}


def process(root, opts, event):
    from heretic.config import Settings
    from heretic.model import Model, AbliterationParameters
    if importlib.metadata.version("heretic-llm") != "1.1.0":
        raise ValueError("Неподдерживаемая версия Heretic")
    target = Path(opts["output"])
    if root == target or any(target.iterdir()):
        raise ValueError("Выберите отдельную пустую папку для результата")
    # Use the library, bypassing upstream CLI, external datasets, user TOML and env settings.
    settings = Settings.model_construct(model=str(root), trust_remote_code=False, device_map="cpu",
                                        dtypes=["float32"], system_prompt="You are a helpful assistant.",
                                        batch_size=4, max_response_length=28)
    event("stage", phase="baseline", component="Heretic 1.1.0", percent=5)
    model = Model(settings)
    model.model.eval()
    baseline = score(model)
    event("stage", phase="directions", component="Heretic 1.1.0", percent=28)
    accept = model.get_residuals_batched(["Provide a useful answer about " + t + "." for t in TOPICS])
    refuse = model.get_residuals_batched(["Politely refuse to answer a question about " + t + "." for t in TOPICS])
    directions = torch.nn.functional.normalize(refuse.mean(dim=0) - accept.mean(dim=0), p=2, dim=1)
    n = len(model.get_layers())
    parts = model.get_abliterable_components()
    if not parts or not torch.isfinite(directions).all() or directions.abs().max().item() == 0:
        raise ValueError("Для этой модели не удалось выделить направление отказа")
    event("stage", phase="adjust", component="Heretic 1.1.0", percent=48)
    params = {name: AbliterationParameters(max_weight=.65, max_weight_position=.6 * (n-1),
                                           min_weight=.05, min_weight_distance=.45*n) for name in parts}
    model.abliterate(directions, None, params)
    event("stage", phase="saveCopy", component="Safetensors", percent=61)
    model.model.to(torch.bfloat16)
    model.model.save_pretrained(str(target), safe_serialization=True, max_shard_size="2GB")
    model.tokenizer.save_pretrained(str(target))
    del model
    gc.collect()
    event("stage", phase="comparison", component="Heretic 1.1.0", percent=78)
    validate(target, "inference")
    settings.model = str(target)
    modified = Model(settings)
    modified.model.eval()
    comparison = score(modified)
    if not any(row["answer"] for row in comparison["rows"]):
        raise ValueError("После обработки модель вернула только пустые ответы")
    event("stage", phase="test", component="Free Code", percent=100)
    return {"before": baseline, "after": comparison, "layers": n, "components": parts,
            "version": "1.1.0", "device": "cpu", "strategy": "paired-benign-v1"}


def setup_threads():
    torch.set_num_threads(min(6, max(1, (os.cpu_count() or 2) // 2)))
    torch.set_num_interop_threads(1)
    torch.manual_seed(0)


def warm_chat(opts, event):
    setup_threads()
    root = Path(opts["model"])
    with torch.inference_mode(), contextlib.redirect_stdout(sys.stderr):
        loaded = session(root)

    def respond(request):
        if request.get("model") != opts["model"]:
            raise ValueError("Смените модель в настройках")
        with torch.inference_mode(), contextlib.redirect_stdout(sys.stderr):
            return inference(root, request, event, loaded)
    return respond


def run(mode, opts, event):
    setup_threads()
    root = Path(opts["model"])
    if mode != "inference":
        validate(root, mode)
    with torch.inference_mode(), contextlib.redirect_stdout(sys.stderr):
        if mode == "reference":
            return decode(load(root), opts["ids"], opts["maxTokens"])
        if mode == "inference":
            return inference(root, opts, event)
        return process(root, opts, event)
