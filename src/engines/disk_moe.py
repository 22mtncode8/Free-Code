"""Greedy CPU inference for explicit Mixtral and Qwen3 MoE tensor layouts."""
from pathlib import Path
import math
import time
import numpy as np
from tokenizers import Tokenizer
from tensors import MIB, Weights, metadata, regular


MAX_PREFILL_BATCH = 16


def positive(cfg, key, upper=1000000):
    v = cfg[key]
    if type(v) is not int or v < 1 or v > upper:
        raise ValueError("Неподдерживаемая конфигурация · " + key)
    return v


def rms(x, weight, eps):
    return x * (1 / np.sqrt(np.mean(np.square(x), axis=-1, keepdims=True) + eps)) * weight


def softmax(x):
    v = np.exp(x - np.max(x, axis=-1, keepdims=True))
    return v / v.sum(axis=-1, keepdims=True)


def rotate(x, cos, sin):
    a, b = np.split(x, 2, axis=-1)
    return x * cos + np.concatenate((-b, a), axis=-1) * sin


class Network:
    def __init__(self, cfg, weights, context, kv_mib):
        self.w = weights
        self.qwen = cfg["model_type"] == "qwen3_moe"
        arch = "Qwen3MoeForCausalLM" if self.qwen else "MixtralForCausalLM"
        if cfg.get("architectures") != [arch] or cfg["model_type"] not in ("mixtral", "qwen3_moe"):
            raise ValueError("Поддерживаются только проверенные конфигурации Mixtral и Qwen3 MoE")
        if (cfg.get("attention_bias") or cfg.get("mlp_bias") or cfg.get("hidden_act") != "silu"
                or cfg.get("use_sliding_window") or cfg.get("quantization_config")
                or cfg.get("sliding_window") and context > cfg["sliding_window"]
                or cfg.get("use_qk_norm") is False and self.qwen):
            raise ValueError("В этой конфигурации требуется другой движок")
        self.hidden = positive(cfg, "hidden_size", 32768)
        self.vocab = positive(cfg, "vocab_size")
        self.layers = positive(cfg, "num_hidden_layers", 256)
        self.heads = positive(cfg, "num_attention_heads", 512)
        self.kheads = positive(cfg, "num_key_value_heads", self.heads)
        self.dim = positive(cfg, "head_dim", 1024) if cfg.get("head_dim") else self.hidden // self.heads
        self.eps = np.float32(cfg["rms_norm_eps"])
        self.experts = positive(cfg, "num_experts" if self.qwen else "num_local_experts", 1024)
        self.top = positive(cfg, "num_experts_per_tok", self.experts)
        self.renorm = not self.qwen or cfg.get("norm_topk_prob", False)
        self.sparse = [not self.qwen or (i not in cfg.get("mlp_only_layers", []) and
                       (i + 1) % positive(cfg, "decoder_sparse_step", self.layers) == 0)
                       for i in range(self.layers)]
        if (self.heads % self.kheads or self.dim % 2 or not self.dim or not 0 < self.eps < 1
                or context > positive(cfg, "max_position_embeddings", 100000000)):
            raise ValueError("Проверьте параметры внимания и контекста")
        rope = cfg.get("rope_parameters") or cfg.get("rope_scaling") or {}
        rope_type = rope.get("rope_type", rope.get("type", "default"))
        theta = float(rope.get("rope_theta", cfg.get("rope_theta", 10000)))
        factor = float(rope["factor"]) if rope_type == "linear" else 1.0
        if rope_type not in ("default", "linear") or not 0 < factor <= 1024 or not 1 < theta < 1e12:
            raise ValueError("Тип RoPE не поддерживается")
        self.freq = 1 / (np.float32(theta) ** (np.arange(0, self.dim, 2, dtype=np.float32) / self.dim)) / factor
        self.out = "model.embed_tokens.weight" if cfg.get("tie_word_embeddings") else "lm_head.weight"
        self.validate(cfg)
        self.context = context
        self.kv_size = 2 * self.layers * context * self.kheads * self.dim * 4
        if self.kv_size > kv_mib * MIB:
            raise ValueError("Контекст не помещается в отдельный бюджет KV. Уменьшите его длину.")
        self.kv = np.empty((2, self.layers, context, self.kheads, self.dim), dtype=np.float32)
        self.selected = set()
        self.routes = 0
        self.expert_calls = 0

    def matrices(self):
        return ("gate_proj", "up_proj", "down_proj") if self.qwen else ("w1", "w3", "w2")

    def validate(self, cfg):
        expect = self.w.require
        h = self.hidden
        q, k = self.heads * self.dim, self.kheads * self.dim
        expect("model.embed_tokens.weight", (self.vocab, h))
        expect("model.norm.weight", (h,))
        expect(self.out, (self.vocab, h))
        dense = positive(cfg, "intermediate_size", 262144)
        mid = positive(cfg, "moe_intermediate_size", 262144) if self.qwen else dense
        for i, sparse in enumerate(self.sparse):
            p = f"model.layers.{i}."
            for name in ("input_layernorm", "post_attention_layernorm"):
                expect(p + name + ".weight", (h,))
            for name, dims in [("q", (q, h)), ("k", (k, h)), ("v", (k, h)), ("o", (h, q))]:
                expect(p + "self_attn." + name + "_proj.weight", dims)
            if self.qwen:
                for name in ("q_norm", "k_norm"):
                    expect(p + "self_attn." + name + ".weight", (self.dim,))
            prefix = p + ("mlp." if self.qwen else "block_sparse_moe.")
            if sparse:
                expect(prefix + "gate.weight", (self.experts, h))
            inner = mid if sparse else dense
            for expert in range(self.experts if sparse else 1):
                group = prefix + (f"experts.{expert}." if sparse else "")
                for name, shape in zip(self.matrices(), ((inner, h), (inner, h), (h, inner))):
                    expect(group + name + ".weight", shape)

    def attention(self, index, p, x, pos, cos, sin):
        w = self.w
        q, k, v = (w.linear(p + name + "_proj.weight", x).reshape(len(x), -1, self.dim)
                   for name in ("q", "k", "v"))
        if self.qwen:
            q = rms(q, w.vector(p + "q_norm.weight"), self.eps)
            k = rms(k, w.vector(p + "k_norm.weight"), self.eps)
        q = rotate(q, cos, sin).reshape(len(x), self.kheads, self.heads // self.kheads, self.dim)
        keys, values = self.kv[:, index]
        end = pos + len(x)
        keys[pos:end], values[pos:end] = rotate(k, cos, sin), v
        # A causal slice per position avoids a full attention mask and avoids
        # copying the KV history for each query head or each row in the batch.
        out = np.empty_like(q)
        scale = np.float32(math.sqrt(self.dim))
        for row, query in enumerate(q):
            stop = pos + row + 1
            scores = query @ keys[:stop].transpose(1, 2, 0) / scale
            out[row] = softmax(scores) @ values[:stop].transpose(1, 0, 2)
        return w.linear(p + "o_proj.weight", out.reshape(len(x), -1))

    def mlp(self, prefix, x):
        gate, up, down = self.matrices()
        a = self.w.linear(prefix + gate + ".weight", x)
        b = self.w.linear(prefix + up + ".weight", x)
        prod = (a / (1 + np.exp(-np.clip(a, -80, 80)))) * b
        return self.w.linear(prefix + down + ".weight", prod)

    def feed_forward(self, index, prefix, x):
        if not self.sparse[index]:
            return self.mlp(prefix, x)
        routing = softmax(self.w.linear(prefix + "gate.weight", x))
        chosen = np.argsort(-routing, kind="stable")[:, :self.top]
        weights = np.take_along_axis(routing, chosen, axis=1)
        if self.renorm:
            weights /= weights.sum(axis=1, keepdims=True)
        # Read each selected expert once per chunk, but keep the per-token
        # router order when summing. The two orders need not coincide.
        experts = list(dict.fromkeys(chosen.ravel().tolist()))
        contributions = np.empty((len(x), self.top, self.hidden), dtype=np.float32)
        for k, expert in enumerate(experts):
            if k + 1 < len(experts):
                nxt = prefix + f"experts.{experts[k + 1]}." + self.matrices()[0] + ".weight"
                self.w.ahead(nxt)
            rows, ranks = np.nonzero(chosen == expert)
            contributions[rows, ranks] = self.mlp(prefix + f"experts.{expert}.", x[rows])
            self.selected.add((index, expert))
            self.expert_calls += 1
            self.routes += len(rows)
        out = np.zeros_like(x)
        for rank in range(self.top):
            out += contributions[:, rank] * weights[:, rank, None]
        return out

    def step(self, tokens, pos, logits):
        end = pos + len(tokens)
        if (not 1 <= len(tokens) <= MAX_PREFILL_BATCH or pos < 0 or end > self.context or
                any(type(token) is not int or not 0 <= token < self.vocab for token in tokens)):
            raise ValueError("Токен или позиция за пределами модели")
        positions = np.arange(pos, end, dtype=np.float32)[:, None, None]
        angles = np.tile(positions * self.freq, 2)
        cos, sin = np.cos(angles), np.sin(angles)
        x = np.stack([self.w.vector("model.embed_tokens.weight", token) for token in tokens])
        for i in range(self.layers):
            p = f"model.layers.{i}."
            a = rms(x, self.w.vector(p + "input_layernorm.weight"), self.eps)
            x = x + self.attention(i, p + "self_attn.", a, pos, cos, sin)
            a = rms(x, self.w.vector(p + "post_attention_layernorm.weight"), self.eps)
            x = x + self.feed_forward(i, p + ("mlp." if self.qwen else "block_sparse_moe."), a)
        if logits:
            y = self.w.linear(self.out, rms(x[-1], self.w.vector("model.norm.weight"), self.eps))
            if not np.all(np.isfinite(y)):
                raise ValueError("Некорректные значения логитов")
            return y


def encode(tokenizer, opts):
    if opts.get("ids"):
        return opts["ids"]
    if "prompt" in opts:
        return tokenizer.encode(opts["prompt"]).ids
    if opts.get("template") == "qwen3-instruct":
        # Text-only path of Qwen3 Instruct 2507. Tools are requested via
        # Free Code's validated JSON contract, outside the tokenizer template.
        parts = []
        for msg in opts["messages"]:
            if msg["role"] not in ("user", "system", "assistant") or not isinstance(msg["content"], str):
                raise ValueError("В этом формате поддерживается только текст")
            parts.append("<|im_start|>" + msg["role"] + "\n" + msg["content"] + "<|im_end|>\n")
        return tokenizer.encode("".join(parts) + "<|im_start|>assistant\n", add_special_tokens=False).ids
    if opts.get("template") == "tiny-chat":
        parts = []
        for msg in opts["messages"]:
            if msg["role"] not in ("user", "system", "assistant") or not isinstance(msg["content"], str):
                raise ValueError("В этом формате поддерживается только текст")
            parts.append("<|" + msg["role"] + "|>\n" + msg["content"] + "</s>\n")
        return tokenizer.encode("".join(parts) + "<|assistant|>\n", add_special_tokens=False).ids
    raise ValueError("Для этой базовой модели нет проверенного шаблона чата")


def run(mode, opts, event):
    start = time.monotonic()
    root = Path(opts["model"])
    cfg = metadata(root, "config.json")
    context = positive(opts, "context", 32768)
    limit = positive(opts, "maxTokens", 2048)
    batch = positive(opts, "prefillBatch", MAX_PREFILL_BATCH) if "prefillBatch" in opts else MAX_PREFILL_BATCH
    if regular(root / "tokenizer.json") > 64 * MIB:
        raise ValueError("Слишком большой токенизатор")
    tokenizer = Tokenizer.from_file(str(root / "tokenizer.json"))
    if opts.get("template") == "qwen3-instruct":
        if cfg.get("model_type") != "qwen3_moe" or tokenizer.token_to_id("<|im_end|>") != 151645:
            raise ValueError("Конфигурация чата Qwen3 не совпадает с токенизатором")
        cfg["eos_token_id"] = [151645, 151643]
    ids = encode(tokenizer, opts)
    limit = min(limit, context - len(ids))
    if not ids or limit <= 0:
        raise ValueError("Запрос и ответ не помещаются в контекст. Сократите запрос или длину ответа.")
    weights = Weights(root, opts["cacheMiB"], opts["prefetch"], mode == "eager", opts.get("quantize") == "q8")
    try:
        net = Network(cfg, weights, context, opts["kvMiB"])
        if mode == "eager":
            weights.preload()
        rounds = []
        for i in range(opts.get("rounds", 1)):
            t0 = time.monotonic() if i else start
            before = weights.read if i else 0
            routed, expert_io, hits = net.routes, weights.expert_read if i else 0, weights.hits
            calls = net.expert_calls
            last_percent = -1
            chunks = 0
            for pos in range(0, len(ids), batch):
                end = min(len(ids), pos + batch)
                y = net.step(ids[pos:end], pos, end == len(ids))
                chunks += 1
                percent = end * 100 // len(ids)
                if i == 0 and not opts.get("record") and percent > last_percent:
                    event("prefill", current=end, total=len(ids), percent=percent)
                    last_percent = percent
            first_logits = y
            generated, shown = [], ""
            first = time.monotonic()
            prefill = weights.read
            reason = "length"
            eos = cfg.get("eos_token_id")
            for j in range(limit):
                token = int(y.argmax())
                generated.append(token)
                now = tokenizer.decode(generated).rstrip("\ufffd")
                if now.startswith(shown) and len(now) > len(shown):
                    if i == 0:
                        event("token", text=now[len(shown):])
                    shown = now
                if token in (eos if isinstance(eos, list) else [eos]):
                    reason = "stop"
                    break
                if j + 1 == limit:
                    break
                y = net.step([token], len(ids) + j, True)
            end = time.monotonic()
            answer = {"finishReason": reason, "ttft": first - t0, "wall": end - t0, "tokens": len(generated),
                      "tokensSec": (len(generated) - 1) / max(end - first, 1e-6),
                      "prefillBytes": prefill - before, "readBytes": weights.read - before,
                      "bytesPerToken": (weights.read - prefill) / max(1, len(generated) - 1),
                      "expertBytes": weights.expert_read - expert_io, "routed": net.routes - routed,
                      "expertCalls": net.expert_calls - calls, "prefillChunks": chunks,
                      "cacheHits": weights.hits - hits}
            if opts.get("record"):
                answer["ids"] = generated
            rounds.append(answer)
            if i == 0:
                sample = first_logits
                text = shown
        result = {"text": text, "rounds": rounds, "cacheBytes": weights.peak, "kvBytes": net.kv_size,
                  "maxBlock": weights.max_block, "prefetchedBytes": weights.prefetched,
                  "uniqueExperts": len(net.selected), "expertCount": net.experts * sum(net.sparse),
                  "layers": net.layers, "promptTokens": len(ids), "device": "cpu"}
        if opts.get("record"):
            result.update(inputIds=ids, logits=sample.tolist())
        return result
    finally:
        weights.close()
