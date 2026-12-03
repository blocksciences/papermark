"use client";
import { useCallback, useEffect, useState } from "react";

import { roomApi } from "./api";

type Config = {
  text: string;
  isTiled: boolean;
  position: string;
  rotation: number;
  color: string;
  fontSize: number;
  opacity: number;
};
type State = {
  links: {
    id: string;
    enableWatermark: boolean;
    watermarkConfig: Config | null;
    enableAgreement: boolean;
    agreementId: string | null;
    enableNotification: boolean;
  }[];
  agreements: { id: string; name: string }[];
};
const initial: Config = {
  text: "Confidential",
  isTiled: true,
  position: "middle-center",
  rotation: 30,
  color: "#777777",
  fontSize: 14,
  opacity: 0.35,
};
const input = "rounded border border-gray-300 px-3 py-2";
export default function RoomProtectionManager({ roomId }: { roomId: string }) {
  const [state, setState] = useState<State | null>(null),
    [selected, setSelected] = useState("");
  const [config, setConfig] = useState(initial),
    [enabled, setEnabled] = useState(false),
    [nda, setNda] = useState(false),
    [agreementId, setAgreementId] = useState(""),
    [notifications, setNotifications] = useState(false);
  const [name, setName] = useState(""),
    [content, setContent] = useState(""),
    [contentType, setContentType] = useState("TEXT");
  const [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false);
  const base = "/" + roomId + "/protections";
  const load = useCallback(async () => {
    const value = await roomApi<State>(base);
    setState(value);
    setSelected((id) =>
      value.links.some((l) => l.id === id) ? id : (value.links[0]?.id ?? ""),
    );
  }, [base]);
  useEffect(() => {
    void load().catch((e) => setError(e.message));
  }, [load]);
  useEffect(() => {
    const link = state?.links.find((l) => l.id === selected);
    setConfig(link?.watermarkConfig ?? initial);
    setEnabled(!!link?.enableWatermark);
    setNda(!!link?.enableAgreement);
    setAgreementId(link?.agreementId ?? "");
    setNotifications(!!link?.enableNotification);
  }, [state, selected]);
  async function change(action: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
      await load();
      setNotice("Protections saved.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to save protections.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      aria-label="Room protections"
      className="space-y-5 rounded border p-5"
    >
      <h2 className="text-2xl font-semibold">Protections</h2>
      {error && (
        <p role="alert" className="text-red-800">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <fieldset disabled={busy} className="space-y-4">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void change(() =>
              roomApi(base + "/agreements", "POST", {
                name,
                content,
                contentType,
              }),
            );
          }}
        >
          <h3 className="text-xl font-semibold">Create agreement</h3>
          <label className="block">
            Agreement name{" "}
            <input
              className={input}
              required
              maxLength={160}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="block">
            Agreement format{" "}
            <select
              className={input}
              value={contentType}
              onChange={(e) => setContentType(e.target.value)}
            >
              <option value="TEXT">Text</option>
              <option value="LINK">Web link</option>
            </select>
          </label>
          <label className="block">
            Agreement content{" "}
            <textarea
              className={input + " block w-full"}
              required
              maxLength={50000}
              value={content}
              onChange={(e) => setContent(e.target.value)}
            />
          </label>
          <button className={input}>Create agreement</button>
        </form>
        {!state?.links.length ? (
          <p>
            Create a room link before choosing protections.{" "}
            <button className={input} type="button" onClick={() => void load()}>
              Refresh room links
            </button>
          </p>
        ) : (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void change(() =>
                roomApi(base + "/" + selected, "PATCH", {
                  enableWatermark: enabled,
                  watermarkConfig: config,
                  enableAgreement: nda,
                  agreementId: agreementId || null,
                  enableNotification: notifications,
                }),
              );
            }}
          >
            <label className="block">
              Protected room link{" "}
              <select
                className={input}
                value={selected}
                onChange={(e) => setSelected(e.target.value)}
              >
                {state.links.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.id}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />{" "}
              Enable dynamic watermark
            </label>
            <p className="text-sm">
              Preview and downloaded PDFs include the verified email and serving
              timestamp. Other file types are refused while watermarking is
              enabled, except images converted to PDF.
            </p>
            <label className="block">
              Watermark text{" "}
              <input
                className={input}
                required
                maxLength={500}
                value={config.text}
                onChange={(e) => setConfig({ ...config, text: e.target.value })}
              />
            </label>
            <label className="block">
              <input
                type="checkbox"
                checked={config.isTiled}
                onChange={(e) =>
                  setConfig({ ...config, isTiled: e.target.checked })
                }
              />{" "}
              Tile watermark
            </label>
            <label className="block">
              Position{" "}
              <select
                className={input}
                value={config.position}
                onChange={(e) =>
                  setConfig({ ...config, position: e.target.value })
                }
              >
                {[
                  "top-left",
                  "top-center",
                  "top-right",
                  "middle-left",
                  "middle-center",
                  "middle-right",
                  "bottom-left",
                  "bottom-center",
                  "bottom-right",
                ].map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
            </label>
            <label className="block">
              Opacity{" "}
              <input
                className={input}
                type="number"
                min={0.05}
                max={1}
                step={0.05}
                value={config.opacity}
                onChange={(e) =>
                  setConfig({ ...config, opacity: Number(e.target.value) })
                }
              />
            </label>
            <label className="block">
              Font size{" "}
              <input
                className={input}
                type="number"
                min={6}
                max={200}
                value={config.fontSize}
                onChange={(e) =>
                  setConfig({ ...config, fontSize: Number(e.target.value) })
                }
              />
            </label>
            <label className="block">
              Color{" "}
              <input
                type="color"
                value={config.color}
                onChange={(e) =>
                  setConfig({ ...config, color: e.target.value })
                }
              />
            </label>
            <label className="block">
              Rotation{" "}
              <select
                className={input}
                value={config.rotation}
                onChange={(e) =>
                  setConfig({ ...config, rotation: Number(e.target.value) })
                }
              >
                {[0, 30, 45, 90, 180].map((v) => (
                  <option key={v} value={v}>
                    {v}°
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <input
                type="checkbox"
                checked={nda}
                onChange={(e) => setNda(e.target.checked)}
              />{" "}
              Require agreement
            </label>
            <label className="block">
              Team agreement{" "}
              <select
                className={input}
                required={nda}
                value={agreementId}
                onChange={(e) => setAgreementId(e.target.value)}
              >
                <option value="">Choose an agreement</option>
                {state.agreements.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <input
                type="checkbox"
                checked={notifications}
                onChange={(e) => setNotifications(e.target.checked)}
              />{" "}
              Email access notifications
            </label>
            <p className="text-sm">
              Recipient notification preferences apply. Repeated events are
              limited to one per viewer, event type, document, link, and
              recipient each minute.
            </p>
            <button className={input}>Save protections</button>
          </form>
        )}
      </fieldset>
    </section>
  );
}
