"use client";
import { useCallback, useEffect, useState } from "react";

import type {
  TeamQuestionInbox,
  TeamRoomQuestion,
} from "@/lib/rooms/collaboration-types";
import type { ManagedRoom } from "@/lib/rooms/types";

import { roomApi } from "./api";

const input = "rounded border border-gray-300 px-3 py-2";
function QuestionCard({
  question: q,
  inbox,
  room,
  change,
}: {
  question: TeamRoomQuestion;
  inbox: TeamQuestionInbox;
  room: ManagedRoom;
  change: (action: () => Promise<unknown>) => Promise<void>;
}) {
  const [assignee, setAssignee] = useState(q.assignee?.id ?? ""),
    [status, setStatus] = useState(q.status),
    [priority, setPriority] = useState(q.priority ?? "none"),
    [category, setCategory] = useState(q.category ?? ""),
    [answer, setAnswer] = useState("");
  const replies = q.messages.filter((m) => m.by === "team");
  const [faqQuestion, setFaqQuestion] = useState(q.content),
    [faqAnswer, setFaqAnswer] = useState(replies.at(-1)?.content ?? ""),
    [visibility, setVisibility] = useState("PUBLIC_DATAROOM"),
    [linkId, setLinkId] = useState(inbox.links[0]?.id ?? ""),
    [documentId, setDocumentId] = useState(
      q.document?.id ?? room.documents[0]?.id ?? "",
    );
  useEffect(() => {
    setAssignee(q.assignee?.id ?? "");
    setStatus(q.status);
    setPriority(q.priority ?? "none");
    setCategory(q.category ?? "");
  }, [q]);
  const base = "/" + room.id + "/questions/" + q.id;
  return (
    <article className="space-y-4 rounded border p-4">
      <h3 className="text-xl font-semibold">{q.content}</h3>
      <p>
        Asked by {q.viewerName ?? q.viewerEmail ?? "Verified viewer"} ·{" "}
        {q.status} ·{" "}
        {q.document
          ? q.document.name +
            (q.document.pageNumber ? " · Page " + q.document.pageNumber : "")
          : "Room question"}
      </p>
      {(q.assigneeConflict || !q.assignee) && (
        <p role="alert" className="text-red-800">
          {q.assigneeConflict
            ? "Multiple internal team participants are recorded. Showing the earliest-created; reassign to repair this question."
            : "This question needs an active team assignee."}
        </p>
      )}
      <p>
        Current assignee: {q.assignee?.name ?? q.assignee?.email ?? "None"}.
      </p>
      <form
        className="flex flex-wrap items-center gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void change(() =>
            roomApi(base + "/assignee", "PATCH", { userId: assignee }),
          );
        }}
      >
        <label>
          Assignee{" "}
          <select
            className={input}
            required
            aria-label={"Assignee for " + q.content}
            value={assignee}
            onChange={(e) => setAssignee(e.target.value)}
          >
            <option value="">Choose team member</option>
            {inbox.members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name ?? m.email ?? m.id}
              </option>
            ))}
          </select>
        </label>
        <button className={input}>Save assignee</button>
      </form>
      <form
        className="flex flex-wrap items-center gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void change(() =>
            roomApi(base, "PATCH", {
              status,
              priority,
              category: category || null,
            }),
          );
        }}
      >
        <label>
          Status{" "}
          <select
            className={input}
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="unanswered">Unanswered</option>
            <option value="answered">Answered</option>
          </select>
        </label>
        <label>
          Priority{" "}
          <select
            className={input}
            value={priority}
            onChange={(e) => setPriority(e.target.value)}
          >
            {["none", "low", "medium", "high"].map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </label>
        <label>
          Category{" "}
          <input
            className={input}
            maxLength={80}
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          />
        </label>
        <button className={input}>Save triage</button>
      </form>
      <ul>
        {replies.map((m) => (
          <li key={m.id} className="whitespace-pre-wrap border-l p-3">
            <small>Team reply · {new Date(m.createdAt).toLocaleString()}</small>
            <p>{m.content}</p>
          </li>
        ))}
      </ul>
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          void change(async () => {
            await roomApi(base + "/answers", "POST", { content: answer });
            setAnswer("");
          });
        }}
      >
        <label className="block">
          Answer
          <textarea
            className={input + " block w-full"}
            aria-label={"Answer to " + q.content}
            required
            maxLength={16000}
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
          />
        </label>
        <button className={input}>Send answer</button>
      </form>
      {q.status === "answered" && replies.length > 0 && (
        <details>
          <summary>Publish an anonymized FAQ</summary>
          <form
            className="mt-3 space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void change(() =>
                roomApi(base + "/faq", "POST", {
                  editedQuestion: faqQuestion,
                  answer: faqAnswer,
                  visibilityMode: visibility,
                  linkId: visibility === "PUBLIC_LINK" ? linkId : null,
                  dataroomDocumentId:
                    visibility === "PUBLIC_DOCUMENT" ? documentId : null,
                }),
              );
            }}
          >
            <label className="block">
              Edited question
              <textarea
                className={input + " block w-full"}
                required
                maxLength={16000}
                value={faqQuestion}
                onChange={(e) => setFaqQuestion(e.target.value)}
              />
            </label>
            <label className="block">
              Edited answer
              <textarea
                className={input + " block w-full"}
                required
                maxLength={16000}
                value={faqAnswer}
                onChange={(e) => setFaqAnswer(e.target.value)}
              />
            </label>
            <p>
              Remove the asker&apos;s name, email, and other identifying details
              before publishing.
            </p>
            <label>
              FAQ visibility{" "}
              <select
                className={input}
                value={visibility}
                onChange={(e) => setVisibility(e.target.value)}
              >
                <option value="PUBLIC_DATAROOM">Whole room</option>
                <option value="PUBLIC_LINK">One room link</option>
                <option value="PUBLIC_DOCUMENT">One document</option>
              </select>
            </label>
            {visibility === "PUBLIC_LINK" && (
              <label>
                Room link{" "}
                <select
                  className={input}
                  required
                  value={linkId}
                  onChange={(e) => setLinkId(e.target.value)}
                >
                  {inbox.links.map((l) => (
                    <option key={l.id}>{l.id}</option>
                  ))}
                </select>
              </label>
            )}
            {visibility === "PUBLIC_DOCUMENT" && (
              <label>
                FAQ document{" "}
                <select
                  className={input}
                  required
                  value={documentId}
                  onChange={(e) => setDocumentId(e.target.value)}
                >
                  {room.documents.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.document.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button className={input}>Publish FAQ</button>
          </form>
        </details>
      )}
    </article>
  );
}
export default function RoomQuestionManager({ room }: { room: ManagedRoom }) {
  const [inbox, setInbox] = useState<TeamQuestionInbox | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const load = useCallback(
    async () =>
      setInbox(await roomApi<TeamQuestionInbox>("/" + room.id + "/questions")),
    [room.id],
  );
  useEffect(() => {
    void load().catch((e) => setError(e.message));
  }, [load]);
  async function change(action: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
      await load();
      setNotice("Question inbox updated.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to update inbox.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      className="space-y-5 rounded border p-5"
      aria-label="Room question inbox"
    >
      <h2 className="text-2xl font-semibold">Questions and FAQs</h2>
      {error && (
        <p role="alert" className="text-red-800">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <button
        className={input}
        disabled={busy}
        onClick={() => void load().catch((e) => setError(e.message))}
      >
        Refresh inbox
      </button>
      <fieldset disabled={busy} className="space-y-5">
        {inbox?.questions.map((q) => (
          <QuestionCard
            key={q.id}
            question={q}
            inbox={inbox}
            room={room}
            change={change}
          />
        ))}
        {inbox && !inbox.questions.length && <p>No visitor questions yet.</p>}
        <h3 className="text-xl font-semibold">FAQ publications</h3>
        {inbox?.faqs.map((f) => (
          <article key={f.id} className="rounded border p-3">
            <strong>{f.editedQuestion}</strong>
            <p>
              {f.status} · {f.visibilityMode.replaceAll("_", " ")} ·{" "}
              {f.viewCount} FAQ opens
            </p>
            {f.status === "PUBLISHED" && (
              <button
                className={input}
                onClick={() =>
                  void change(() =>
                    roomApi("/" + room.id + "/faqs/" + f.id, "PATCH", {
                      status: "DRAFT",
                    }),
                  )
                }
              >
                Unpublish FAQ
              </button>
            )}
          </article>
        ))}
      </fieldset>
    </section>
  );
}
