"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";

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
  function renderFolder(parentId: string | null = null): React.ReactNode {
    if (!room?.folders || !room.documents) return null;
    const tree = { folders: room.folders, documents: room.documents };
    const items = roomItems(tree, parentId);
    return (
      <ul className="space-y-3 border-l border-gray-200 pl-4">
        {items.map((item) => {
          const folder = tree.folders.find(
            (f) => item.type === "folder" && f.id === item.id,
          );
          const assignment = tree.documents.find(
            (d) => item.type === "document" && d.id === item.id,
          );
          return (
            <li key={item.type + item.id} className="space-y-2">
              {folder ? (
                <>
                  <strong>{folder.name}</strong>
                  {renderFolder(folder.id)}
                </>
              ) : assignment ? (
                <>
                  <button
                    className="text-left underline disabled:opacity-40"
                    disabled={busy}
                    onClick={() => void open(assignment)}
                  >
                    {assignment.document.name}{" "}
                    <small>({assignment.document.type ?? "file"})</small>
                  </button>
                  {assignment.canDownload === true && (
                    <button
                      className={button + " ml-3"}
                      disabled={busy}
                      aria-label={"Download " + assignment.document.name}
                      onClick={() => void download(assignment)}
                    >
                      Download
                    </button>
                  )}
                </>
              ) : null}
            </li>
          );
        })}
        {!items.length && <li className="text-gray-500">Empty</li>}
      </ul>
    );
  }
  const brand = room?.brand ?? null;
  const showBanner =
    !!brand?.banner && brand.banner !== "no-banner";
  const showLogo = !!brand?.logo && !brand.hideLogo;

  return (
    <main className="mx-auto min-h-screen max-w-6xl space-y-7 bg-white px-6 py-10 text-gray-950">
      {showBanner && (
        <img
          src={brand!.banner!}
          alt=""
          className="h-44 w-full rounded-lg object-cover"
        />
      )}
      {showLogo && (
        <img src={brand!.logo!} alt="Logo" className="h-12 w-auto" />
      )}
      <p className="text-sm font-medium">Data Room</p>
      <h1
        className="text-3xl font-semibold"
        style={
          brand?.brandColor ? { color: brand.brandColor } : undefined
        }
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
          className="max-w-md space-y-4"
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
          className="max-w-2xl space-y-4"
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
          <p>Access granted{room.email ? " for " + room.email : ""}.</p>
          <section aria-label="Room contents">{renderFolder()}</section>
          {room.verified ? (
            <RoomCommunity
              linkId={linkId}
              documents={room.documents}
              documentId={opened?.assignmentId ?? null}
            />
          ) : (
            <p>Questions and FAQs require a verified email address.</p>
          )}
          {opened && (
            <section className="space-y-3" aria-label="Document viewer">
              <h2 className="text-xl font-semibold">{opened.name}</h2>
              <button className={button} onClick={() => setOpened(null)}>
                Close document
              </button>
              {opened.result.file ? (
                <>
                  {opened.canDownload !== false && (
                    <a
                      className="ml-4 underline"
                      target="_blank"
                      rel="noreferrer"
                      href={opened.result.file}
                    >
                      Open file in a new tab
                    </a>
                  )}
                  <iframe
                    className="h-[70vh] w-full rounded border"
                    title={opened.name}
                    src={
                      opened.result.file +
                      (opened.canDownload === false ? "#toolbar=0" : "")
                    }
                  />
                </>
              ) : opened.result.sheetData ? (
                <pre className="overflow-auto rounded border p-4">
                  {JSON.stringify(opened.result.sheetData, null, 2)}
                </pre>
              ) : (
                <p>A preview is not available for this file type.</p>
              )}
            </section>
          )}
        </>
      ) : null}
    </main>
  );
}
