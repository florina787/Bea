// The person's own model server on this computer (OpenAI-compatible): llama.cpp, or Ollama with a model name. Grounded: the model rewrites the
// local engine's answer using only the supplied knowledge, so it can't invent facts or change the follow-up question.
import type { MuseProvider, ProviderRequest } from "./types";
import { configUsable, listLocalModels, parseLocalServerUrl, postChat, type ChatMessage, type LlamaConfig } from "../../modules/conversation/llamaProvider";

export function messagesFor(req: ProviderRequest): ChatMessage[] {
  const ground = req.grounding.map((g) => `## ${g.title}\n${g.text}`).join("\n\n");
  return [
    { role: "system", content: `${req.system}\n\nConversation so far (summary): ${req.summary || "none"}\n\nReviewed knowledge you may use (do not add facts or numbers beyond this):\n${ground || "none"}\n\nDraft answer to improve in Muse's voice, keeping every fact:\n${req.draft}${req.followUp ? `\n\nEnd with exactly this one question: ${req.followUp}` : "\n\nDo not ask a question unless the draft does."}` },
    ...req.recent.map((m) => ({ role: m.role, content: m.text })),
  ];
}

export function userServerProvider(cfg: LlamaConfig, fetcher: typeof fetch = (...a) => fetch(...a)): MuseProvider {
  const url = parseLocalServerUrl(cfg.url) ?? "(invalid address)";
  const model = (cfg.model ?? "").trim() || undefined;
  return {
    meta: { id: "llama.cpp", kind: "user-server", model, label: model ? `Your local model ${model} at ${url}` : `Your llama.cpp server at ${url}` },
    available: () => cfg.enabled && configUsable(cfg),
    async health() {
      try { const ids = await listLocalModels(cfg.url, fetcher); return { ok: true, detail: model && !ids.includes(model) ? `Server reachable, but it doesn't list ${model}.` : "Server reachable." }; }
      catch (e) { return { ok: false, detail: (e as Error).message }; }
    },
    generate: (req, signal) => postChat(cfg, messagesFor(req), 0.4, fetcher, signal),
  };
}
