import { useEffect, useState } from "react";
import type { Api, ScoutInfo, ScoutKitInfo } from "../api";
import type { Route } from "../routes";
import { useProjectName } from "../projectNames";
import { ScoutMark } from "../scouts/ScoutMark";
import { goScout } from "../scouts/routes";
import { useUnread } from "../useUnread";
import { AssistantRow } from "./AssistantRow";
import { RunningShells } from "../chat/Shells";

/** The Agenters tab: its own chat, your scouts, and activity. */
export function HubList({ api, route }: { api: Api; route: Route }) {
  const [scouts, setScouts] = useState<ScoutInfo[]>([]);
  const [kits, setKits] = useState<ScoutKitInfo[]>([]);
  const unread = useUnread(api);
  const projectName = useProjectName();
  useEffect(() => {
    api.scouts().then(setScouts, () => {});
    api.scoutKits().then((k) => setKits(k.kits), () => {});
  }, [api]);
  const kitOf = (id: string) => kits.find((k) => k.id === id);

  return (
    <div className="hub-list">
      <AssistantRow api={api} selected={route.name === "assistant"} />

      <div className="hub-section">
        <h3>Scouts</h3>
        <button className="ghost hub-add" onClick={goScout.home}>
          + New scout
        </button>
      </div>
      {scouts.length === 0 ? (
        <p className="muted small hub-empty">Read-only specialists for a project: its files, database, logs. None yet.</p>
      ) : (
        <ul className="sessions">
          {scouts.map((s) => (
            <li key={s.id}>
              <button className={`session-row hub-row ${route.name === "scout" && route.id === s.id ? "selected" : ""}`} onClick={() => goScout.view(s.id)}>
                <ScoutMark kit={kitOf(s.kit)} size={22} />
                <span className="hub-text">
                  <span className="name">{s.name}</span>
                  <small className="muted">
                    {kitOf(s.kit)?.name ?? s.kit} · {projectName(s.project)}
                  </small>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <RunningShells api={api} />

      <div className="hub-section">
        <h3>Activity</h3>
      </div>
      <ul className="sessions">
        <li>
          <button className={`session-row hub-row ${route.name === "activity" ? "selected" : ""}`} onClick={() => (location.hash = "/activity")}>
            <span className="hub-text">
              <span className="name">Repo news and beacons</span>
              <small className="muted">{unread ? `${unread} unread` : "All caught up"}</small>
            </span>
          </button>
        </li>
      </ul>
    </div>
  );
}
