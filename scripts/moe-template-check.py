"""Offline test with the two verified control folders. No model weights are loaded."""
import json
import os
from pathlib import Path
import sys

project = Path(__file__).resolve().parents[1]
base = project / ".local"
control = base / "fc08-meta/qwen3-30-control"
tiny = base / "fc08-experiments/TinyMoE-100m-2x8-chat-stage1"
libs = base / "fc08-experiments/lab/runtime/libraries"
for kind in ("core", "heretic"):
    [folder] = libs.glob(kind + "-*")
    sys.path.append(str(folder))
sys.path.insert(0, str(project / "src/engines"))
os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1",
                  HF_HOME=str(base / "fc08-meta/hf-test"), TOKENIZERS_PARALLELISM="false")
from disk_moe import Network, encode
from tokenizers import Tokenizer
from transformers import AutoTokenizer

prompts = [
    [{"role": "user", "content": "Привет! Какая столица Италии?"}],
    [{"role": "system", "content": "Answer in Russian."}, {"role": "user", "content": "Напиши код 2 + 2."}],
    [{"role": "user", "content": "Test 🪐"}, {"role": "assistant", "content": "OK."},
     {"role": "user", "content": "Ещё раз.\nПожалуйста."}]
]
out = {}
for root, template in [(control, "qwen3-instruct"), (tiny, "tiny-chat")]:
    original = AutoTokenizer.from_pretrained(str(root), trust_remote_code=False, local_files_only=True)
    raw = Tokenizer.from_file(str(root / "tokenizer.json"))
    counts = []
    for conversation in prompts:
        ids = original.apply_chat_template(conversation, add_generation_prompt=True, tokenize=True)
        actual = encode(raw, {"messages": conversation, "template": template})
        assert ids == actual, (template, ids, actual)
        counts.append(len(ids))
    out[template] = counts

class HeaderCheck:
    def __init__(self):
        self.items = {}
        for file in control.glob("*.safetensors.header"):
            entries = json.loads(file.read_bytes())
            entries.pop("__metadata__", None)
            self.items.update(entries)
        self.count = len(self.items)

    def require(self, name, shape):
        entry = self.items.pop(name)
        assert tuple(entry["shape"]) == shape and entry["dtype"] == "BF16", name

headers = HeaderCheck()
cfg = json.loads((control / "config.json").read_bytes())
net = Network(cfg, headers, 128, 24)
assert not headers.items
assert net.kv_size * 32 == 768 * 1024 ** 2
out.update(checkedTensors=headers.count, kvMiB4096=768, inference=False)
print(json.dumps(out))
(control / "templates.json").write_text(json.dumps(out, indent=2), encoding="utf-8")
