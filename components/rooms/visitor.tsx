"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";

import { RoomDocument, SharedRoom, roomItems } from "@/lib/rooms/types";

import { roomApi } from "./api";
import RoomCommunity from "./community";

type ViewResult = {
  type?: string;
  message?: string;
  file?: string;
  fileType?: string;
  sheetData?: unknown;
  resetVerification?: boolean;
};
const input = "rounded border border-gray-300 bg-white px-3 py-2 text-gray-950";
const button =
  "rounded border border-gray-400 px-3 py-2 hover:bg-gray-100 disabled:opacity-40";

export default function RoomVisitor({ linkId }: { linkId: string }) {
  const [room, setRoom] = useState<SharedRoom | null>(null);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [awaitingCode, setAwaitingCode] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [signerName, setSignerName] = useState("");
  const [opened, setOpened] = useState<{
    name: string;
    result: ViewResult;
    canDownload?: boolean;
    assignmentId: string;
  } | null>(null);
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const viewerRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (opened) {
      viewerRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    }
  }, [opened]);
  const load = useCallback(async () => {
    const value = await roomApi<SharedRoom>(
      "/shared/" + encodeURIComponent(linkId),
    );
    setRoom(value);
    if (value.agreementRequired || value.verificationRequired) setOpened(null);
    if (value.email) setEmail(value.email);
  }, [linkId]);
  useEffect(() => {
    void load().catch((e) => setError(e.message));
  }, [load]);
  async function record(body: Record<string, unknown>) {
    const response = await fetch("/api/views-dataroom", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        linkId,
        dataroomId: room?.dataroomId,
        linkType: "DATAROOM_LINK",
        email,
        ...body,
      }),
    });
    const value: ViewResult = await response.json();
    if (!response.ok) {
      if (value.resetVerification) {
        setAwaitingCode(false);
        setCode("");
      }
      throw new Error(value.message ?? "Unable to open this room.");
    }
    return value;
  }
  async function verify(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const value = await record({
        viewType: "DATAROOM_VIEW",
        ...(awaitingCode && { code }),
      });
      if (value.type === "email-verification") setAwaitingCode(true);
      else {
        setCode("");
        await load();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to verify access.");
    } finally {
      setBusy(false);
    }
  }
  async function open(assignment: RoomDocument) {
    if (busy) return;
    setBusy(true);
    setError("");
    setOpened(null);
    try {
      const version = assignment.document.versions[0];
      if (!version) throw new Error("This document is still being prepared.");
      const value = await record({
        viewType: "DOCUMENT_VIEW",
        documentId: assignment.document.id,
        documentVersionId: version.id,
        documentName: assignment.document.name,
        dataroomViewId: room?.viewId,
        hasPages: false,
      });
      if (value.type === "email-verification") {
        setAwaitingCode(true);
        await load();
        return;
      }
      setOpened({
        name: assignment.document.name,
        result: value,
        canDownload: assignment.canDownload,
        assignmentId: assignment.id,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to open document.");
      // Expiry, revoked sessions, and changed link protections are rechecked server-side.
      try {
        await load();
      } catch {
        setRoom(null);
      }
    } finally {
      setBusy(false);
    }
  }
  async function download(assignment: RoomDocument) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/links/download/dataroom-document", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ linkId, documentId: assignment.document.id }),
      });
      const value = await response.json();
      if (!response.ok || !value.downloadUrl)
        throw new Error(value.error ?? "Download refused.");
      const url = new URL(value.downloadUrl, window.location.origin);
      if (!["http:", "https:"].includes(url.protocol))
        throw new Error("Invalid download URL.");
      const anchor = document.createElement("a");
      anchor.href = url.toString();
      anchor.download = value.fileName ?? assignment.document.name;
      anchor.rel = "noreferrer";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Download failed.");
      try {
        await load();
      } catch {
        setRoom(null);
      }
    } finally {
      setBusy(false);
    }
  }
  function folderItemCount(folderId: string): number {
    if (!room?.folders || !room.documents) return 0;
    const childFolders = room.folders.filter((f) => f.parentId === folderId);
    const docs = room.documents.filter((d) => d.folderId === folderId).length;
    return (
      docs +
      childFolders.reduce((sum, f) => sum + 1 + folderItemCount(f.id), 0)
    );
  }
  function folderChain(folderId: string | null) {
    const chain: { id: string; name: string }[] = [];
    let cursor = folderId;
    while (cursor && room?.folders) {
      const folder = room.folders.find((f) => f.id === cursor);
      if (!folder) break;
      chain.unshift({ id: folder.id, name: folder.name });
      cursor = folder.parentId;
    }
    return chain;
  }
  function renderSidebarFolders(parentId: string | null, depth: number) {
    if (!room?.folders || !room.documents) return null;
    const tree = { folders: room.folders, documents: room.documents };
    const folders = roomItems(tree, parentId).filter(
      (item) => item.type === "folder",
    );
    if (!folders.length) return null;
    return (
      <ul className={depth > 0 ? "mt-1 space-y-1 pl-4" : "space-y-1"}>
        {folders.map((item) => {
          const folder = tree.folders.find((f) => f.id === item.id)!;
          const active = currentFolderId === folder.id;
          return (
            <li key={folder.id}>
              <button
                className={
                  "flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm " +
                  (active
                    ? "font-medium text-white"
                    : "text-gray-700 hover:bg-gray-50")
                }
                style={
                  active ? { backgroundColor: brandColor } : undefined
                }
                onClick={() => setCurrentFolderId(folder.id)}
              >
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  className="h-4 w-4 shrink-0 text-gray-500"
                  aria-hidden="true"
                >
                  <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                </svg>
                <span className="truncate">{folder.name}</span>
              </button>
              {renderSidebarFolders(folder.id, depth + 1)}
            </li>
          );
        })}
      </ul>
    );
  }
  function renderBrowser() {
    if (!room?.folders || !room.documents) return null;
    const tree = { folders: room.folders, documents: room.documents };
    const items = roomItems(tree, currentFolderId);
    const chain = folderChain(currentFolderId);
    return (
      <div className="flex flex-col gap-6 md:flex-row">
        <nav
          aria-label="Room folders"
          className="h-fit w-full shrink-0 rounded-xl border border-gray-200 bg-white p-2 shadow-sm md:w-60"
        >
          <button
            className={
              "mb-1 flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm " +
              (currentFolderId === null
                ? "font-medium text-white"
                : "text-gray-700 hover:bg-gray-50")
            }
            style={
              currentFolderId === null
                ? { backgroundColor: brandColor }
                : undefined
            }
            onClick={() => setCurrentFolderId(null)}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              className="h-4 w-4 shrink-0 text-gray-500"
              aria-hidden="true"
            >
              <path d="M3 10.5 12 3l9 7.5V20a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 20z" />
            </svg>
            Home
          </button>
          {renderSidebarFolders(null, 0)}
        </nav>
        <section aria-label="Folder contents" className="min-w-0 flex-1">
          <p className="mb-4 flex flex-wrap items-center gap-1 text-sm text-gray-500">
            <button
              className="hover:text-gray-900"
              onClick={() => setCurrentFolderId(null)}
            >
              Home
            </button>
            {chain.map((crumb) => (
              <span key={crumb.id} className="flex items-center gap-1">
                <span aria-hidden="true">›</span>
                <button
                  className="hover:text-gray-900"
                  onClick={() => setCurrentFolderId(crumb.id)}
                >
                  {crumb.name}
                </button>
              </span>
            ))}
          </p>
          <p className="mb-3 text-xs text-gray-400">
            Select a document to read it — it opens in the viewer at the
            bottom of this page.
          </p>
          <div className="space-y-3">
            {items.map((item) => {
              const folder = tree.folders.find(
                (f) => item.type === "folder" && f.id === item.id,
              );
              const assignment = tree.documents.find(
                (d) => item.type === "document" && d.id === item.id,
              );
              if (folder) {
                const count = folderItemCount(folder.id);
                return (
                  <button
                    key={"folder" + folder.id}
                    className="flex w-full items-center gap-4 rounded-xl border border-gray-200 bg-white px-5 py-4 text-left shadow-sm transition hover:border-gray-300 hover:shadow"
                    onClick={() => setCurrentFolderId(folder.id)}
                  >
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      className="h-9 w-9 shrink-0 text-gray-400"
                      aria-hidden="true"
                    >
                      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                    </svg>
                    <span>
                      <span className="block font-medium text-gray-950">
                        {folder.name}
                      </span>
                      <span className="block text-sm text-gray-500">
                        {count} {count === 1 ? "item" : "items"}
                      </span>
                    </span>
                  </button>
                );
              }
              if (assignment) {
                const typeLabel = (
                  assignment.document.type ?? "file"
                ).toUpperCase();
                return (
                  <div
                    key={"doc" + assignment.id}
                    className="flex w-full items-center gap-4 rounded-xl border border-gray-200 bg-white px-5 py-4 shadow-sm transition hover:border-gray-300 hover:shadow"
                  >
                    <button
                      className="flex min-w-0 flex-1 items-center gap-4 text-left disabled:opacity-40"
                      disabled={busy}
                      onClick={() => void open(assignment)}
                    >
                      <span
                        className="flex h-10 w-9 shrink-0 items-center justify-center rounded text-[10px] font-bold tracking-wide text-white"
                        style={{ backgroundColor: brandColor }}
                      >
                        {typeLabel.slice(0, 4)}
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-gray-950">
                          {assignment.document.name}
                        </span>
                        <span className="block text-sm text-gray-500">
                          {typeLabel} document
                        </span>
                      </span>
                    </button>
                    {assignment.canDownload === true && (
                      <button
                        className="shrink-0 rounded px-3 py-2 text-sm font-medium text-white transition hover:opacity-90 disabled:opacity-40"
                        style={{ backgroundColor: brandColor }}
                        disabled={busy}
                        aria-label={"Download " + assignment.document.name}
                        onClick={() => void download(assignment)}
                      >
                        Download
                      </button>
                    )}
                  </div>
                );
              }
              return null;
            })}
            {!items.length && (
              <p className="rounded-xl border border-dashed border-gray-300 px-5 py-8 text-center text-sm text-gray-500">
                This folder is empty.
              </p>
            )}
          </div>
        </section>
      </div>
    );
  }
  const brand = room?.brand ?? null;
  const showBanner =
    !!brand?.banner && brand.banner !== "no-banner";
  const showLogo = !!brand?.logo && !brand.hideLogo;
  const brandColor = brand?.brandColor ?? "#0e1117";

  return (
    <main className="min-h-screen bg-[#f4f5f6] text-gray-950">
      <div className="mx-auto max-w-6xl space-y-7 px-6 py-10">
      {showBanner && (
        <img
          src={brand!.banner!}
          alt=""
          className="h-44 w-full rounded-2xl object-cover shadow-sm ring-1 ring-gray-900/10"
        />
      )}
      {showLogo && (
        <img src={brand!.logo!} alt="Logo" className="h-12 w-auto" />
      )}
      <p
        className="text-xs font-semibold uppercase tracking-[0.2em]"
        style={{ color: brandColor }}
      >
        Data Room
      </p>
      <h1
        className="text-3xl font-semibold"
        style={{ color: brandColor }}
      >
        {room?.name ?? "Room access"}
      </h1>
      {error && (
        <p
          role="alert"
          className="rounded border border-red-300 p-3 text-red-800"
        >
          {error}
        </p>
      )}
      {!room && !error && <p>Loading room…</p>}
      {room?.verificationRequired ? (
        <form
          className="max-w-md space-y-4 rounded-xl border border-gray-200 bg-white p-6 shadow-sm"
          onSubmit={(event) => void verify(event)}
        >
          <label className="block">
            Email address
            <input
              className={input + " mt-2 block w-full"}
              type="email"
              autoComplete="email"
              required
              value={email}
              disabled={busy || awaitingCode}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          {awaitingCode && (
            <label className="block">
              Verification code
              <input
                className={input + " mt-2 block w-full"}
                autoComplete="one-time-code"
                inputMode="numeric"
                required
                value={code}
                disabled={busy}
                onChange={(event) => setCode(event.target.value)}
              />
            </label>
          )}
          {awaitingCode && (
            <p>Enter the verification code sent to your email.</p>
          )}
          <button className={button} disabled={busy}>
            {busy
              ? "Please wait…"
              : awaitingCode
                ? "Verify and open room"
                : room.emailAuthenticated
                  ? "Send verification code"
                  : "Open room"}
          </button>
          {awaitingCode && (
            <button
              type="button"
              className={button + " ml-2"}
              disabled={busy}
              onClick={() => {
                setAwaitingCode(false);
                setCode("");
              }}
            >
              Use another email
            </button>
          )}
        </form>
      ) : room?.agreementRequired && room.agreement ? (
        <form
          className="max-w-2xl space-y-4 rounded-xl border border-gray-200 bg-white p-6 shadow-sm"
          onSubmit={(event) => {
            event.preventDefault();
            setBusy(true);
            setError("");
            void roomApi("/shared/" + linkId + "/agreement", "POST", {
              agreementId: room.agreement!.id,
              signerName,
              accepted: true,
            })
              .then(load)
              .catch((e) => setError(e.message))
              .finally(() => setBusy(false));
          }}
        >
          <h2 className="text-xl font-semibold">{room.agreement.name}</h2>
          {room.agreement.contentType === "LINK" ? (
            <a
              className="underline"
              href={room.agreement.content}
              target="_blank"
              rel="noreferrer"
            >
              Read agreement
            </a>
          ) : (
            <p className="whitespace-pre-wrap rounded border p-4">
              {room.agreement.content}
            </p>
          )}
          <p>Accepting as {room.email}.</p>
          <label className="block">
            Signer name
            <input
              className={input + " ml-3"}
              required={room.agreement.requireName}
              maxLength={200}
              value={signerName}
              onChange={(event) => setSignerName(event.target.value)}
            />
          </label>
          <label className="block">
            <input type="checkbox" required /> I have read and agree to these
            terms.
          </label>
          <button className={button} disabled={busy}>
            Accept agreement and enter
          </button>
        </form>
      ) : room?.folders && room.documents ? (
        <>
          <p className="text-sm text-gray-500">
            Access granted{room.email ? " for " + room.email : ""}.
          </p>
          {renderBrowser()}
          {room.verified ? (
            <div className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
              <RoomCommunity
                linkId={linkId}
                documents={room.documents}
                documentId={opened?.assignmentId ?? null}
              />
            </div>
          ) : (
            <p>Questions and FAQs require a verified email address.</p>
          )}
          {opened && (
            <section
              className="scroll-mt-6 overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm"
              aria-label="Document viewer"
              ref={viewerRef}
            >
              <div
                className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-white"
                style={{ backgroundColor: brandColor }}
              >
                <div className="min-w-0">
                  <p className="text-[11px] font-medium uppercase tracking-[0.18em] text-white/70">
                    Document viewer
                  </p>
                  <h2 className="truncate text-base font-semibold">
                    {opened.name}
                  </h2>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  {opened.result.file && opened.canDownload !== false && (
                    <a
                      className="text-sm text-white/90 underline hover:text-white"
                      target="_blank"
                      rel="noreferrer"
                      href={opened.result.file}
                    >
                      Open file in a new tab
                    </a>
                  )}
                  <button
                    className="rounded border border-white/40 px-3 py-1.5 text-sm text-white transition hover:bg-white/10"
                    onClick={() => setOpened(null)}
                  >
                    Close document
                  </button>
                </div>
              </div>
              {opened.result.file ? (
                <iframe
                  className="block h-[70vh] w-full"
                  title={opened.name}
                  src={
                    opened.result.file +
                    (opened.canDownload === false ? "#toolbar=0" : "")
                  }
                />
              ) : opened.result.sheetData ? (
                <pre className="overflow-auto p-4">
                  {JSON.stringify(opened.result.sheetData, null, 2)}
                </pre>
              ) : (
                <p className="p-5 text-sm text-gray-500">
                  A preview is not available for this file type.
                </p>
              )}
            </section>
          )}
        </>
      ) : null}
      </div>
    </main>
  );
}
