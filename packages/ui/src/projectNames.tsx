/**
 * Names you've given projects (Agenters only: the folder isn't renamed). Every project label reads them
 * through useProjectName, so a rename shows everywhere at once.
 */
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { baseName } from "@agenters/shared";
import type { Api } from "./api";

const Ctx = createContext<Record<string, string>>({});

export function ProjectNamesProvider({ api, children }: { api: Api; children: ReactNode }) {
  const [names, setNames] = useState<Record<string, string>>({});
  useEffect(() => {
    api.projectNames().then(setNames, () => {});
    return api.subscribe((type, data) => type === "projects" && setNames((data as { names: Record<string, string> }).names ?? {}));
  }, [api]);
  return <Ctx.Provider value={names}>{children}</Ctx.Provider>;
}

/** A project's label: the name you gave it, else its folder's name. */
export function useProjectName(): (dir: string | null | undefined) => string {
  const names = useContext(Ctx);
  return useCallback((dir) => (dir ? (names[dir] ?? baseName(dir)) : ""), [names]);
}
