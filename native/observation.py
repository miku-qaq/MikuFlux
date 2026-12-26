"""Bounded parsers for training observations. No I/O or state between samples."""
import math as _obs_math
import re as _obs_re


# Aliases only for the same reported quantity. Never infer topology from the
# launcher process count, or a global batch from microbatch and world size.
_OBS_OPTIONS = {
    name: field for field, names in {
        "layers": "num-layers num-hidden-layers n-layer n-layers",
        "hidden": "hidden-size d-model n-embd model-dim",
        "heads": "num-attention-heads num-heads n-head n-heads attention-heads",
        "experts": "num-experts num-local-experts n-routed-experts moe-num-experts num-moe-experts",
        "seq": "seq-length sequence-length seq-len seqlen max-seq-length max-seq-len max-seqlen "
               "max-sequence-length model-max-length block-size cutoff-len training.seq-len",
        "tp": "tensor-model-parallel-size tensor-parallel-size tp-size tp tensor-parallel-degree "
              "parallelism.tensor-parallel-degree",
        "pp": "pipeline-model-parallel-size pipeline-parallel-size pp-size pp pipeline-parallel-degree "
              "parallelism.pipeline-parallel-degree",
        "dp": "data-parallel-size data-parallel-world-size dp-size dp data-parallel-degree",
        "ep": "expert-model-parallel-size expert-parallel-size ep-size ep expert-parallel-degree "
              "parallelism.expert-parallel-degree",
        "cp": "context-parallel-size cp-size cp context-parallel-degree parallelism.context-parallel-degree",
        "batch": "global-batch-size train-batch-size batch-size training.global-batch-size",
        "family": "model model-name model-type model-id model-path model-family model-name-or-path "
                  "pretrained-model-name-or-path hf-model-name-or-path hf-model-id base-model arch architecture "
                  "base-model-name-or-path hf-model-name hf-model model.name",
    }.items() for name in names.split()
}
_OBS_FAMILIES = (
    ("Llama", r"(?:meta[-_]?)?llama"), ("Qwen", r"qwen"), ("Mixtral", r"mixtral"),
    ("Mistral", r"mistral"), ("GPT", r"gpt"), ("BERT", r"bert"), ("DeepSeek", r"deepseek"),
    ("T5", r"(?:flan[-_])?t5"), ("Gemma", r"gemma"), ("Falcon", r"falcon"),
    ("Baichuan", r"baichuan"), ("Bloom", r"bloomz?"), ("GLM", r"(?:chat)?glm"),
    ("OPT", r"opt"), ("ViT", r"vit"), ("ResNet", r"resnet"),
    ("Stable Diffusion", r"stable[-_ ]diffusion"),
)
_OBS_LAUNCH = {
    "torchrun": "torchrun", "torch.distributed.run": "torchrun",
    "torch.distributed.launch": "torchrun", "deepspeed": "DeepSpeed",
    "accelerate": "Accelerate", "pytorch": "PyTorch", "torch": "PyTorch",
    "megatron": "Megatron", "transformers": "Transformers",
    "run_clm": "Transformers", "run_mlm": "Transformers", "run_glue": "Transformers",
    "run_summarization": "Transformers", "run_translation": "Transformers",
    "run_clm_no_trainer": "Transformers", "run_mlm_no_trainer": "Transformers",
    "run_glue_no_trainer": "Transformers", "run_qa": "Transformers", "run_ner": "Transformers",
}
_OBS_PRETRAIN = {"pretrain_gpt": "GPT", "pretrain_bert": "BERT", "pretrain_t5": "T5"}


def _obs_family(value):
    # Never search the user's directories, output names or arbitrary substrings.
    leaf = value.rstrip("/").rsplit("/", 1)[-1].lower()
    if not _obs_re.fullmatch(r"[a-z0-9._-]{1,192}|stable diffusion", leaf):
        return None
    for name, stem in _OBS_FAMILIES:
        if _obs_re.match(stem + r"(?=$|[0-9._-]|(?:forcausallm|formaskedlm|model)$)", leaf):
            return name


def _obs_entry(args):
    entry = args[0].rsplit("/", 1)[-1]
    index = 1
    if _obs_re.fullmatch(r"python(?:[23](?:\.[0-9]{1,2})?)?", entry):
        while index < len(args):
            item = args[index]
            index += 1
            if item in ("-m", "--") and index < len(args):
                entry = args[index].rsplit("/", 1)[-1]
                index += 1
                break
            if item in ("-W", "-X"):
                index += 1
            elif _obs_re.fullmatch(r"-[uBOIsSEqv]+", item):
                continue
            elif item and not item.startswith("-"):
                entry = item.rsplit("/", 1)[-1]
                break
            else:
                return None, None
        else:
            return None, None
    elif not entry.endswith(".py") and entry not in _OBS_LAUNCH:
        return None, None
    entry = entry.lower()
    return (entry[:-3] if entry.endswith(".py") else entry), index


def observation_args(data):
    """Parse a complete /proc/PID/cmdline, with the last NUL delimiter intact."""
    if not isinstance(data, bytes) or len(data) > 16384 or not data.endswith(b"\0"):
        return {}
    try:
        args = data[:-1].decode("utf-8").split("\0")
    except UnicodeDecodeError:
        return {}
    entry, start = _obs_entry(args)
    if not entry:
        return {}
    result = {}
    blocked = set()
    launcher = _OBS_LAUNCH.get(entry) or _OBS_LAUNCH.get(entry.split(".")[0])
    if entry in _OBS_PRETRAIN:
        launcher = "Megatron"
    if launcher:
        result["launcher"] = launcher
    for i in range(start, len(args)):
        arg = args[i]
        if arg == "--":
            break
        if not arg.startswith("--"):
            continue
        key, sep, val = arg[2:].partition("=")
        key = key.replace("_", "-")
        if not sep:
            val = args[i + 1] if i + 1 < len(args) and not args[i + 1].startswith("-") else ""
        if key == "deepspeed" and (val or not sep) and val.lower() not in ("false", "0", "none"):
            result.setdefault("launcher", "DeepSpeed")
        field = _OBS_OPTIONS.get(key)
        if not field or field in blocked:
            continue
        if field == "family":
            value = _obs_family(val)
        else:
            limit = 2 ** 30 if field in ("hidden", "seq", "batch") else 65536
            value = int(val) if _obs_re.fullmatch(r"[0-9]{1,10}", val) else None
            # Some trainers accept a list of expert counts for different layers.
            if (field == "experts" and not sep and i + 2 < len(args)
                    and _obs_re.fullmatch(r"[0-9]+", args[i + 2])):
                value = None
            if value is None or not 1 <= value <= limit:
                value = None
        if value is None or (field in result and result[field] != value):
            blocked.add(field)
            result.pop(field, None)
        else:
            result[field] = value
    if entry in _OBS_PRETRAIN and "family" not in blocked:
        result.setdefault("family", _OBS_PRETRAIN[entry])
    return result


_OBS_STEP = 2 ** 53 - 1
_OBS_FIELDS = {
    key: field for field, keys in {
        "step": ("step", "global_step", "train_step", "current_step", "current_steps", "iteration", "iter",
                 "train/global_step", "train/step"),
        "total": ("total", "total_steps", "max_steps", "num_training_steps", "total_iters", "train/total_steps",
                  "train/max_steps", "total_iterations", "train_iters"),
        "loss": ("loss", "train_loss", "lm_loss", "training_loss", "train/loss", "train/lm_loss"),
        "lr": ("lr", "learning_rate", "train/learning_rate", "train/lr"),
    }.items() for key in keys
}
_OBS_NUM = r"[+-]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?"
_OBS_PAIR = _obs_re.compile(
    r"""\s*(["'])([A-Za-z_][A-Za-z0-9_./-]{0,63})\1\s*:\s*("""
    + _OBS_NUM + r"""|null|true|false|None|True|False|"[^"\\]*"|'[^'\\]*')\s*([,}])""")
_OBS_STEP_NAME = r"(?:step|(?:global|train)[ _/-]step|iteration|iter|current[ _-]steps?)"
_OBS_PREFIX = _obs_re.compile(
    r"(?:\[(?!\s*" + _OBS_STEP_NAME + r"\b)[^\[\]]{1,128}\](?::)?\s*){0,6}"
    r"(?:(?:[0-9]{4}-[0-9]{2}-[0-9]{2}[ T])?[0-9]{2}:[0-9]{2}:[0-9]{2}(?:[.,][0-9]+)?\s*[-|:]?\s*)?"
    r"(?:info\s*[-|:]?\s*)?(?:rank\s*[0-9]+\s*[:|]\s*)?(?:train(?:ing)?[ :|_-]+)?"
    r"(?:epoch[ :=]+(?:(\[)\s*)?[0-9]{1,8}(?:\s*/\s*[0-9]{1,8})?(?(1)\s*\])[ ,;|:-]+)?", _obs_re.I)
_OBS_HEADER = _obs_re.compile(
    r"(?:(\[)\s*)?" + _OBS_STEP_NAME + r"(?:\s*[:=]\s*|\s+|(?=\[))"
    r"(?:(\[)\s*)?(?P<step>[0-9]{1,16})(?:\s*(?:/|of)\s*(?P<total>[0-9]{1,16}))?"
    r"(?(2)\s*\])(?(1)\s*\])(?=$|[ \t,;|]|:\s)", _obs_re.I)
_OBS_METRIC = _obs_re.compile(
    r"(loss|(?:lm|train|training)[ _/-]loss|lr|learning[ _-]rate|total(?:[ _-](?:steps|iters|iterations))?"
    r"|max[ _-]steps|train[ _-]iters|train/(?:lm_loss|lr|learning_rate|max_steps|total_steps))"
    r"(?:\s*[:=]\s*|\s+(?=[+.0-9-]|nan\b|inf\b))", _obs_re.I)
_OBS_VALUE = _obs_re.compile(_OBS_NUM + r"(?=$|[ \t])")
_OBS_LR_LIST = _obs_re.compile(r"\[\s*(" + _OBS_NUM + r")\s*\](?=$|[ \t])")
_OBS_ANOTHER = _obs_re.compile(
    r"(?<![a-z0-9])(?:step|current[ _-]steps|(?<!time per )iteration|iter)(?=\s*[:=\[]|\s+[0-9])", _obs_re.I)
_OBS_EVAL = _obs_re.compile(
    r"(?<![a-z0-9])(?:eval(?:uat(?:e[ds]?|ion|ing))?|valid(?:at(?:e[ds]?|ion|ing))?|val|dev|test(?:ing)?)"
    r"(?:loss|metrics|step|accuracy|ppl)?(?![a-z0-9])|验证|评估|测试", _obs_re.I)


def _obs_put(row, key, token):
    field = _OBS_FIELDS.get(key.lower().replace("-", "_").replace(" ", "_"))
    if not field:
        return True
    if field in row or len(token) > 48 or not _obs_re.fullmatch(_OBS_NUM, token):
        return False
    if field in ("step", "total"):
        if not _obs_re.fullmatch(r"[0-9]{1,16}", token) or int(token) > _OBS_STEP:
            return False
        row[field] = int(token)
    else:
        number = float(token)
        if (not _obs_math.isfinite(number) or not 0 <= number <= 1e12
                or (number == 0 and _obs_re.search("[1-9]", token.lower().split("e")[0]))):
            return False
        row[field] = number
    return True


def _obs_dict(text):
    # A restricted flat record handles both JSON and Trainer's single quotes.
    # Never evaluate a Python literal or search inside string values.
    pos, row = 1, {}
    while pos < len(text):
        match = _OBS_PAIR.match(text, pos)
        if not match or not _obs_put(row, match[2], match[3]):
            return {}
        pos = match.end()
        if match[4] == "}":
            return row if pos == len(text) else {}
    return {}


def _obs_parts(tail):
    # Commas inside lists and parentheses are not metric boundaries. Keep
    # DeepSpeed's moment tuples intact and reject malformed or nested fields.
    stack, parts, start = [], [], 0
    for i, char in enumerate(tail):
        if char in "([":
            if len(stack) >= 4:
                return None
            stack.append(")" if char == "(" else "]")
        elif char in ")]":
            if not stack or char != stack.pop():
                return None
        elif stack:
            if char in ":=|;":
                return None
        elif (char in ",;|" or (char == "-" and i and i + 1 < len(tail)
                                and tail[i - 1].isspace() and tail[i + 1].isspace())):
            parts.append(tail[start:i])
            start = i + 1
    parts.append(tail[start:])
    return None if stack else parts


def _obs_text(text):
    header = _OBS_HEADER.match(text)
    if not header:
        return {}
    row = {}
    if not _obs_put(row, "step", header["step"]) or (
            header["total"] and not _obs_put(row, "total", header["total"])):
        return {}
    tail = text[header.end():]
    if tail.startswith(":"):
        tail = tail[1:]
    if (tail.lstrip().lower().startswith(("/", "of ")) or _obs_re.search(r"(?<=[0-9]),[0-9]", text)
            or _OBS_ANOTHER.search(tail) or _obs_re.search(r"""["'{}]""", tail)
            or _obs_re.search(r"(?<![a-z0-9])(?:rank|\[epoch)\s*(?:[:=\[]\s*)?[0-9]", tail, _obs_re.I)):
        return {}
    parts = _obs_parts(tail)
    if parts is None:
        return {}
    for part in parts:
        part = part.strip()
        while part:
            key = _OBS_METRIC.match(part)
            if not key:
                break
            # DeepSpeed prints a list of learning rates. Only a singleton
            # list has an unambiguous scalar value.
            listed = key[1].lower() == "lr" and part[key.end():].startswith("[")
            value = (_OBS_LR_LIST if listed else _OBS_VALUE).match(part, key.end())
            if not value or not _obs_put(row, key[1], value[1 if listed else 0]):
                return {}
            part = part[value.end():].lstrip()
    return row


def observation_log(data):
    """Newest complete training record only. The caller removes the leading fragment."""
    if not isinstance(data, bytes) or len(data) > 32768:
        return {}
    for raw in reversed(data.split(b"\n")[:-1]):
        if not raw or len(raw) > 4096:
            continue
        try:
            text = raw.decode("utf-8").rstrip("\r").rsplit("\r", 1)[-1].strip()
        except UnicodeDecodeError:
            continue
        text = _obs_re.sub(r"\x1b\[[0-9;]{0,32}m", "", text)
        if _obs_re.search(r"[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029]", text) or _OBS_EVAL.search(text):
            continue
        prefix = _OBS_PREFIX.match(text)
        if _OBS_ANOTHER.search(prefix[0]):
            continue
        text = text[prefix.end():].strip()
        row = _obs_dict(text) if text.startswith("{") else _obs_text(text)
        if "step" in row and ("total" not in row or row["total"] >= max(1, row["step"])):
            return row
    return {}
