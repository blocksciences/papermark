"use client";

import Link from "next/link";

import { FormEvent, useCallback, useEffect, useState } from "react";

import { ManagedRoom, RoomTree, TreeItem, roomItems } from "@/lib/rooms/types";

import RoomAccessManager from "./access-manager";
import RoomAnalyticsManager from "./analytics-manager";
import { roomApi } from "./api";
import RoomProtectionManager from "./protection-manager";
import RoomQuestionManager from "./question-manager";

const input = "rounded border border-gray-300 bg-white px-3 py-2 text-gray-950";
const button =
  "rounded border border-gray-400 px-3 py-2 hover:bg-gray-100 disabled:opacity-40";
type Team = { id: string; name: string; canCreate: boolean };

function Rename({
  name,
  label,
  save,
}: {
  name: string;
  label: string;
  save: (name: string) => Promise<void>;
}) {
  const [value, setValue] = useState(name);
  useEffect(() => setValue(name), [name]);
  return (
    <form
      className="flex flex-wrap gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void save(value);
      }}
    >
      <input
        className={input}
        aria-label={label}
        value={value}
        required
        maxLength={160}
        onChange={(event) => setValue(event.target.value)}
      />
      <button className={button} type="submit">
        Rename
      </button>
    </form>
  );
}

export default function RoomManager({ roomId }: { roomId?: string }) {
  const [teams, setTeams] = useState<Team[]>([]);
  const [teamId, setTeamId] = useState("");
  const [rooms, setRooms] = useState<{ id: string; name: string }[]>([]);
  const [room, setRoom] = useState<ManagedRoom | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [newName, setNewName] = useState("");
  const [folderName, setFolderName] = useState("");
  const [parentId, setParentId] = useState("");
  const [documentId, setDocumentId] = useState("");
  const [targetFolder, setTargetFolder] = useState("");
  const [expiry, setExpiry] = useState(() =>
    new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 16),
  );
  const [emailVerification, setEmailVerification] = useState(true);
  const [showArchived, setShowArchived] = useState(false);
  const refresh = useCallback(async () => {
    if (roomId) setRoom(await roomApi<ManagedRoom>("/" + roomId));
    else if (teamId)
      setRooms(
        await roomApi(
          "?teamId=" +
            encodeURIComponent(teamId) +
            (showArchived ? "&archived=true" : ""),
        ),
      );
  }, [roomId, teamId, showArchived]);
  useEffect(() => {
    if (roomId) return;
    let active = true;
    roomApi<Team[]>("/teams")
      .then((value) => {
        if (active) {
          setTeams(value);
          setTeamId(value[0]?.id ?? "");
        }
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [roomId]);
  useEffect(() => {
    void refresh().catch((e) => setError(e.message));
  }, [refresh]);
  async function change(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
      await refresh();
      setNotice("Saved.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed.");
    } finally {
      setBusy(false);
    }
  }
  const base = "/" + roomId;
  function submit(event: FormEvent, action: () => Promise<unknown>) {
    event.preventDefault();
    void change(action);
  }
  function folderOptions() {
    return room?.folders.map((folder) => (
      <option key={folder.id} value={folder.id}>
        {folder.path}
      </option>
    ));
  }
  async function reorder(
    parent: string | null,
    items: TreeItem[],
    index: number,
    direction: number,
  ) {
    const ordered = items.map(({ id, type }) => ({ id, type }));
    [ordered[index], ordered[index + direction]] = [
      ordered[index + direction],
      ordered[index],
    ];
    await change(() =>
      roomApi(base + "/order", "PUT", { folderId: parent, items: ordered }),
    );
  }
  function renderTree(
    tree: RoomTree,
    parent: string | null = null,
  ): React.ReactNode {
    const items = roomItems(tree, parent);
    return (
      <ul className="space-y-3 border-l border-gray-200 pl-4">
        {items.map((item, index) => {
          const folder =
            item.type === "folder"
              ? tree.folders.find((f) => f.id === item.id)
              : null;
          const assignment =
            item.type === "document"
              ? tree.documents.find((d) => d.id === item.id)
              : null;
          return (
            <li className="space-y-2" key={item.type + item.id}>
              <div className="flex flex-wrap items-center gap-2">
                {folder ? (
                  <>
                    <strong>Folder: {folder.name}</strong>
                    <Rename
                      name={folder.name}
                      label={"Rename folder " + folder.name}
                      save={async (name) => {
                        await change(() =>
                          roomApi(base + "/folders/" + folder.id, "PATCH", {
                            name,
                          }),
                        );
                      }}
                    />
                    <button
                      className={button}
                      disabled={busy}
                      onClick={() =>
                        void change(() =>
                          roomApi(base + "/folders/" + folder.id, "DELETE"),
                        )
                      }
                    >
                      Delete folder
                    </button>
                  </>
                ) : assignment ? (
                  <>
                    <span>
                      {assignment.document.name}{" "}
                      <small>({assignment.document.type ?? "file"})</small>
                    </span>
                    <label>
                      Move to{" "}
                      <select
                        aria-label={"Move " + assignment.document.name}
                        className={input}
                        value={assignment.folderId ?? ""}
                        disabled={busy}
                        onChange={(event) =>
                          void change(() =>
                            roomApi(
                              base + "/documents/" + assignment.id,
                              "PATCH",
                              { folderId: event.target.value || null },
                            ),
                          )
                        }
                      >
                        <option value="">Room root</option>
                        {folderOptions()}
                      </select>
                    </label>
                    <button
                      className={button}
                      disabled={busy}
                      onClick={() =>
                        void change(() =>
                          roomApi(
                            base + "/documents/" + assignment.id,
                            "DELETE",
                          ),
                        )
                      }
                    >
                      Remove from room
                    </button>
                  </>
                ) : null}
                <button
                  className={button}
                  aria-label={
                    "Move " +
                    (folder?.name ?? assignment?.document.name) +
                    " up"
                  }
                  disabled={busy || index === 0}
                  onClick={() => void reorder(parent, items, index, -1)}
                >
                  Up
                </button>
                <button
                  className={button}
                  aria-label={
                    "Move " +
                    (folder?.name ?? assignment?.document.name) +
                    " down"
                  }
                  disabled={busy || index === items.length - 1}
                  onClick={() => void reorder(parent, items, index, 1)}
                >
                  Down
                </button>
              </div>
              {folder && renderTree(tree, folder.id)}
            </li>
          );
        })}
        {!items.length && <li className="text-gray-500">Empty</li>}
      </ul>
    );
  }
  return (
    <main className="mx-auto min-h-screen max-w-6xl space-y-7 bg-white px-6 py-10 text-gray-950">
      <nav className="flex gap-5">
        <Link href="/rooms">Data Room</Link>
        <a href="/login">Account</a>
      </nav>
      <h1 className="text-3xl font-semibold">
        {roomId ? (room?.name ?? "Room") : "Rooms"}
      </h1>
      {error && (
        <p
          role="alert"
          className="rounded border border-red-300 p-3 text-red-800"
        >
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <fieldset disabled={busy} className="space-y-7 disabled:opacity-70">
        {!roomId ? (
          <>
            <label className="flex flex-wrap items-center gap-3">
              Team{" "}
              <select
                className={input}
                value={teamId}
                onChange={(event) => setTeamId(event.target.value)}
              >
                {teams.map((team) => (
                  <option key={team.id} value={team.id}>
                    {team.name}
                  </option>
                ))}
              </select>
            </label>
            {!teams.length && !error && (
              <p>
                No active teams. Join or create a team through your account
                first.
              </p>
            )}
            {teams.find((team) => team.id === teamId)?.canCreate && (
              <form
                className="flex flex-wrap gap-3"
                onSubmit={(event) =>
                  submit(event, async () => {
                    await roomApi("", "POST", { teamId, name: newName });
                    setNewName("");
                  })
                }
              >
                <input
                  className={input}
                  aria-label="Room name"
                  placeholder="Room name"
                  required
                  maxLength={160}
                  value={newName}
                  onChange={(event) => setNewName(event.target.value)}
                />
                <button className={button}>Create room</button>
              </form>
            )}
            <label className="block">
              <input
                type="checkbox"
                checked={showArchived}
                onChange={(event) => setShowArchived(event.target.checked)}
              />{" "}
              Show archived rooms
            </label>
            <ul className="space-y-4">
              {rooms.map((item) => (
                <li key={item.id} className="space-y-2 rounded border p-4">
                  <Link
                    className="text-lg underline"
                    href={"/rooms/" + item.id}
                  >
                    {item.name}
                  </Link>
                  <Rename
                    name={item.name}
                    label={"Rename room " + item.name}
                    save={async (name) => {
                      await change(() =>
                        roomApi("/" + item.id, "PATCH", { name }),
                      );
                    }}
                  />
                </li>
              ))}
            </ul>
          </>
        ) : room ? (
          <>
            <Rename
              name={room.name}
              label="Room name"
              save={async (name) => {
                await change(() => roomApi(base, "PATCH", { name }));
              }}
            />
            <section className="space-y-3">
              <h2 className="text-xl font-semibold">Folders and documents</h2>
              <p>
                Folders and documents share an order within each folder. Delete
                empty folders after removing their documents and child folders.
                Removing a document from a room keeps the original document.
              </p>
              {renderTree(room)}
            </section>
            <form
              className="flex flex-wrap items-center gap-3"
              onSubmit={(event) =>
                submit(event, async () => {
                  await roomApi(base + "/folders", "POST", {
                    name: folderName,
                    parentId: parentId || null,
                  });
                  setFolderName("");
                })
              }
            >
              <input
                className={input}
                aria-label="Folder name"
                placeholder="Folder name"
                required
                maxLength={160}
                value={folderName}
                onChange={(event) => setFolderName(event.target.value)}
              />
              <label>
                Inside{" "}
                <select
                  className={input}
                  aria-label="Parent folder"
                  value={parentId}
                  onChange={(event) => setParentId(event.target.value)}
                >
                  <option value="">Room root</option>
                  {folderOptions()}
                </select>
              </label>
              <button className={button}>Create folder</button>
            </form>
            <form
              className="flex flex-wrap items-center gap-3"
              onSubmit={(event) =>
                submit(event, () =>
                  roomApi(base + "/documents", "POST", {
                    documentId,
                    folderId: targetFolder || null,
                  }),
                )
              }
            >
              <label>
                Document{" "}
                <select
                  className={input}
                  aria-label="Team document"
                  required
                  value={documentId}
                  onChange={(event) => setDocumentId(event.target.value)}
                >
                  <option value="">Choose a team document</option>
                  {room.availableDocuments
                    .filter(
                      (doc) =>
                        !room.documents.some(
                          (assigned) => assigned.document.id === doc.id,
                        ),
                    )
                    .map((doc) => (
                      <option key={doc.id} value={doc.id}>
                        {doc.name}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                Inside{" "}
                <select
                  className={input}
                  aria-label="Document folder"
                  value={targetFolder}
                  onChange={(event) => setTargetFolder(event.target.value)}
                >
                  <option value="">Room root</option>
                  {folderOptions()}
                </select>
              </label>
              <button className={button}>Add document</button>
            </form>
            <section className="space-y-3">
              <h2 className="text-xl font-semibold">Room links</h2>
              <form
                className="flex flex-wrap items-center gap-3"
                onSubmit={(event) =>
                  submit(event, () =>
                    roomApi(base + "/links", "POST", {
                      expiresAt: new Date(expiry + "Z").toISOString(),
                      emailAuthenticated: emailVerification,
                    }),
                  )
                }
              >
                <label>
                  Expiry (UTC){" "}
                  <input
                    className={input}
                    type="datetime-local"
                    required
                    value={expiry}
                    onChange={(event) => setExpiry(event.target.value)}
                  />
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={emailVerification}
                    onChange={(event) =>
                      setEmailVerification(event.target.checked)
                    }
                  />{" "}
                  Verify visitor email
                </label>
                <button className={button}>Create room link</button>
              </form>
              <ul className="space-y-2">
                {room.links.map((link) => (
                  <li
                    className="flex flex-wrap gap-3 rounded border p-3"
                    key={link.id}
                  >
                    <a
                      className="break-all underline"
                      href={"/view/rooms/" + link.id}
                    >
                      {"/view/rooms/" + link.id}
                    </a>
                    <span>
                      Expires{" "}
                      {link.expiresAt
                        ? new Date(link.expiresAt).toISOString()
                        : "never"}{" "}
                      · Email verification{" "}
                      {link.emailAuthenticated ? "on" : "off"}
                    </span>
                    {link.isArchived && <span>Link archived</span>}
                    <button
                      className={button}
                      onClick={() =>
                        void change(() =>
                          roomApi(base + "/links/" + link.id, "PATCH", {
                            expiresAt: new Date(
                              Date.now() - 60000,
                            ).toISOString(),
                          }),
                        )
                      }
                    >
                      Expire link now
                    </button>
                  </li>
                ))}
              </ul>
            </section>
            <RoomAccessManager room={room} onChanged={refresh} />
            <RoomAnalyticsManager roomId={room.id} />
            <RoomQuestionManager room={room} />
            {room.canArchive && (
              <section className="space-y-3 rounded border p-5">
                <h2 className="text-2xl font-semibold">Room availability</h2>
                <p>
                  {room.archivedAt
                    ? "This room is archived. Its visitor links are unavailable."
                    : "This room is active."}
                </p>
                <button
                  className={button}
                  onClick={() =>
                    void change(() =>
                      roomApi(base + "/archive", "PATCH", {
                        archived: !room.archivedAt,
                      }),
                    )
                  }
                >
                  {room.archivedAt ? "Restore room" : "Archive room"}
                </button>
              </section>
            )}
            <RoomProtectionManager
              key={room.links.map((link) => link.id).join(",")}
              roomId={room.id}
            />
          </>
        ) : (
          <p>Loading room…</p>
        )}
      </fieldset>
    </main>
  );
}
