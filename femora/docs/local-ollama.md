# Muse with a model on your own computer (Ollama or llama.cpp)

Muse can rewrite its reviewed answers with a model you already run on your computer. The rewrite uses only the reviewed knowledge it is given. Nothing is downloaded by FEMORA, and no hosted or paid service is used. Conversations go only to the server address you enter, which must be on this computer (`localhost`, `127.0.0.1` or `[::1]`).

## Settings

*Profile & privacy → Muse model*:

| Server | Model server URL | Model name |
|---|---|---|
| Ollama | `http://localhost:11434` | the name `ollama list` shows, e.g. `qwen3-vl:2b-instruct` |
| llama.cpp `llama-server` | `http://localhost:8080` | leave empty |

1. Press **Test connection**. FEMORA asks the server for its model list (`GET /v1/models`) and checks that the model you typed is in it.
2. Tick **Use this model**.

Changing the address or model switches the model off until you test again.

## Request flow

FEMORA sends one request, `POST {url}/v1/chat/completions`, with this body:

```json
{ "model": "qwen3-vl:2b-instruct", "messages": [...], "max_tokens": 512, "temperature": 0.4, "stream": false }
```

- `model` is sent only when the model field is filled in, so llama.cpp setups send exactly what they did before.
- No cookies, no referrer, no credentials and no redirects are sent.
- Requests time out after 120 seconds. The first Ollama request can be slow while the model loads into memory.
- If the server fails, times out or answers without text, Muse uses its own reviewed answer. Each reply's details show which one answered.
- A saved setting that isn't valid is never used, and Muse never switches to another server instead.

## Local development vs the published site

The browser must be allowed to call the local server (CORS).

- **Local development (`npm run dev`, `http://localhost:5173`):** Ollama accepts pages served from `localhost` and `127.0.0.1` by default, so no Ollama changes are needed.
- **Published site (`https://florina787.github.io/Bea/`):** don't expect this to work.
  - Ollama refuses that origin unless `OLLAMA_ORIGINS` includes it.
  - Browsers may also block or prompt when a public website calls `localhost` (Chrome local-network access rules; Safari blocks the `http://` call from an `https://` page).
  - FEMORA does not change Ollama's settings, and these instructions don't ask you to.

## Try it locally

```bash
cd femora/web
npm ci
npm run dev
```

Then open <http://localhost:5173/app/settings> and use the Ollama settings above.
