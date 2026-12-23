import { useEffect, useState } from "react";
import type { PuppetRun } from "@agenters/shared";
import type { Api } from "../api";
import { attentionOf } from "./model";

/** How many things Puppetmaster is waiting on you for (plans, questions, reviews), kept live. */
export function usePuppetAttention(api: Api): number {
  const [runs, setRuns] = useState<PuppetRun[]>([]);
  useEffect(() => {
    void api.puppetRuns().then((r) => setRuns(r.runs), () => {});
    return api.subscribe((type, data) => {
      if (type !== "puppetmaster") return;
      const run = (data as { run: PuppetRun }).run;
      setRuns((list) => (list.some((r) => r.id === run.id) ? list.map((r) => (r.id === run.id ? run : r)) : [run, ...list]));
    });
  }, [api]);
  return attentionOf(runs).length;
}
