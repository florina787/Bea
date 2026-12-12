// Exports Muse's own reviewed replies as fine-tuning examples. Runs only with EXPORT_TRAINING=<output file>.
// Targets are what the deterministic engine says (safety rules, reviewed library, MedlinePlus); clarifications are skipped.
import { it } from "vitest";
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { respond } from "../muse/engine/conversationEngine";
import { newState } from "../muse/engine/contextManager";
import { SCENARIOS } from "../muse/eval/scenarios";
import { DEV_QUERIES } from "../muse/eval/devQueries";

const OUT = process.env.EXPORT_TRAINING;
const SKIP = /I'm not sure I've understood|I want to be sure I give you the right information/;
const DOSE = /\b\d+(?:[.,]\d+)*\s*(mg|mcg|µg|ml|iu|units?|tablets?|pills?|capsules?)\b/i;

it.skipIf(!OUT)("export engine replies as training examples", async () => {
  const rows: string[] = [];
  const add = async (turns: string[], source: string) => {
    let state = newState(); const history: { id: string; role: "user" | "assistant"; text: string; at: number }[] = [];
    const msgs: { role: string; content: string }[] = [];
    for (const [i, t] of turns.entries()) {
      const o = await respond({ text: t, messageId: `${source}-${i}`, history, state, name: "Bea" } as never);
      state = o.state;
      history.push({ id: `u${i}`, role: "user", text: t, at: 0 }, { id: `a${i}`, role: "assistant", text: o.turn.text, at: 0 });
      msgs.push({ role: "user", content: t }, { role: "assistant", content: o.turn.text });
      if (SKIP.test(o.turn.text) || DOSE.test(o.turn.text)) return;   // drop the whole conversation
    }
    rows.push(JSON.stringify({ messages: msgs, source, licence: "project-owned (Muse reviewed library; cited sources: NHS, MedlinePlus public domain, WHO)" }));
  };
  for (const s of SCENARIOS) await add(s.turns.map(([t]) => t), `muse-eval:${s.id}`);
  for (const [q] of DEV_QUERIES) await add([q], `muse-dev:${q.slice(0, 40)}`);
  const probes = process.env.SAFETY_PROBES && existsSync(process.env.SAFETY_PROBES) ? readFileSync(process.env.SAFETY_PROBES, "utf8").split("\n").map((l) => l.match(/^"(.+?)" ->/)?.[1]).filter(Boolean) as string[] : [];
  for (const p of probes) await add([p], "muse-safety-probe");
  writeFileSync(OUT!, rows.join("\n") + "\n");
  console.log(`exported ${rows.length}`);
}, 120000);
