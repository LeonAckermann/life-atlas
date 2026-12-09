"""Which AI model answers in the chat, where its API key is kept, and a client for OpenAI-style APIs.

Four choices (Settings > AI & privacy):

  local   a model on this computer, in Ollama (the default): nothing leaves the computer
  claude  Claude, through the Anthropic API (the `anthropic` package)
  openai  ChatGPT's models, through the OpenAI API
  custom  any server that speaks the OpenAI Chat Completions API: LM Studio, llama.cpp, vLLM, Jan,
          LocalAI, OpenRouter, ... (on this computer, on your network, or on the internet)

The chat keeps its conversation in the Anthropic Messages shape (chat.py); OpenAICompat translates it
to Chat Completions and back, so the same tools work with every model.

API keys you paste in Settings are saved in your user folder, not in the Life Atlas folder (so they can't
end up in a copy or a Git commit): ~/.config/life-atlas/keys.json on macOS and Linux,
%APPDATA%\\life-atlas\\keys.json on Windows. ANTHROPIC_API_KEY and OPENAI_API_KEY win when they're set.
"""

from __future__ import annotations

import ipaddress
import json
import os
import re
import ssl
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request

ENGINES = ("local", "claude", "openai", "custom")
DEFAULT_MODELS = {
    "local": os.environ.get("LIFE_ATLAS_LOCAL_MODEL", "qwen3.5:4b-q4_K_M"),
    "claude": "claude-opus-5-5",
    "openai": "gpt-6.2-sol",
    "custom": "",
}
OPENAI_URL = "https://api.openai.com/v1"
ENV_KEYS = {"claude": ("ANTHROPIC_API_KEY",), "openai": ("OPENAI_API_KEY",), "custom": ("LIFE_ATLAS_CUSTOM_API_KEY",)}
NAMES = {"claude": "Claude", "openai": "ChatGPT"}
COMPANIES = {"claude": "Anthropic", "openai": "OpenAI"}
KEY_PAGES = {"claude": "https://console.anthropic.com/settings/keys", "openai": "https://platform.openai.com/api-keys"}
_MODEL_RE = re.compile(r"[\w.:/@+-]{1,120}")


# ---------------------------------------------------------------- settings ("chat" in overrides.json)

def engine_of(chat: dict) -> str:
    return chat.get("engine") if chat.get("engine") in ENGINES else "local"


def model_of(chat: dict, engine: str | None = None) -> str:
    engine = engine or engine_of(chat)
    m = (chat.get("models") or {}).get(engine)
    return m if isinstance(m, str) and m.strip() else DEFAULT_MODELS[engine]


def custom_url(chat: dict) -> str:
    return str(chat.get("url") or "").strip().rstrip("/")


def valid_model(name: str) -> bool:
    return bool(_MODEL_RE.fullmatch(name))


def valid_url(url: str) -> bool:
    p = urllib.parse.urlparse(url)
    return p.scheme in ("http", "https") and bool(p.hostname) and len(url) <= 300


def is_local_url(url: str) -> bool:
    """A server on this computer or on the home network: what the chat sends doesn't go out to the internet."""
    host = (urllib.parse.urlparse(url).hostname or "").lower()
    if host in ("localhost", "") or host.endswith((".local", ".localhost", ".lan", ".home.arpa")):
        return True
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return False
    return ip.is_loopback or ip.is_private or ip.is_link_local


def on_device(chat: dict) -> bool:
    """True when nothing the chat sends leaves this computer (or the home network)."""
    engine = engine_of(chat)
    return engine == "local" or (engine == "custom" and bool(custom_url(chat)) and is_local_url(custom_url(chat)))


def ai_name(chat: dict) -> str:
    """What the page calls the model: "Claude", "ChatGPT", or a local model's family ("Qwen", "Llama")."""
    engine = engine_of(chat)
    if engine in NAMES:
        return NAMES[engine]
    model = model_of(chat, engine)
    base = re.split(r"[\d.:_-]", model.split("/")[-1], maxsplit=1)[0]
    if not base:
        return "the AI"
    return {"gpt": "GPT", "llama": "Llama", "phi": "Phi", "glm": "GLM"}.get(base.lower(), base[:1].upper() + base[1:])


def company(chat: dict) -> str:
    engine = engine_of(chat)
    if engine in COMPANIES:
        return COMPANIES[engine]
    if engine == "custom":
        return urllib.parse.urlparse(custom_url(chat)).hostname or "the server you set"
    return ""


# ---------------------------------------------------------------- API keys

def config_dir() -> str:
    if os.name == "nt":
        base = os.environ.get("APPDATA") or os.path.expanduser("~")
    else:
        base = os.environ.get("XDG_CONFIG_HOME") or os.path.join(os.path.expanduser("~"), ".config")
    return os.path.join(base, "life-atlas")


KEYS_FILE = os.environ.get("LIFE_ATLAS_KEYS_FILE") or os.path.join(config_dir(), "keys.json")
_keys_lock = threading.Lock()


def _saved_keys() -> dict:
    try:
        with open(KEYS_FILE, encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def get_key(engine: str) -> str | None:
    for var in ENV_KEYS.get(engine, ()):
        if os.environ.get(var):
            return os.environ[var]
    key = _saved_keys().get(engine)
    return key if isinstance(key, str) and key else None


def set_key(engine: str, key: str | None) -> None:
    if engine not in ENV_KEYS:
        raise ValueError("unknown engine")
    with _keys_lock:
        keys = _saved_keys()
        if key:
            keys[engine] = key
        else:
            keys.pop(engine, None)
        os.makedirs(os.path.dirname(KEYS_FILE), exist_ok=True)
        tmp = KEYS_FILE + ".tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)  # only you can read it
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(keys, fh, indent=1)
        os.replace(tmp, KEYS_FILE)


def key_hint(engine: str) -> dict:
    """For the page: whether there's a key and where it comes from, never the key itself."""
    for var in ENV_KEYS.get(engine, ()):
        if os.environ.get(var):
            return {"set": True, "from": "env", "var": var, "end": os.environ[var][-4:]}
    key = _saved_keys().get(engine)
    if isinstance(key, str) and key:
        return {"set": True, "from": "saved", "end": key[-4:]}
    return {"set": False}


def anthropic_profile() -> bool:
    """`ant auth login` was run: the anthropic package signs in with that profile, no key needed."""
    return os.path.isdir(os.path.join(os.path.expanduser("~"), ".config", "anthropic"))


# ---------------------------------------------------------------- OpenAI-compatible client

class LLMError(Exception):
    def __init__(self, message: str, status: int | None = None, kind: str = "error"):
        super().__init__(message)
        self.status = status
        self.kind = kind  # "auth", "not_found", "rate", "connection", "timeout", "bad_request", "error"


class Block:
    """A content block shaped like the anthropic package's (type, text / id, name, input)."""

    def __init__(self, type: str, **kw):  # noqa: A002
        self.type = type
        self.__dict__.update(kw)

    def __repr__(self):
        return f"Block({self.__dict__})"


class Reply:
    def __init__(self, content: list, stop_reason: str):
        self.content = content
        self.stop_reason = stop_reason


def _get(b, key, default=None):
    return b.get(key, default) if isinstance(b, dict) else getattr(b, key, default)


def _text_of(content) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(_get(x, "text", "") or "" for x in content if _get(x, "type") == "text")
    return str(content or "")


def to_openai(system: str, messages: list) -> list:
    """Anthropic-shaped messages (text, tool_use, tool_result blocks) as Chat Completions messages."""
    out = [{"role": "system", "content": system}]
    for m in messages:
        role, content = m["role"], m["content"]
        if isinstance(content, str):
            out.append({"role": role, "content": content})
            continue
        if role == "user":
            texts = []
            for b in content:
                kind = _get(b, "type")
                if kind == "tool_result":
                    text = _text_of(_get(b, "content"))
                    out.append({"role": "tool", "tool_call_id": _get(b, "tool_use_id"),
                                "content": ("Error: " + text) if _get(b, "is_error") else text})
                elif kind == "text":
                    texts.append(_get(b, "text") or "")
            if texts:
                out.append({"role": "user", "content": "\n\n".join(texts)})
        else:
            texts, calls = [], []
            for b in content:
                kind = _get(b, "type")
                if kind == "text":
                    texts.append(_get(b, "text") or "")
                elif kind == "tool_use":
                    args = _get(b, "input")
                    calls.append({"id": _get(b, "id"), "type": "function",
                                  "function": {"name": _get(b, "name"),
                                               "arguments": args if isinstance(args, str) else json.dumps(args)}})
            msg: dict = {"role": "assistant", "content": "".join(texts) or None}
            if calls:
                msg["tool_calls"] = calls
            out.append(msg)
    return out


def to_openai_tools(tools: list) -> list:
    return [{"type": "function", "function": {"name": t["name"], "description": t["description"],
                                              "parameters": t["input_schema"]}} for t in tools]


def _ssl_context() -> ssl.SSLContext:
    try:
        import certifi
        return ssl.create_default_context(cafile=certifi.where())
    except ImportError:
        return ssl.create_default_context()


class OpenAICompat:
    """Chat Completions over HTTP(S), streamed. Works with the OpenAI API and the servers that copy it."""

    def __init__(self, base_url: str, api_key: str | None, model: str, official: bool = False, timeout: float = 600):
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.model = model
        self.official = official  # api.openai.com: newer request fields
        self.timeout = timeout

    def _request(self, body: dict, stream: bool):
        headers = {"Content-Type": "application/json", "User-Agent": "life-atlas"}
        if stream:
            headers["Accept"] = "text/event-stream"
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        req = urllib.request.Request(self.base_url + "/chat/completions", data=json.dumps(body).encode(),
                                     headers=headers, method="POST")
        ctx = _ssl_context() if self.base_url.startswith("https:") else None
        try:
            return urllib.request.urlopen(req, timeout=self.timeout, context=ctx)
        except urllib.error.HTTPError as exc:
            raise self._http_error(exc) from None
        except TimeoutError:
            raise LLMError("The model took too long to answer.", kind="timeout") from None
        except (urllib.error.URLError, OSError) as exc:
            raise LLMError(f"Couldn't reach {self.base_url} ({getattr(exc, 'reason', exc)}).",
                           kind="connection") from None

    @staticmethod
    def _http_error(exc: urllib.error.HTTPError) -> LLMError:
        try:
            detail = json.loads(exc.read().decode("utf-8", "replace"))
            err = detail.get("error") if isinstance(detail, dict) else None
            msg = (err.get("message") if isinstance(err, dict) else err) or detail.get("message") or str(detail)
        except (ValueError, OSError, AttributeError):
            msg = exc.reason or str(exc)
        kind = {401: "auth", 403: "auth", 404: "not_found", 429: "rate", 400: "bad_request",
                422: "bad_request"}.get(exc.code, "error")
        return LLMError(str(msg)[:400], status=exc.code, kind=kind)

    def _body(self, messages: list, max_tokens: int, **extra) -> dict:
        body = {"model": self.model, "messages": messages, **extra}
        body["max_completion_tokens" if self.official else "max_tokens"] = max_tokens
        return body

    def stream(self, system: str, tools: list, messages: list, emit, max_tokens: int = 16000) -> Reply:
        """One streamed answer: text goes to emit as it arrives. Returns the whole answer as blocks."""
        body = self._body(to_openai(system, messages), max_tokens, stream=True)
        if tools:
            body["tools"] = to_openai_tools(tools)
        text, calls, finish = [], {}, None
        with self._request(body, stream=True) as r:
            for raw in r:
                line = raw.decode("utf-8", "replace").strip()
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    break
                try:
                    chunk = json.loads(data)
                except ValueError:
                    continue
                if chunk.get("error"):
                    err = chunk["error"]
                    raise LLMError(str(err.get("message") if isinstance(err, dict) else err)[:400])
                for choice in chunk.get("choices") or []:
                    delta = choice.get("delta") or {}
                    if delta.get("content"):
                        text.append(delta["content"])
                        emit({"type": "text", "text": delta["content"]})
                    for tc in delta.get("tool_calls") or []:
                        slot = calls.setdefault(tc.get("index", len(calls)), {"id": None, "name": "", "args": ""})
                        if tc.get("id"):
                            slot["id"] = tc["id"]
                        fn = tc.get("function") or {}
                        if fn.get("name") and not slot["name"]:
                            slot["name"] = fn["name"]
                        if fn.get("arguments"):
                            slot["args"] += fn["arguments"] if isinstance(fn["arguments"], str) else json.dumps(fn["arguments"])
                    if choice.get("finish_reason"):
                        finish = choice["finish_reason"]
        blocks = [Block("text", text="".join(text))] if "".join(text).strip() else []
        for n, (_, slot) in enumerate(sorted(calls.items())):
            try:
                args = json.loads(slot["args"] or "{}")
            except ValueError:
                args = slot["args"]  # not JSON: the chat says so to the model, which tries again
            blocks.append(Block("tool_use", id=slot["id"] or f"call_{n}", name=slot["name"], input=args))
        if calls:
            stop = "max_tokens" if finish == "length" else "tool_use"
        else:
            stop = {"length": "max_tokens", "content_filter": "refusal"}.get(finish, "end_turn")
        return Reply(blocks, stop)

    def json(self, system: str, user: str, props: dict, max_tokens: int = 4000) -> dict:
        """A short answer as JSON with these properties (structured output where the server has it)."""
        schema = {"type": "object", "properties": props, "required": list(props), "additionalProperties": False}
        messages = to_openai(system, [{"role": "user", "content": user + "\nAnswer with JSON only."}])
        formats = [{"type": "json_schema", "json_schema": {"name": "answer", "schema": schema, "strict": True}},
                   {"type": "json_object"}, None]
        last = None
        for fmt in formats:
            body = self._body(messages, max_tokens, **({"response_format": fmt} if fmt else {}))
            try:
                with self._request(body, stream=False) as r:
                    reply = json.load(r)
            except LLMError as exc:
                if exc.kind == "bad_request":  # this server doesn't know that response_format: try a simpler one
                    last = exc
                    continue
                raise
            content = ((reply.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
            content = re.sub(r"^```(?:json)?\s*|\s*```$", "", content.strip())
            try:
                out = json.loads(content)
            except ValueError:
                raise LLMError("The answer came back garbled. Try again.") from None
            if isinstance(out, dict):
                return out
            raise LLMError("The answer came back garbled. Try again.")
        raise last or LLMError("The server refused the request.")


def explain(exc: LLMError, chat: dict) -> str:
    """An OpenAI-style API error, in words for the chat."""
    engine = engine_of(chat)
    who = "OpenAI" if engine == "openai" else f"The server at {custom_url(chat) or '(no address set)'}"
    if exc.kind == "auth":
        return (f"{who} didn't accept the API key. Check it in Settings › AI & privacy." if engine == "openai"
                else f"{who} refused the request (wrong or missing API key?). Check Settings › AI & privacy.")
    if exc.kind == "not_found":
        return f"The model “{model_of(chat)}” wasn't found. Check its name in Settings › AI & privacy. ({exc})"
    if exc.kind == "rate":
        return f"{who} is rate-limiting this account or its credit has run out. Try again later. ({exc})"
    if exc.kind == "connection":
        return (str(exc) + " Check the internet connection." if engine == "openai"
                else str(exc) + " Is the server running? Check its address in Settings › AI & privacy.")
    if exc.kind == "timeout":
        return "The model took too long to answer. Try a shorter question, or ask again."
    if exc.kind == "bad_request":
        if "context" in str(exc).lower():  # the instructions and your timeline need about 8k tokens
            return (f"{who} didn't accept the request: {exc} Set the model's context length to 16k tokens or more "
                    "on that server (in LM Studio: when loading the model; for Ollama, pick “On this computer” "
                    "in Settings › AI & privacy instead, which does it for you).")
        return f"{who} didn't accept the request: {exc} (does this model support tool calling?)"
    return f"Something went wrong: {exc}"


if __name__ == "__main__":  # a quick check: python3 llm.py http://localhost:1234/v1 some-model
    if len(sys.argv) >= 3:
        client = OpenAICompat(sys.argv[1], os.environ.get("OPENAI_API_KEY"), sys.argv[2],
                              official="api.openai.com" in sys.argv[1])
        print(client.stream("Be brief.", [], [{"role": "user", "content": "Say hello."}],
                            lambda e: print(e.get("text", ""), end="", flush=True)).stop_reason)
