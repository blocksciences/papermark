"use client";
import { FormEvent, useCallback, useEffect, useState } from "react";

import type { RoomAnalytics } from "@/lib/rooms/analytics";
import { PAGE_ANALYTICS_UNAVAILABLE } from "@/lib/rooms/collaboration-types";

import { roomApi } from "./api";

const input = "rounded border border-gray-300 px-3 py-2";
export default function RoomAnalyticsManager({ roomId }: { roomId: string }) {
  const [data, setData] = useState<RoomAnalytics | null>(null),
    [error, setError] = useState(""),
    [query, setQuery] = useState("");
  const [from, setFrom] = useState(""),
    [to, setTo] = useState(""),
    [group, setGroup] = useState(""),
    [mode, setMode] = useState("recorded"),
    [history, setHistory] = useState(false);
  const load = useCallback(async () => {
    try {
      setData(
        await roomApi<RoomAnalytics>("/" + roomId + "/analytics" + query),
      );
      setError("");
    } catch (e) {
      setData(null);
      setError(e instanceof Error ? e.message : "Analytics unavailable.");
    }
  }, [roomId, query]);
  useEffect(() => {
    void load();
  }, [load]);
  function submit(e: FormEvent) {
    e.preventDefault();
    const params = new URLSearchParams({
      groupMode: mode,
      history: String(history),
    });
    if (from) params.set("from", new Date(from).toISOString());
    if (to) params.set("to", new Date(to).toISOString());
    if (group) params.set("groupId", group);
    const value = "?" + params.toString();
    if (value === query) void load();
    else setQuery(value);
  }
  const names = (groups: { name: string }[]) =>
    groups.map((g) => g.name).join(", ") || "None recorded";
  return (
    <section
      aria-label="Room analytics"
      className="space-y-5 rounded border p-5"
    >
      <h2 className="text-2xl font-semibold">Room analytics</h2>
      <p>{PAGE_ANALYTICS_UNAVAILABLE}</p>
      {error && (
        <p role="alert" className="text-red-800">
          {error}
        </p>
      )}
      <form className="flex flex-wrap items-end gap-3" onSubmit={submit}>
        <label>
          From
          <input
            className={input + " block"}
            aria-label="Analytics from"
            type="datetime-local"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </label>
        <label>
          Until (exclusive)
          <input
            className={input + " block"}
            aria-label="Analytics until"
            type="datetime-local"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
        </label>
        <label>
          Group filter
          <select
            className={input + " block"}
            value={group}
            onChange={(e) => setGroup(e.target.value)}
          >
            <option value="">All viewers</option>
            {data?.groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Group meaning
          <select
            className={input + " block"}
            value={mode}
            onChange={(e) => setMode(e.target.value)}
          >
            <option value="recorded">Group recorded at visit time</option>
            <option value="current">Current explicit group membership</option>
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={history}
            onChange={(e) => setHistory(e.target.checked)}
          />{" "}
          Query archived room history
        </label>
        <button className={input}>Apply analytics filters</button>
      </form>
      {data && (
        <>
          <p>
            {data.activitySuppressed
              ? "This room is archived. Current activity is suppressed; select history to query its audit trail."
              : data.archivedAt
                ? "Historical audit trail for an archived room."
                : "Activity from the room audit trail."}{" "}
            {data.sourceRowCount} source rows.
          </p>
          <p>
            {data.protectedDownloadCoverage.note} First available audited
            protected download in this room:{" "}
            {data.protectedDownloadCoverage.firstAvailableRecord
              ? new Date(
                  data.protectedDownloadCoverage.firstAvailableRecord,
                ).toLocaleString()
              : "none yet"}
            .
          </p>
          <div className="overflow-auto">
            <table className="w-full text-left" aria-label="Visitor analytics">
              <thead>
                <tr>
                  {[
                    "Visitor",
                    "Verified visit",
                    "Group recorded at visit time",
                    "Current explicit group membership",
                    "First seen",
                    "Last seen",
                    "Room entries",
                    "Documents viewed (distinct / total)",
                    "Downloads",
                    "Agreement status",
                  ].map((h) => (
                    <th className="p-2" key={h}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.visitors.map((v) => (
                  <tr className="border-t" key={v.key}>
                    <td className="p-2">
                      {v.email ?? "Unidentified visitor"}
                      {v.name && <small className="block">{v.name}</small>}
                    </td>
                    <td>{v.hasVerifiedVisit ? "Yes" : "No"}</td>
                    <td>{names(v.recordedGroups)}</td>
                    <td>{names(v.currentGroups)}</td>
                    <td>{new Date(v.firstSeen).toLocaleString()}</td>
                    <td>{new Date(v.lastSeen).toLocaleString()}</td>
                    <td>{v.roomEntries}</td>
                    <td>
                      {v.distinctDocumentIds.length} / {v.documentViews}
                    </td>
                    <td>{v.downloads}</td>
                    <td>
                      {v.agreements
                        .filter((a) => a.status !== "not required")
                        .map((a) => a.status)
                        .join(", ") || "Not required"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!data.visitors.length && (
              <p>No visitor activity in this result.</p>
            )}
          </div>
          <div className="overflow-auto">
            <table className="w-full text-left" aria-label="Document analytics">
              <thead>
                <tr>
                  {[
                    "Document",
                    "Views",
                    "Unique viewers",
                    "Downloads",
                    "Last viewed",
                  ].map((h) => (
                    <th className="p-2" key={h}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.documents.map((d) => (
                  <tr className="border-t" key={d.id}>
                    <td className="p-2">{d.name}</td>
                    <td>{d.views}</td>
                    <td>{d.uniqueViewers}</td>
                    <td>{d.downloads}</td>
                    <td>
                      {d.lastViewed
                        ? new Date(d.lastViewed).toLocaleString()
                        : "No document-open row"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <section aria-label="Visitor session timelines" className="space-y-3">
            <h3 className="text-xl font-semibold">Visitor sessions</h3>
            {data.visitors.map((v) => (
              <details className="rounded border p-3" key={v.key}>
                <summary>
                  {v.email ?? "Unidentified visitor"} — session timeline
                </summary>
                {data.sessions
                  .filter((s) => s.visitorKey === v.key)
                  .map((s) => (
                    <section key={s.id} className="mt-3 border-l pl-4">
                      <h4>Session {s.id}</h4>
                      {!s.entryIncluded && (
                        <p>
                          Room-entry row is outside this result or unavailable.
                        </p>
                      )}
                      <ol>
                        {s.events.map((event) => (
                          <li key={event.id}>
                            {new Date(event.time).toLocaleString()} ·{" "}
                            {event.kind}
                            {event.documentName && " · " + event.documentName}
                            {event.downloadedAt &&
                              " · Download recorded " +
                                new Date(event.downloadedAt).toLocaleString()}
                          </li>
                        ))}
                      </ol>
                    </section>
                  ))}
              </details>
            ))}
          </section>
          <details>
            <summary>How these numbers are counted</summary>
            {Object.values(data.rules).map((rule) => (
              <p key={rule}>{rule}</p>
            ))}
          </details>
        </>
      )}
    </section>
  );
}
