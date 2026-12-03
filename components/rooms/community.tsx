"use client";
import { useCallback, useEffect, useState } from "react";

import type {
  PublicFaq,
  PublicFaqAnswer,
  PublicRoomQuestion,
} from "@/lib/rooms/collaboration-types";
import type { RoomDocument } from "@/lib/rooms/types";

import { roomApi } from "./api";

const input = "rounded border border-gray-300 px-3 py-2";
export default function RoomCommunity({
  linkId,
  documents,
  documentId,
}: {
  linkId: string;
  documents: RoomDocument[];
  documentId: string | null;
}) {
  const [questions, setQuestions] = useState<PublicRoomQuestion[]>([]),
    [faqs, setFaqs] = useState<PublicFaq[]>([]),
    [answers, setAnswers] = useState<Record<string, PublicFaqAnswer>>({});
  const [content, setContent] = useState(""),
    [selected, setSelected] = useState(documentId ?? ""),
    [page, setPage] = useState(""),
    [emailReplies, setEmailReplies] = useState(true),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const base = "/shared/" + linkId,
    scope = documentId ? "?documentId=" + encodeURIComponent(documentId) : "";
  const load = useCallback(async () => {
    try {
      const [own, items] = await Promise.all([
        roomApi<{ questions: PublicRoomQuestion[] }>(base + "/questions"),
        roomApi<{ faqs: PublicFaq[] }>(base + "/faqs" + scope),
      ]);
      setQuestions(own.questions);
      setFaqs(items.faqs);
      setAnswers((old) =>
        Object.fromEntries(
          Object.entries(old).filter(([id]) =>
            items.faqs.some((f) => f.id === id),
          ),
        ),
      );
      setError("");
    } catch (e) {
      setQuestions([]);
      setFaqs([]);
      setAnswers({});
      setError(e instanceof Error ? e.message : "Questions are unavailable.");
    }
  }, [base, scope]);
  useEffect(() => {
    setSelected(documentId ?? "");
    setAnswers({});
    void load();
    const focus = () => void load();
    window.addEventListener("focus", focus);
    return () => {
      window.removeEventListener("focus", focus);
    };
  }, [documentId, load]);
  const hasOpenFaq = Object.keys(answers).length > 0;
  useEffect(() => {
    if (!hasOpenFaq) return;
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [hasOpenFaq, load]);
  async function change(action: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await action();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      className="space-y-5 rounded border p-5"
      aria-label="Room questions and FAQs"
    >
      <h2 className="text-2xl font-semibold">Questions and FAQs</h2>
      <button className={input} disabled={busy} onClick={() => void load()}>
        Refresh questions and FAQs
      </button>
      {error && (
        <p role="alert" className="text-red-800">
          {error}
        </p>
      )}
      <fieldset disabled={busy} className="space-y-5">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void change(async () => {
              await roomApi(base + "/questions", "POST", {
                content,
                dataroomDocumentId: selected || null,
                ...(page && selected && { pageNumber: Number(page) }),
                receiveNotifications: emailReplies,
              });
              setContent("");
              setPage("");
            });
          }}
        >
          <label className="block">
            Your question
            <textarea
              className={input + " block w-full"}
              required
              maxLength={16000}
              value={content}
              onChange={(e) => setContent(e.target.value)}
            />
          </label>
          <label>
            Question about{" "}
            <select
              className={input}
              value={selected}
              onChange={(e) => setSelected(e.target.value)}
            >
              <option value="">The room</option>
              {documents.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.document.name}
                </option>
              ))}
            </select>
          </label>
          {selected && (
            <label className="ml-3">
              Page (optional){" "}
              <input
                className={input}
                type="number"
                min={1}
                value={page}
                onChange={(e) => setPage(e.target.value)}
              />
            </label>
          )}
          <label className="block">
            <input
              type="checkbox"
              checked={emailReplies}
              onChange={(e) => setEmailReplies(e.target.checked)}
            />{" "}
            Email me when the team replies
          </label>
          <p>
            Your questions and replies are private to you and the room team.
          </p>
          <button className={input}>Ask question</button>
        </form>
        <section aria-label="Your questions">
          <h3 className="text-xl font-semibold">Your questions</h3>
          {questions.map((q) => (
            <article className="my-3 rounded border p-3" key={q.id}>
              <h4>{q.content}</h4>
              <small>
                {q.status} ·{" "}
                {q.document
                  ? q.document.name +
                    (q.document.pageNumber
                      ? " · Page " + q.document.pageNumber
                      : "")
                  : "Room question"}
              </small>
              {q.messages
                .filter((m) => m.by === "team")
                .map((m) => (
                  <p className="whitespace-pre-wrap border-l p-3" key={m.id}>
                    Team: {m.content}
                  </p>
                ))}
              <label className="block">
                <input
                  type="checkbox"
                  checked={q.receiveNotifications}
                  onChange={(e) =>
                    void change(() =>
                      roomApi(
                        base + "/questions/" + q.id + "/notifications",
                        "PATCH",
                        { receiveNotifications: e.target.checked },
                      ),
                    )
                  }
                />{" "}
                Email replies for this question
              </label>
            </article>
          ))}
          {!questions.length && (
            <p>You have no visible questions in this room.</p>
          )}
        </section>
        <section aria-label="Published FAQs">
          <h3 className="text-xl font-semibold">
            {documentId ? "Room and document FAQs" : "Room FAQs"}
          </h3>
          {faqs.map((f) => (
            <article key={f.id} className="my-3 rounded border p-3">
              <h4>{f.question}</h4>
              {answers[f.id] ? (
                <>
                  <p className="whitespace-pre-wrap">{answers[f.id].answer}</p>
                  <button
                    className={input}
                    onClick={() =>
                      setAnswers((old) =>
                        Object.fromEntries(
                          Object.entries(old).filter(([id]) => id !== f.id),
                        ),
                      )
                    }
                  >
                    Close FAQ
                  </button>
                </>
              ) : (
                <button
                  className={input}
                  onClick={() =>
                    void change(async () => {
                      const value = await roomApi<PublicFaqAnswer>(
                        base + "/faqs/" + f.id + "/view" + scope,
                        "POST",
                        {},
                      );
                      setAnswers((old) => ({ ...old, [f.id]: value }));
                    })
                  }
                >
                  View FAQ
                </button>
              )}
            </article>
          ))}
          {!faqs.length && <p>No published FAQs in this scope.</p>}
        </section>
      </fieldset>
    </section>
  );
}
