"""Bounded parsers for training observations. No I/O or state between samples."""
import hashlib as _obs_hashlib
import json as _obs_json
import math as _obs_math
import re as _obs_re


# Aliases only for the same reported quantity. Never infer topology from the
# launcher process count, or a global batch from microbatch and world size.
_OBS_OPTIONS = {
    name: field for field, names in {
        "layers": "num-layers num-hidden-layers n-layer n-layers num-transformer-layers",
        "hidden": "hidden-size d-model n-embd model-dim transformer-hidden-size",
        "heads": "num-attention-heads num-heads n-head n-heads attention-heads transformer-num-attention-heads",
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
    ("Mistral", r"mistral"), ("GPT", r"gpt(?:neo(?:x)?|j)?"), ("BERT", r"bert"), ("DeepSeek", r"deepseek(?:v[23])?"),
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
    "run_ner_no_trainer": "Transformers", "run_qa_no_trainer": "Transformers",
    "run_summarization_no_trainer": "Transformers", "run_translation_no_trainer": "Transformers",
    "run_image_classification": "Transformers", "run_image_classification_no_trainer": "Transformers",
    "run_swag": "Transformers", "run_swag_no_trainer": "Transformers",
    "uniap": "UniAP", "train_uniap": "UniAP", "uniap_train": "UniAP",
}
_OBS_PRETRAIN = {"pretrain_gpt": "GPT", "pretrain_bert": "BERT", "pretrain_t5": "T5"}
_OBS_DISTRIBUTED = {
    "rank": "rank", "global-rank": "rank", "world-size": "world",
    "run-id": "runId", "rdzv-id": "runId", "distributed-run-id": "runId",
}


def _obs_family(value):
    # Never search the user's directories, output names or arbitrary substrings.
    leaf = value.rstrip("/").rsplit("/", 1)[-1].lower()
    if not _obs_re.fullmatch(r"[a-z0-9._-]{1,192}|stable diffusion", leaf):
        return None
    for name, stem in _OBS_FAMILIES:
        if _obs_re.match(stem + r"(?=$|[0-9._-]|(?:model|for(?:causallm|maskedlm|sequenceclassification|"
                                  r"tokenclassification|conditionalgeneration|imageclassification|"
                                  r"pretraining|questionanswering))$)", leaf):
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


def _obs_arg_value(field, token):
    if field == "family":
        return _obs_family(token)
    if field == "runId":
        # Generic defaults, hostnames and short IDs cannot identify a run.
        # Return a stable, bounded pseudonym so peers can match across hosts.
        if (_obs_re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]{11,127}", token)
                and _obs_re.search(r"[a-zA-Z]", token) and _obs_re.search(r"[0-9]", token)):
            return _obs_hashlib.blake2s(token.encode("ascii"), digest_size=12).hexdigest()
        return None
    limit = 2 ** 30 if field in ("hidden", "seq", "batch") else 65536
    if _obs_re.fullmatch(r"[0-9]{1,10}", token):
        value = int(token)
        if (0 if field == "rank" else 1) <= value <= limit:
            return value


def observation_args(data, config=None):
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
    deepspeed = disabled = False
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
        if key == "deepspeed":
            if val.lower() in ("false", "0", "none") or (sep and not val):
                disabled = True
            else:
                deepspeed = True
        if key == "deepspeed-config" and val.lower().endswith(".json"):
            deepspeed = True
        field = _OBS_OPTIONS.get(key) or _OBS_DISTRIBUTED.get(key)
        if not field and key.count(".") == 1 and key.startswith(("model.", "model-config.")):
            field = _OBS_OPTIONS.get(key.split(".", 1)[1])
        if not field or field in blocked:
            continue
        value = _obs_arg_value(field, val)
        # Some trainers accept a list of expert counts for different layers.
        if (field == "experts" and not sep and i + 2 < len(args)
                and _obs_re.fullmatch(r"[0-9]+", args[i + 2])):
            value = None
        if value is None or (field in result and result[field] != value):
            blocked.add(field)
            result.pop(field, None)
        else:
            result[field] = value
    if deepspeed and not disabled:
        result.setdefault("launcher", "DeepSpeed")
    if not (2 <= result.get("world", 0) and 0 <= result.get("rank", -1) < result["world"]):
        for key in ("rank", "world", "runId"):
            result.pop(key, None)
    # Logs can be shared by multiple workers. Never infer distributed identity
    # from their contents or fill flags that the CLI declared ambiguously.
    if config and not any(key in result and result[key] != value for key, value in config.items()):
        for key, value in config.items():
            if key in _OBS_OPTIONS.values() and key not in result and key not in blocked:
                checked = _obs_arg_value(key, str(value))
                if checked is not None and checked == value:
                    result[key] = checked
                    result["config"] = True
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
_OBS_LOGGER = _obs_re.compile(
    r"(?:megatron(?:\.training(?:\.training)?)?|deepspeed(?:\.runtime\.engine)?|transformers\.trainer)"
    r"\s*[:|-]\s*", _obs_re.I)
_OBS_DS_TIMER = _obs_re.compile(
    r"epoch\s*=\s*[0-9]{1,8}\s*/\s*micro_step\s*=\s*[0-9]{1,16}\s*/\s*(?=global_step\s*=)", _obs_re.I)
_OBS_DS_REPORT = _obs_re.compile(r"steps\s*=\s*[0-9]{1,16}\s*,\s*skipped\s*=\s*[0-9]{1,16}\s*,", _obs_re.I)
_OBS_TQDM = _obs_re.compile(
    r"(?:(?P<label>(?:global[ _-])?steps?)\s*:\s*)?"
    r"(?P<percent>[0-9]{1,3})%\|[0-9# .=>\u2580-\u259f]{1,512}\|\s*"
    r"(?P<step>[0-9]{1,16})\s*/\s*(?P<total>[0-9]{1,16})\s+"
    r"\[(?:[0-9]{1,5}:){1,2}[0-5][0-9](?:<(?:[0-9]{1,5}:){1,2}[0-5][0-9])?,\s*"
    r"[0-9]{1,8}(?:\.[0-9]{1,6})?\s*(?P<unit>(?:steps?|it)/s|s/(?:steps?|it))"
    r"(?:,\s*(?P<postfix>[^][]+))?\]\s*(?P<metrics>\{.*\})?", _obs_re.I)
_OBS_METRIC = _obs_re.compile(
    r"(loss|(?:lm|train|training)[ _/-]loss|lr|learning[ _-]rate|total(?:[ _-](?:steps|iters|iterations))?"
    r"|max[ _-]steps|train[ _-]iters|train/(?:lm_loss|lr|learning_rate|max_steps|total_steps))"
    r"(?:\s*[:=]\s*|\s+(?=[+.0-9-]|nan\b|inf\b))", _obs_re.I)
_OBS_VALUE = _obs_re.compile(_OBS_NUM + r"(?=$|[ \t])")
_OBS_LR_LIST = _obs_re.compile(r"\[\s*(" + _OBS_NUM + r")\s*\](?=$|[ \t])")
_OBS_EVENT = _obs_re.compile(
    r"((?:train[ _/-])?phase|layer[ _-](?:index|idx)|(?:distributed[ _-])?run[ _-]id|rdzv[ _-]id)(?:\s*[:=]\s*|\s+)(\S*)", _obs_re.I)
_OBS_EVENT_FIELDS = {
    "phase": "phase", "train_phase": "phase", "train/phase": "phase",
    "layer_idx": "activeLayer", "layer_index": "activeLayer",
}
_OBS_PHASES = {
    "forward": "forward", "backward": "backward", "optimizer": "optimizer", "optimizer_step": "optimizer",
}
_OBS_ANOTHER = _obs_re.compile(
    r"(?<![a-z0-9])(?:step|current[ _-]steps|(?<!time per )iteration|iter|(?<!total[ _-])(?<!max[ _-])steps)"
    r"(?=\s*[:=\[]|\s+[0-9])", _obs_re.I)
_OBS_EVAL = _obs_re.compile(
    r"(?<![a-z0-9])(?:eval(?:uat(?:e[ds]?|ion|ing))?|valid(?:at(?:e[ds]?|ion|ing))?|val|dev|test(?:ing)?)"
    r"(?:loss|metrics|step|accuracy|ppl)?(?![a-z0-9])|验证|评估|测试", _obs_re.I)


def _obs_put(row, key, token):
    key = key.lower().replace("-", "_").replace(" ", "_")
    if key == "event" and _obs_re.fullmatch(r"""["'](?:train|training)_(?:start|restart|resume)["']""", token):
        row["_new_run"] = True
        return True
    if key == "event" and token in ('"moe_dispatch"', "'moe_dispatch'"):
        row["_dispatch"] = True
        return True
    if key in ("run_id", "rdzv_id", "distributed_run_id"):
        # Only compare identifiers in this scan. Never use a log to assign
        # the process to a job or include this field in the public row.
        value = token[1:-1] if token[:1] in ("'", '"') else token
        if ("_run" in row or value in ("null", "None", "true", "false", "True", "False")
                or not _obs_re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}", value)):
            row["_run"] = _OBS_BOUNDARY
        else:
            row["_run"] = _obs_hashlib.blake2s(value.encode("ascii"), digest_size=12).hexdigest()
        return True
    if key in ("rank", "global_rank", "local_rank"):
        # Private disambiguation only. A log cannot establish PID identity.
        rank = int(token) if _obs_re.fullmatch(r"[0-9]{1,5}", token) else -1
        field = "_" + key
        row[field] = rank if field not in row and rank < 65536 else -1
        return True
    if key == "peer_rank":
        row["_peer"] = True
        return True
    if key == "world_size":
        size = int(token) if _obs_re.fullmatch(r"[0-9]{1,5}", token) else -1
        row["_world"] = size if "_world" not in row and 2 <= size <= 65536 else -1
        return True
    if "rank" in key:
        # A local rank or an unrecognised rank alias cannot bind a phase to
        # a worker. MoE peer_rank is checked separately as the destination.
        row["_rank"] = -1
        return True
    field = _OBS_EVENT_FIELDS.get(key)
    if field:
        # An ambiguous annotation must not hide a newer, otherwise valid step
        # and leave a stale layer visible. Keep a sentinel until end of line.
        value = None
        if field not in row:
            if field == "phase":
                if token[:1] in ("'", '"'):
                    token = token[1:-1]
                value = _OBS_PHASES.get(token.lower().replace("-", "_").replace(" ", "_"))
            elif _obs_re.fullmatch(r"[0-9]{1,5}", token) and int(token) < 65536:
                value = int(token)
        row[field] = value
        return True
    field = _OBS_FIELDS.get(key)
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


def _obs_inline_metrics(row, text):
    """One step label and one flat training dictionary on the same line."""
    metrics = _obs_dict(text)
    if ("loss" not in metrics or not metrics.keys() <= {"loss", "lr", "total"}
            or metrics.keys() & row.keys()):
        return {}
    row.update(metrics)
    return row


def _obs_progress(text):
    # Progress can count examples, tokens or batches. Require an explicit
    # step label/unit and metrics in the same rendering, never adjacent lines.
    match = _OBS_TQDM.fullmatch(text)
    if not match or (not match["label"] and "step" not in match["unit"].lower()):
        return {}
    row = {}
    if not _obs_put(row, "step", match["step"]) or not _obs_put(row, "total", match["total"]):
        return {}
    # Compare with the nearest integer percentage, including half-way ties.
    if (not row["total"] or row["step"] > row["total"]
            or 2 * abs(int(match["percent"]) * row["total"] - 100 * row["step"]) > row["total"]):
        return {}
    if match["metrics"] and not match["postfix"]:
        return _obs_inline_metrics(row, match["metrics"])
    if match["postfix"] and not match["metrics"]:
        result = _obs_text("step %s/%s | " % (match["step"], match["total"]) + match["postfix"])
        if "loss" in result and result.keys() <= {"step", "total", "loss", "lr"}:
            return result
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
    # The DeepSpeed timer names both counters. Its micro-step is not the
    # training step. A bare "steps=N" may be a requested total instead.
    timer = _OBS_DS_TIMER.match(text)
    if timer:
        text = text[timer.end():]
    elif _OBS_DS_REPORT.match(text):
        text = "step" + text[5:]
    header = _OBS_HEADER.match(text)
    if not header:
        return {}
    row = {}
    if not _obs_put(row, "step", header["step"]) or (
            header["total"] and not _obs_put(row, "total", header["total"])):
        return {}
    tail = text[header.end():]
    metrics = tail.lstrip()
    if metrics.startswith((":", "|", ",")):
        metrics = metrics[1:].lstrip()
    if metrics.startswith("{"):
        return _obs_inline_metrics(row, metrics)
    if "rank" in tail.lower():
        row["_rank"] = -1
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
            event = _OBS_EVENT.match(part)
            if event:
                _obs_put(row, event[1], event[2])
                part = part[event.end():].lstrip()
                continue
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


_OBS_CONFIG_START = _obs_re.compile(
    br"^[ \t]*(?:\[[^]\n]{1,128}\][ \t]*){0,4}"
    br"(?:(?:[0-9-]{10}[ T][0-9:,.]{8,16}[ \t]+>>[ \t]*)?"
    br"model[ _-]config(?:[ \t]+[a-z0-9_]{1,128}config)?(?:[ \t]*[:=])?[ \t]*(?=\{)"
    br"|-{3,}[ \t]+arguments[ \t]+-{3,}[ \t]*\r?$)", _obs_re.M | _obs_re.I)
_OBS_CONFIG_END = _obs_re.compile(br"^[ \t]*-{3,}[ \t]+end of arguments[ \t]+-{3,}[ \t]*\r?$",
                                  _obs_re.M | _obs_re.I)
_OBS_DOTTED = _obs_re.compile(r"^[ \t]*([a-z0-9_.-]{1,80})[ \t]+\.{2,}[ \t]+(\S+)[ \t]*\r?$", _obs_re.M)


def _obs_unique(pairs):
    row = dict(pairs)
    if len(row) != len(pairs):
        raise ValueError("duplicate key")
    return row


def _obs_log_config(data):
    """Only a complete, labelled model dump in this already-read output."""
    match = None
    for match in _OBS_CONFIG_START.finditer(data):
        pass
    if not match:
        return {}
    content = data[match.end():]
    try:
        if content.startswith(b"{"):
            # Decode one object and require the object to end on its own
            # line. Ignore nested metadata, paths and non-scalar values.
            text = content.decode("utf-8")
            decoder = _obs_json.JSONDecoder(object_pairs_hook=_obs_unique)
            obj, end = decoder.raw_decode(text)
            if text[end:].partition("\n")[0].strip():
                return {}
            pairs = obj.items()
        else:
            end = _OBS_CONFIG_END.search(content)
            if not end:
                return {}
            pairs = _OBS_DOTTED.findall(content[:end.start()].decode("utf-8"))
    except (UnicodeDecodeError, ValueError, OverflowError, RecursionError):
        return {}
    config = {}
    for key, token in pairs:
        if key == "architectures" and isinstance(token, list) and len(token) == 1 and isinstance(token[0], str):
            field, token = "family", token[0]
        else:
            field = _OBS_OPTIONS.get(key.replace("_", "-"))
        if not field or type(token) not in (int, str):
            continue
        value = _obs_arg_value(field, str(token))
        if value is None:
            continue
        if field in config and config[field] != value:
            return {}
        config[field] = value
    # A single model name or batch size is insufficient evidence.
    return config if len({"layers", "hidden", "heads", "family"} & set(config)) >= 2 else {}


def _obs_dispatch(text, rank, world):
    """One explicit global-rank dispatch, never inferred from a peer or name."""
    if type(rank) is not int or type(world) is not int or not (2 <= world <= 65536 and 0 <= rank < world):
        return None
    try:
        # The surrounding step parser also supports Python-style dictionaries.
        # Require actual JSON, unique keys and the exact route vocabulary here.
        record = _obs_json.loads(text, object_pairs_hook=_obs_unique)
    except (ValueError, OverflowError, RecursionError):
        return None
    allowed = {"event", "step", "global_step", "rank", "global_rank", "world_size",
               "expert_id", "peer_rank", "tokens", "total", "lr", "loss"}
    if (record.get("event") != "moe_dispatch" or not record.keys() <= allowed
            or len(record.keys() & {"rank", "global_rank"}) != 1
            or len(record.keys() & {"step", "global_step"}) != 1):
        return None
    source = record.get("global_rank", record.get("rank"))
    size = record.get("world_size", world)
    peer, expert, tokens = record.get("peer_rank"), record.get("expert_id"), record.get("tokens")
    if (all(type(value) is int for value in (source, size, peer, expert, tokens))
            and source == rank and size == world and 0 <= peer < world
            and 0 <= expert <= 65535 and 0 <= tokens <= 2 ** 31 - 1):
        # The expert count can be local to one rank. Do not treat it as an
        # upper bound, remap IDs or sum counts across repeated log tails.
        return dict(peer=peer, expert=expert, tokens=tokens)


_OBS_RANK_PREFIX = _obs_re.compile(
    r"\[\s*(?:global[ _-]?)?rank(?:\s*[:=_])?\s*([0-9]{1,5})\s*\]"
    r"|\[(?P<other>[^\[\]]{1,128})\]|(?:^|\s)rank\s*([0-9]{1,5})\s*[:|]", _obs_re.I)


def _obs_step_scope(prefix, row, rank, world, dispatch):
    # No label and an ambiguous label are distinct for phase visibility.
    # Neither can establish attribution for cross-worker comparisons.
    record_rank = row.pop("_rank", None)
    explicit = row.pop("_global_rank", None)
    local = row.pop("_local_rank", None)
    peer = row.pop("_peer", False)
    size = row.pop("_world", world)
    limit = 65536 if world is None else world
    if type(limit) is not int or not 2 <= limit <= 65536 or size != world or (peer and not dispatch):
        return "unknown"
    if explicit is not None:
        if record_rank is not None:
            return "unknown"
        record_rank = explicit
    if local is not None and (explicit is None or not 0 <= local < limit):
        return "unknown"
    if record_rank is None and "rank" not in prefix.lower():
        return None
    if type(rank) is not int or not 0 <= rank < limit:
        return "unknown"
    labels = set()
    if record_rank is not None:
        labels.add(record_rank)

    def collect(m):
        # Consume every bracketed label whole, even if it contains text
        # such as "[local rank 0: node 1]" resembling an unbracketed rank.
        if m["other"] is not None:
            return m[0]
        labels.add(int(m[1] or m[3]))
        return ""
    rest = _OBS_RANK_PREFIX.sub(collect, prefix)
    if "rank" in rest.lower() or len(labels) != 1 or not 0 <= next(iter(labels)) < limit:
        return "unknown"
    return "matched" if rank in labels else "mismatch"


_OBS_NEW_RUN = _obs_re.compile(
    r"^(?:\[[^\[\]\r\n]{1,128}\]:?[ \t]*){0,6}(?:\*{1,12}[ \t]*)?"
    r"(?:running training|starting training|new training run|training (?:started|resumed|restarted)"
    r"|restart(?:ing|ed)?(?: training)?|resum(?:e|ing|ed) (?:training|from checkpoint))\b", _obs_re.I)
_OBS_BOUNDARY = object()


def _obs_training_row(raw, rank, world):
    """One complete line, without its LF. Keep ambiguous and unlabelled scopes distinct."""
    if not 6 <= len(raw) <= 4096:
        return None
    try:
        source = raw.decode("utf-8").rstrip("\r")
        text = source.rsplit("\r", 1)[-1].strip()
    except UnicodeDecodeError:
        return None
    text = _obs_re.sub(r"\x1b\[[0-9;]{0,32}m", "", text)
    if _obs_re.search(r"[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029]", text) or _OBS_EVAL.search(text):
        return None
    if _OBS_NEW_RUN.match(text):
        return _OBS_BOUNDARY
    prefix = _OBS_PREFIX.match(text)[0]
    text = text[len(prefix):].strip()
    logger = _OBS_LOGGER.match(text)
    if logger:
        text = text[logger.end():]
        extra = _OBS_PREFIX.match(text)[0]
        prefix += logger[0] + extra
        text = text[len(extra):].strip()
    if _OBS_ANOTHER.search(prefix):
        return None
    if prefix and _OBS_NEW_RUN.match(text):
        return _OBS_BOUNDARY
    if text.startswith("{"):
        row = _obs_dict(text)
    elif "%|" in text:
        row = _obs_progress(text)
    else:
        row = _obs_text(text)
    run = row.pop("_run", None)
    if row.pop("_new_run", False) or run is _OBS_BOUNDARY:
        return _OBS_BOUNDARY
    if "step" not in row or ("total" in row and row["total"] < max(1, row["step"])):
        return None
    # A shared log may report another rank's step. Do not light a
    # worker's layer when it conflicts with the explicit global rank.
    dispatch = row.pop("_dispatch", False)
    scope = _obs_step_scope(prefix, row, rank, world, dispatch)
    if scope in ("matched", "mismatch"):
        row["stepScope"] = scope
    if dispatch:
        # Only the entire JSON line, never a terminal redraw or a
        # prefixed fragment from a combined multi-rank log.
        route = _obs_dispatch(text, rank, world) if source.strip(" \t") == text else None
        if route is not None:
            row["route"] = route
        row.pop("phase", None)
    elif not row.get("phase") or scope in ("mismatch", "unknown"):
        row.pop("phase", None)
    if row.get("phase") not in ("forward", "backward") or row.get("activeLayer") is None:
        row.pop("activeLayer", None)
    return row, scope, run


def observation_line(data, rank=None, world=None):
    """Parse exactly one terminated bytes record, without seeking a config."""
    if (not isinstance(data, bytes) or not 7 <= len(data) <= 4097
            or not data.endswith(b"\n") or data.count(b"\n") != 1):
        return {}
    result = _obs_training_row(data[:-1], rank, world)
    return result[0] if result and result is not _OBS_BOUNDARY else {}


def _obs_lines(data):
    """Visit only complete lines, newest first. Each byte is scanned at most once."""
    if not isinstance(data, bytes) or len(data) > 32768:
        return
    end = data.rfind(b"\n")
    while end > 0:
        start = data.rfind(b"\n", 0, end) + 1
        if 6 <= end - start <= 4096:
            yield start, data[start:end]
        end = start - 1


def observation_log(data, rank=None, world=None, run_id=None):
    """Newest complete training record only. The caller removes the leading fragment."""
    for offset, raw in _obs_lines(data):
        result = _obs_training_row(raw, rank, world)
        if result is _OBS_BOUNDARY:
            break
        if result:
            if run_id is not None and result[2] not in (None, run_id):
                break
            row = result[0]
            config = _obs_log_config(data[:max(0, offset - 1)])
            if config:
                row["config"] = config
            return row
    return {}


def observation_history(data, rank=None, world=None, run_id=None):
    """Step metrics and ordered, explicit phase/dispatch records in one bounded scan."""
    series, events = [], []
    required = "matched" if rank is not None or world is not None else None
    total = None
    # Repeated prints and interleaved workers often repeat identical bytes.
    # Cache briefly within this call only. Revisit order even on a cache hit,
    # since a repeated earlier value may also be evidence of a restart.
    parsed = {}
    for _, raw in _obs_lines(data):
        if raw not in parsed:
            if _OBS_CONFIG_START.match(raw) or _OBS_CONFIG_END.match(raw):
                break
            if len(parsed) >= 16:
                parsed.clear()
            parsed[raw] = _obs_training_row(raw, rank, world)
        result = parsed[raw]
        if result is _OBS_BOUNDARY:
            break
        if not result or result[1] != required:
            continue
        row, _, marker = result
        if marker is not None:
            if run_id is not None and marker != run_id:
                break
            run_id = marker
        # Work backwards in file order, never sorting records from two runs
        # into one curve. A repeated step contributes the newest line alone.
        step = row["step"]
        if series and step > series[-1]["step"]:
            break
        if "total" in row:
            if ((total is not None and total != row["total"])
                    or (series and row["total"] < series[0]["step"])):
                break
            total = row["total"]
        # Repeated step numbers are expected here. Preserve the order of
        # explicit phase/dispatch lines even when a later metric closes a step.
        if len(events) < 32 and ("phase" in row or "route" in row):
            events.append({k: row[k] for k in ("step", "phase", "activeLayer", "route") if k in row})
        if series and step == series[-1]["step"]:
            continue
        series.append({k: row[k] for k in ("step", "loss", "lr") if k in row})
        if len(series) == 32:
            break
    series.reverse()
    events.reverse()
    return series, events


def observation_series(data, rank=None, world=None):
    """Newest 32 distinct training steps, oldest first. No timestamps or interpolation."""
    return observation_history(data, rank, world)[0]
