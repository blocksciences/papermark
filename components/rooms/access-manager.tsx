"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";

import { RoomAccessState } from "@/lib/rooms/access-types";
import {
  Control,
  resolveItemPermissions,
} from "@/lib/rooms/permission-resolution";
import { ManagedRoom } from "@/lib/rooms/types";

import { roomApi } from "./api";

const input = "rounded border border-gray-300 bg-white px-3 py-2 text-gray-950";
const button =
  "rounded border border-gray-400 px-3 py-2 hover:bg-gray-100 disabled:opacity-40";

export default function RoomAccessManager({
  room,
  onChanged,
}: {
  room: ManagedRoom;
  onChanged: () => Promise<void>;
}) {
  const [state, setState] = useState<RoomAccessState | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [linkId, setLinkId] = useState("");
  const [allowEnabled, setAllowEnabled] = useState(false);
  const [allowList, setAllowList] = useState("");
  const [groupName, setGroupName] = useState("");
  const [groupId, setGroupId] = useState("");
  const [permissions, setPermissions] = useState<Control[]>([]);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteGroup, setInviteGroup] = useState("");
  const [message, setMessage] = useState("");
  const [addViewer, setAddViewer] = useState("");
  const [strategy, setStrategy] = useState<
    RoomAccessState["defaultGroupPermissionStrategy"]
  >("INHERIT_FROM_PARENT");
  const [rootAccess, setRootAccess] =
    useState<RoomAccessState["defaultGroupRootItemAccess"]>("VIEW_ONLY");
  const base = "/" + room.id + "/access";
  const load = useCallback(
    async () =>
      setState(await roomApi<RoomAccessState>("/" + room.id + "/access")),
    [room.id],
  );
  useEffect(() => {
    void load().catch((e) => setError(e.message));
  }, [load, room.links.length]);
  useEffect(() => {
    if (!state) return;
    setLinkId((value) =>
      state.links.some((link) => link.id === value)
        ? value
        : (state.links[0]?.id ?? ""),
    );
    setGroupId((value) =>
      state.groups.some((group) => group.id === value)
        ? value
        : (state.groups[0]?.id ?? ""),
    );
    setStrategy(state.defaultGroupPermissionStrategy);
    setRootAccess(state.defaultGroupRootItemAccess);
  }, [state]);
  useEffect(() => {
    const link = state?.links.find((link) => link.id === linkId);
    setAllowEnabled(link?.enableAllowList ?? false);
    setAllowList(link?.allowList.join("\n") ?? "");
  }, [state, linkId]);
  useEffect(() => {
    setPermissions(
      state?.groups.find((group) => group.id === groupId)?.accessControls ?? [],
    );
  }, [state, groupId]);
  const effective = useMemo(
    () =>
      resolveItemPermissions(
        room.folders,
        room.documents,
        permissions,
        strategy,
        rootAccess,
      ),
    [room.folders, room.documents, permissions, strategy, rootAccess],
  );
  async function change(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
      setNotice("Saved.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Access update failed.");
    } finally {
      try {
        await load();
        await onChanged();
      } catch (e) {
        setError(
          e instanceof Error ? e.message : "Could not refresh access settings.",
        );
      }
      setBusy(false);
    }
  }
  function submit(event: FormEvent, action: () => Promise<unknown>) {
    event.preventDefault();
    void change(action);
  }
  const selected = state?.groups.find((group) => group.id === groupId);
  const eligibleViewers = [
    ...new Map(
      (state?.invitations ?? [])
        .filter((invite) => invite.status === "SENT")
        .map((invite) => [invite.viewer.id, invite.viewer]),
    ).values(),
  ];
  function permissionRow(
    itemId: string,
    itemType: Control["itemType"],
    label: string,
  ) {
    const explicit = permissions.find((row) => row.itemId === itemId);
    const actual = (itemType === "DATAROOM_FOLDER"
      ? effective.folders
      : effective.documents
    ).get(itemId) ?? { canView: false, canDownload: false };
    const value = explicit ?? actual;
    function update(field: "canView" | "canDownload", checked: boolean) {
      const row = {
        itemId,
        itemType,
        canView: value.canView,
        canDownload: value.canDownload,
        [field]: checked,
      };
      if (!row.canView) row.canDownload = false;
      if (field === "canDownload" && checked) row.canView = true;
      setPermissions((rows) => [
        ...rows.filter((entry) => entry.itemId !== itemId),
        row,
      ]);
    }
    return (
      <tr key={itemId} className="border-t">
        <td className="p-2">
          {label}
          <small className="block text-gray-600">
            {explicit ? "Explicit" : "Default"} · Effective:{" "}
            {actual.canView
              ? actual.canDownload
                ? "view and download"
                : "view only"
              : "hidden"}
          </small>
        </td>
        <td className="p-2">
          <input
            aria-label={"View " + label}
            type="checkbox"
            checked={value.canView}
            onChange={(event) => update("canView", event.target.checked)}
          />
        </td>
        <td className="p-2">
          <input
            aria-label={"Download " + label}
            type="checkbox"
            checked={value.canDownload}
            onChange={(event) => update("canDownload", event.target.checked)}
          />
        </td>
        <td className="p-2">
          <button
            type="button"
            className={button}
            onClick={() =>
              setPermissions((rows) =>
                rows.filter((row) => row.itemId !== itemId),
              )
            }
          >
            Use default
          </button>
        </td>
      </tr>
    );
  }
  return (
    <section
      className="space-y-5 rounded border p-5"
      aria-label="Room access control"
    >
      <h2 className="text-2xl font-semibold">Access control</h2>
      {error && (
        <p
          role="alert"
          className="rounded border border-red-300 p-3 text-red-800"
        >
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {!state ? (
        <p>Loading access settings…</p>
      ) : (
        <fieldset disabled={busy} className="space-y-6 disabled:opacity-70">
          <section className="space-y-3">
            <h3 className="text-xl font-semibold">Viewer groups</h3>
            <form
              className="flex flex-wrap gap-2"
              onSubmit={(event) =>
                submit(event, async () => {
                  await roomApi(base + "/groups", "POST", { name: groupName });
                  setGroupName("");
                })
              }
            >
              <input
                className={input}
                aria-label="Viewer group name"
                required
                maxLength={160}
                value={groupName}
                onChange={(event) => setGroupName(event.target.value)}
              />
              <button className={button}>Create viewer group</button>
            </form>
          </section>
          <section className="space-y-3">
            <h3 className="text-xl font-semibold">Invitations</h3>
            {!state.links.length ? (
              <p>Create a room link above before inviting viewers.</p>
            ) : (
              <>
                <label className="block">
                  Room link{" "}
                  <select
                    className={input}
                    aria-label="Access room link"
                    value={linkId}
                    onChange={(event) => setLinkId(event.target.value)}
                  >
                    {state.links.map((link) => (
                      <option key={link.id} value={link.id}>
                        {"/view/rooms/" + link.id}
                      </option>
                    ))}
                  </select>
                </label>
                <form
                  className="space-y-3"
                  onSubmit={(event) =>
                    submit(event, async () => {
                      await roomApi(base + "/invitations", "POST", {
                        linkId,
                        email: inviteEmail,
                        groupId: inviteGroup || null,
                        customMessage: message || undefined,
                      });
                      setInviteEmail("");
                      setMessage("");
                    })
                  }
                >
                  <div className="flex flex-wrap gap-3">
                    <label>
                      Email{" "}
                      <input
                        className={input}
                        type="email"
                        required
                        aria-label="Invitation email"
                        value={inviteEmail}
                        onChange={(event) => setInviteEmail(event.target.value)}
                      />
                    </label>
                    <label>
                      Group{" "}
                      <select
                        className={input}
                        aria-label="Invitation viewer group"
                        value={inviteGroup}
                        onChange={(event) => setInviteGroup(event.target.value)}
                      >
                        <option value="">No group</option>
                        {state.groups.map((group) => (
                          <option key={group.id} value={group.id}>
                            {group.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <label className="block">
                    Custom message (optional)
                    <textarea
                      className={input + " mt-2 block w-full"}
                      aria-label="Invitation custom message"
                      maxLength={2000}
                      value={message}
                      onChange={(event) => setMessage(event.target.value)}
                    />
                  </label>
                  <button className={button}>Send invitation</button>
                </form>
                <ul className="space-y-2">
                  {state.invitations
                    .filter((invite) => invite.linkId === linkId)
                    .map((invite) => (
                      <li
                        className="flex flex-wrap items-center gap-3 rounded border p-3"
                        key={invite.id}
                      >
                        <span>
                          {invite.viewer.email} · {invite.status}
                          {invite.groupId
                            ? " · " +
                              (state.groups.find(
                                (group) => group.id === invite.groupId,
                              )?.name ?? "Group")
                            : ""}
                        </span>
                        <button
                          className={button}
                          onClick={() =>
                            void change(() =>
                              roomApi(
                                base + "/invitations/" + invite.id,
                                "DELETE",
                              ),
                            )
                          }
                        >
                          Revoke invitation
                        </button>
                      </li>
                    ))}
                </ul>
                <p className="text-sm text-gray-600">
                  Each re-invite creates a new delivery record. Revoking removes
                  this viewer&apos;s invitations for the selected link and their
                  room-group memberships.
                </p>
              </>
            )}
          </section>
          {linkId && (
            <form
              className="space-y-3"
              onSubmit={(event) =>
                submit(event, () =>
                  roomApi(base + "/links/" + linkId, "PATCH", {
                    enableAllowList: allowEnabled,
                    allowList,
                  }),
                )
              }
            >
              <h3 className="text-xl font-semibold">Link allowlist</h3>
              <label>
                <input
                  type="checkbox"
                  checked={allowEnabled}
                  onChange={(event) => setAllowEnabled(event.target.checked)}
                />{" "}
                Enable allowlist
              </label>
              <label className="block">
                Allowed emails and @domains
                <textarea
                  className={input + " mt-2 block w-full"}
                  aria-label="Allowed emails and domains"
                  placeholder={"person@example.com\n@example.org"}
                  value={allowList}
                  onChange={(event) => setAllowList(event.target.value)}
                />
              </label>
              <p className="text-sm">
                Enabling requires at least one entry and turns on email
                verification. Disabling clears the saved entries. Revoked
                viewers remain denied.
              </p>
              <button className={button}>Save allowlist</button>
            </form>
          )}
          <form
            className="flex flex-wrap items-center gap-3"
            onSubmit={(event) =>
              submit(event, () =>
                roomApi(base + "/defaults", "PATCH", {
                  defaultGroupPermissionStrategy: strategy,
                  defaultGroupRootItemAccess: rootAccess,
                }),
              )
            }
          >
            <h3 className="w-full text-xl font-semibold">
              Group permission defaults
            </h3>
            <label>
              Items without an explicit row{" "}
              <select
                className={input}
                aria-label="Group permission strategy"
                value={strategy}
                onChange={(event) =>
                  setStrategy(event.target.value as typeof strategy)
                }
              >
                <option value="INHERIT_FROM_PARENT">Inherit parent</option>
                <option value="HIDDEN_BY_DEFAULT">Hidden by default</option>
                <option value="ASK_EVERY_TIME">
                  Require explicit permissions
                </option>
              </select>
            </label>
            <label>
              Root items{" "}
              <select
                className={input}
                aria-label="Group root access"
                value={rootAccess}
                onChange={(event) =>
                  setRootAccess(event.target.value as typeof rootAccess)
                }
              >
                <option value="VIEW_ONLY">View only</option>
                <option value="VIEW_AND_DOWNLOAD">View and download</option>
                <option value="HIDDEN">Hidden</option>
              </select>
            </label>
            <button className={button}>Save permission defaults</button>
          </form>
          {selected && (
            <section className="space-y-4">
              <h3 className="text-xl font-semibold">
                Members and item permissions
              </h3>
              <label>
                Viewer group{" "}
                <select
                  className={input}
                  aria-label="Permissions viewer group"
                  value={groupId}
                  onChange={(event) => setGroupId(event.target.value)}
                >
                  {state.groups.map((group) => (
                    <option key={group.id} value={group.id}>
                      {group.name}
                    </option>
                  ))}
                </select>
              </label>
              <ul>
                {selected.members.map((member) => (
                  <li
                    className="flex flex-wrap items-center gap-3 py-2"
                    key={member.viewerId}
                  >
                    {member.viewer.email}
                    <button
                      className={button}
                      onClick={() =>
                        void change(() =>
                          roomApi(
                            base +
                              "/groups/" +
                              groupId +
                              "/members/" +
                              member.viewerId,
                            "DELETE",
                          ),
                        )
                      }
                    >
                      Remove group member
                    </button>
                  </li>
                ))}
              </ul>
              <form
                className="flex flex-wrap gap-3"
                onSubmit={(event) =>
                  submit(event, () =>
                    roomApi(base + "/groups/" + groupId + "/members", "POST", {
                      viewerId: addViewer,
                    }),
                  )
                }
              >
                <select
                  className={input}
                  aria-label="Invited viewer to add"
                  required
                  value={addViewer}
                  onChange={(event) => setAddViewer(event.target.value)}
                >
                  <option value="">Choose an invited viewer</option>
                  {eligibleViewers
                    .filter(
                      (viewer) =>
                        !selected.members.some(
                          (member) => member.viewerId === viewer.id,
                        ),
                    )
                    .map((viewer) => (
                      <option key={viewer.id} value={viewer.id}>
                        {viewer.email}
                      </option>
                    ))}
                </select>
                <button className={button}>Add group member</button>
              </form>
              <form
                className="space-y-3"
                onSubmit={(event) =>
                  submit(event, () =>
                    roomApi(
                      base + "/groups/" + groupId + "/permissions",
                      "PUT",
                      { permissions },
                    ),
                  )
                }
              >
                <p>
                  An inaccessible folder hides its children. Explicit child
                  permissions can override inherited download settings, but
                  cannot make a child visible inside a hidden folder.
                </p>
                <div className="overflow-auto">
                  <table className="w-full text-left">
                    <thead>
                      <tr>
                        <th className="p-2">Item</th>
                        <th className="p-2">View</th>
                        <th className="p-2">Download</th>
                        <th className="p-2">Inheritance</th>
                      </tr>
                    </thead>
                    <tbody>
                      {room.folders.map((folder) =>
                        permissionRow(
                          folder.id,
                          "DATAROOM_FOLDER",
                          folder.path,
                        ),
                      )}
                      {room.documents.map((assignment) =>
                        permissionRow(
                          assignment.id,
                          "DATAROOM_DOCUMENT",
                          assignment.document.name,
                        ),
                      )}
                    </tbody>
                  </table>
                </div>
                <button className={button}>Save group permissions</button>
              </form>
            </section>
          )}
        </fieldset>
      )}
    </section>
  );
}
