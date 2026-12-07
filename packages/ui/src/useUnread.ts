import { useEffect, useState } from "react";
import type { Api } from "./api";

/** Unread activity: news from connected repos plus beacons. */
export function useUnread(api: Api): number {
  const [remote, setRemote] = useState(0);
  const [beacons, setBeacons] = useState(0);
  useEffect(() => {
    api.connections().then((r) => setRemote(r.unread), () => {});
    api.beacons().then((r) => setBeacons(r.unread), () => {});
    return api.subscribe((type, data) => {
      if (type === "remote" || type === "remote.read") setRemote((data as { unread: number }).unread);
      if (type === "beacons" || type === "beacon") setBeacons((data as { unread: number }).unread);
    });
  }, [api]);
  return remote + beacons;
}
