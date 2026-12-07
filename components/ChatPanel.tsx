"use client";

import { useEffect, useRef, useState, ReactNode } from "react";

export type Attachment = {
  name: string;
  kind: "image" | "pdf" | "text";
  mediaType: string;
  data?: string; // base64 for image/pdf, raw text for text. Missing once restored from storage.
  size: number;
};
type Msg = { role: "user" | "assistant"; content: string; attachments?: Attachment[] };

const STORAGE_KEY = "dd-chat";
const OPEN_KEY = "dd-chat-open";
const WIDTH_KEY = "dd-chat-width";
const FULL_KEY = "dd-chat-full";
const MIN_W = 360;
const MAX_W = 1100;
const DEFAULT_W = 440;
const DOCK_BREAKPOINT = 1000; // below this the panel overlays instead of pushing the cards
const MAX_PAYLOAD = 4_000_000; // Vercel caps request bodies at 4.5 MB
const MAX_FILES = 8;
const ACCEPT = "image/png,image/jpeg,image/gif,image/webp,application/pdf,.csv,.tsv,.txt,.md,.json,.html,.htm,.eml,.xml,text/*";

const SUGGESTIONS = [
  "Which 3 accounts need attention most this week, and why?",
  "Where are flows underperforming campaigns?",
  "Any spam or bounce risks I should worry about?",
  "Which accounts are overdue for an audit?",
];

// ---------- file handling ----------

function readAs(file: Blob, mode: "dataURL" | "text"): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error);
    if (mode === "dataURL") r.readAsDataURL(file); else r.readAsText(file);
  });
}

// Downscale big images so screenshots stay well under the request limit
async function prepareImage(file: File): Promise<Attachment> {
  const dataUrl = await readAs(file, "dataURL");
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error(`Couldn't read image ${file.name}`));
    i.src = dataUrl;
  });
  const maxEdge = 1800;
  const scale = Math.min(1, maxEdge / Math.max(img.width, img.height));
  if (scale === 1 && file.size < 900_000 && file.type !== "image/gif") {
    return { name: file.name, kind: "image", mediaType: file.type, data: dataUrl.split(",")[1], size: file.size };
  }
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const out = canvas.toDataURL("image/jpeg", 0.85).split(",")[1];
  return { name: file.name, kind: "image", mediaType: "image/jpeg", data: out, size: Math.round(out.length * 0.75) };
}

async function prepareFile(file: File): Promise<Attachment> {
  if (/^image\/(png|jpeg|gif|webp)$/.test(file.type)) return prepareImage(file);
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
    if (file.size > 2_900_000) throw new Error(`${file.name} is over 2.9 MB. Try a smaller PDF or a screenshot of the key pages.`);
    const dataUrl = await readAs(file, "dataURL");
    return { name: file.name, kind: "pdf", mediaType: "application/pdf", data: dataUrl.split(",")[1], size: file.size };
  }
  if (file.type.startsWith("text/") || /\.(csv|tsv|txt|md|json|html?|eml|xml|log)$/i.test(file.name) || file.type === "application/json") {
    if (file.size > 1_500_000) throw new Error(`${file.name} is over 1.5 MB. Trim it down or export a smaller range.`);
    const text = await readAs(file, "text");
    return { name: file.name, kind: "text", mediaType: file.type || "text/plain", data: text, size: file.size };
  }
  throw new Error(`${file.name}: unsupported file type. Use images, PDFs, or text/CSV files.`);
}

function fmtSize(n: number) {
  return n < 1024 ? `${n} B` : n < 1_048_576 ? `${Math.round(n / 1024)} KB` : `${(n / 1_048_576).toFixed(1)} MB`;
}

// Drop file bodies from the oldest messages until the request fits
function fitPayload(msgs: Msg[]): Msg[] {
  const size = (m: Msg[]) => JSON.stringify(m).length;
  const copy = msgs.map(m => ({ ...m, attachments: m.attachments?.map(a => ({ ...a })) }));
  for (let i = 0; i < copy.length - 1 && size(copy) > MAX_PAYLOAD; i++) {
    copy[i].attachments?.forEach(a => { delete a.data; });
  }
  return copy;
}

// ---------- markdown ----------

function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`|_[^_]+_)/g).map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**")) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (part.startsWith("`") && part.endsWith("`")) return <code key={i} style={{ fontFamily: "var(--font-mono, monospace)", fontSize: "0.92em" }}>{part.slice(1, -1)}</code>;
    if (part.length > 2 && part.startsWith("_") && part.endsWith("_")) return <em key={i}>{part.slice(1, -1)}</em>;
    return part;
  });
}

function Markdown({ text, tok }: { text: string; tok: Record<string, string> }) {
  const lines = text.split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim().startsWith("|")) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        const cells = lines[i].trim().replace(/^\||\|$/g, "").split("|").map(c => c.trim());
        if (!cells.every(c => /^:?-+:?$/.test(c))) rows.push(cells);
        i++;
      }
      out.push(
        <div key={`t${i}`} style={{ overflowX: "auto", margin: "6px 0" }}>
          <table style={{ borderCollapse: "collapse", fontSize: "12px", width: "100%" }}>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {r.map((c, ci) => {
                    const Cell = ri === 0 ? "th" : "td";
                    return <Cell key={ci} style={{ border: `1px solid ${tok["--card-border"]}`, padding: "4px 6px", textAlign: "left", fontWeight: ri === 0 ? 600 : 400, whiteSpace: "nowrap" }}>{inline(c)}</Cell>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }
    const h = line.match(/^#{1,4}\s+(.*)/);
    const b = line.match(/^\s*[-*]\s+(.*)/);
    const n = line.match(/^\s*(\d+)\.\s+(.*)/);
    if (h) out.push(<div key={i} style={{ fontWeight: 700, margin: "10px 0 4px" }}>{inline(h[1])}</div>);
    else if (b) out.push(<div key={i} style={{ display: "flex", gap: "6px", paddingLeft: "4px" }}><span style={{ flexShrink: 0 }}>•</span><span>{inline(b[1])}</span></div>);
    else if (n) out.push(<div key={i} style={{ display: "flex", gap: "6px", paddingLeft: "4px" }}><span style={{ flexShrink: 0 }}>{n[1]}.</span><span>{inline(n[2])}</span></div>);
    else if (line.trim() === "") out.push(<div key={i} style={{ height: "6px" }} />);
    else out.push(<div key={i}>{inline(line)}</div>);
    i++;
  }
  return <>{out}</>;
}

// ---------- attachment chips ----------

function FileIcon({ kind }: { kind: Attachment["kind"] }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {kind === "image" ? (<><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-5-5L5 21" /></>)
        : (<><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6" /></>)}
    </svg>
  );
}

function Chip({ a, tok, onRemove }: { a: Attachment; tok: Record<string, string>; onRemove?: () => void }) {
  const thumb = a.kind === "image" && a.data;
  return (
    <div title={a.data ? a.name : `${a.name} (not kept after reload)`} style={{ display: "flex", alignItems: "center", gap: "7px", padding: thumb ? "3px 8px 3px 3px" : "5px 8px", borderRadius: "8px", background: tok["--card"], border: `1px solid ${tok["--card-border"]}`, maxWidth: "210px", fontSize: "12px", color: tok["--text-primary"], opacity: a.data ? 1 : 0.6 }}>
      {thumb
        ? <img src={`data:${a.mediaType};base64,${a.data}`} alt="" style={{ width: "30px", height: "30px", objectFit: "cover", borderRadius: "5px", flexShrink: 0 }} />
        : <span style={{ color: tok["--text-secondary"], display: "flex", flexShrink: 0 }}><FileIcon kind={a.kind} /></span>}
      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>{a.name}</span>
      <span style={{ color: tok["--text-dim"], flexShrink: 0, fontSize: "11px" }}>{fmtSize(a.size)}</span>
      {onRemove && (
        <button type="button" onClick={onRemove} aria-label={`Remove ${a.name}`} style={{ background: "none", border: "none", color: tok["--text-dim"], cursor: "pointer", padding: "0 0 0 2px", fontSize: "14px", lineHeight: 1 }}>×</button>
      )}
    </div>
  );
}

// ---------- panel ----------

export default function ChatPanel({ tok, days, onInsetChange }: { tok: Record<string, string>; days: number; onInsetChange?: (px: number) => void }) {
  const [open, setOpen] = useState(false);
  const [width, setWidth] = useState(DEFAULT_W);
  const [docked, setDocked] = useState(true);
  const [full, setFull] = useState(false);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState<Attachment[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Restore chat, open state and width
  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) setMessages(JSON.parse(saved));
      if (localStorage.getItem(OPEN_KEY) === "1") setOpen(true);
      if (localStorage.getItem(FULL_KEY) === "1") setFull(true);
      const w = Number(localStorage.getItem(WIDTH_KEY));
      if (w >= MIN_W && w <= MAX_W) setWidth(w);
    } catch { /* storage unavailable */ }
  }, []);

  // Dock on wide screens, overlay on narrow ones
  useEffect(() => {
    const check = () => setDocked(window.innerWidth >= DOCK_BREAKPOINT);
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, []);

  useEffect(() => {
    onInsetChange?.(open && docked && !full ? width : 0);
  }, [open, docked, full, width, onInsetChange]);

  useEffect(() => {
    try { localStorage.setItem(FULL_KEY, full ? "1" : "0"); } catch { /* ignore */ }
  }, [full]);

  // Esc leaves full screen
  useEffect(() => {
    if (!open || !full) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setFull(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, full]);

  useEffect(() => {
    try { localStorage.setItem(OPEN_KEY, open ? "1" : "0"); } catch { /* ignore */ }
  }, [open]);

  // File bodies are not saved, only their names, so storage stays small
  useEffect(() => {
    if (busy) return;
    try {
      const slim = messages.slice(-40).map(m => m.attachments ? { ...m, attachments: m.attachments.map(({ data: _d, ...rest }) => rest) } : m);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(slim));
    } catch { /* ignore */ }
  }, [messages, busy]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages, open]);

  // Auto-grow the composer
  useEffect(() => {
    const t = textRef.current;
    if (!t) return;
    t.style.height = "auto";
    t.style.height = `${Math.min(t.scrollHeight, 180)}px`;
    t.style.overflowY = t.scrollHeight > 180 ? "auto" : "hidden";
  }, [input, open]);

  function startResize(e: React.PointerEvent) {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    let latest = startW;
    const move = (ev: PointerEvent) => {
      latest = Math.max(MIN_W, Math.min(MAX_W, startW + (startX - ev.clientX)));
      setWidth(latest);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.style.userSelect = "";
      try { localStorage.setItem(WIDTH_KEY, String(latest)); } catch { /* ignore */ }
    };
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  async function addFiles(files: FileList | File[]) {
    setFileError(null);
    const list = Array.from(files);
    if (!list.length) return;
    const room = MAX_FILES - pending.length;
    if (room <= 0) { setFileError(`Up to ${MAX_FILES} files per message.`); return; }
    const added: Attachment[] = [];
    const errors: string[] = [];
    for (const f of list.slice(0, room)) {
      try { added.push(await prepareFile(f)); } catch (e) { errors.push((e as Error).message); }
    }
    if (list.length > room) errors.push(`Only ${MAX_FILES} files per message, so some were skipped.`);
    setPending(p => [...p, ...added]);
    if (errors.length) setFileError(errors.join(" "));
  }

  async function send(text: string) {
    const q = text.trim();
    if ((!q && !pending.length) || busy) return;
    const userMsg: Msg = { role: "user", content: q, ...(pending.length ? { attachments: pending } : {}) };
    const next: Msg[] = [...messages, userMsg];
    const payload = fitPayload(next);
    if (JSON.stringify(payload).length > MAX_PAYLOAD) {
      setFileError("These files are too large to send together (4 MB limit). Remove one or use smaller files.");
      return;
    }
    setMessages([...next, { role: "assistant", content: "" }]);
    setInput("");
    setPending([]);
    setFileError(null);
    setBusy(true);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      // Retry network failures ("Failed to fetch") a couple of times before showing an error
      let res: Response | null = null;
      for (let attempt = 0; ; attempt++) {
        try {
          res = await fetch("/api/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ messages: payload, focusDays: days }),
            signal: ctrl.signal,
          });
          break;
        } catch (e) {
          if ((e as Error).name === "AbortError" || attempt >= 2) {
            if ((e as Error).name !== "AbortError") throw new Error("Couldn't reach the server. Check your connection and try again.");
            throw e;
          }
          await new Promise(r => setTimeout(r, 1500 * (attempt + 1)));
        }
      }
      if (!res.ok || !res.body) {
        const err = await res.json().catch(() => ({ error: res.status === 413 ? "Attachments too large." : res.statusText }));
        throw new Error(err.error ?? "Request failed");
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let acc = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        acc += decoder.decode(value, { stream: true });
        setMessages([...next, { role: "assistant", content: acc }]);
      }
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        setMessages([...next, { role: "assistant", content: `_Error: ${(err as Error).message}_` }]);
      }
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  }

  const border = `1px solid ${tok["--card-border"]}`;
  const canSend = !!input.trim() || pending.length > 0;
  const col: React.CSSProperties = full ? { width: "100%", maxWidth: "920px", margin: "0 auto" } : {};
  const bodySize = full ? "15px" : "13.5px";
  const iconBtn: React.CSSProperties = { width: "30px", height: "30px", display: "flex", alignItems: "center", justifyContent: "center", borderRadius: "7px", background: "transparent", border, color: tok["--text-secondary"], cursor: "pointer", flexShrink: 0 };

  return (
    <>
      {!open && (
        <button
          onClick={() => setOpen(true)}
          style={{ position: "fixed", right: "20px", bottom: "20px", zIndex: 60, padding: "11px 18px", borderRadius: "999px", background: tok["--accent"], color: "#fff", border: "none", fontSize: "14px", fontWeight: 600, cursor: "pointer", boxShadow: "0 6px 20px rgba(0,0,0,0.35)" }}
        >
          Ask AI
        </button>
      )}

      {open && (
        <aside
          onDragOver={e => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragOver(true); } }}
          onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false); }}
          onDrop={e => { if (e.dataTransfer.files.length) { e.preventDefault(); setDragOver(false); addFiles(e.dataTransfer.files); } }}
          style={{ position: "fixed", top: 0, right: 0, bottom: 0, width: full ? "100vw" : docked ? `${width}px` : "min(460px, 100vw)", zIndex: 70, background: tok["--surface"], borderLeft: full ? "none" : border, display: "flex", flexDirection: "column", boxShadow: docked || full ? "none" : "-8px 0 30px rgba(0,0,0,0.35)" }}
        >
          {docked && !full && (
            <div
              onPointerDown={startResize}
              onDoubleClick={() => { setWidth(DEFAULT_W); try { localStorage.setItem(WIDTH_KEY, String(DEFAULT_W)); } catch { /* ignore */ } }}
              title="Drag to resize · double-click to reset"
              className="dd-chat-resize"
              style={{ position: "absolute", left: "-4px", top: 0, bottom: 0, width: "8px", cursor: "col-resize", zIndex: 2 }}
            />
          )}

          {dragOver && (
            <div style={{ position: "absolute", inset: "10px", zIndex: 5, borderRadius: "12px", border: `2px dashed ${tok["--accent"]}`, background: tok["--accent-dim"], display: "flex", alignItems: "center", justifyContent: "center", color: tok["--accent"], fontWeight: 600, fontSize: "14px", pointerEvents: "none", backdropFilter: "blur(2px)" }}>
              Drop files to attach
            </div>
          )}

          <div style={{ display: "flex", alignItems: "center", gap: "8px", padding: "0 14px 0 16px", height: "54px", borderBottom: border, flexShrink: 0 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontSize: "14px" }}>Ask AI</div>
              <div style={{ fontSize: "11px", color: tok["--text-dim"], whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>All accounts · 7/30/90-day data · Postmaster · files</div>
            </div>
            {messages.length > 0 && (
              <button onClick={() => { abortRef.current?.abort(); setMessages([]); setPending([]); setFileError(null); }} style={{ padding: "5px 10px", borderRadius: "7px", background: "transparent", border, color: tok["--text-secondary"], fontSize: "12px", cursor: "pointer" }}>New chat</button>
            )}
            <button onClick={() => setFull(f => !f)} aria-label={full ? "Exit full screen" : "Full screen"} title={full ? "Exit full screen (Esc)" : "Full screen"} style={iconBtn}>
              {full
                ? <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 3v6H3M15 3v6h6M9 21v-6H3M15 21v-6h6" /></svg>
                : <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 9V3h6M21 9V3h-6M3 15v6h6M21 15v6h-6" /></svg>}
            </button>
            <button onClick={() => { setOpen(false); setFull(false); }} aria-label="Close" style={iconBtn}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
            </button>
          </div>

          <div ref={scrollRef} style={{ flex: 1, overflowY: "auto", padding: full ? "28px 24px" : "16px" }}>
            <div style={{ ...col, display: "flex", flexDirection: "column", gap: full ? "20px" : "14px" }}>
            {messages.length === 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                <div style={{ fontSize: "13px", color: tok["--text-secondary"], marginBottom: "4px", lineHeight: 1.5 }}>Ask about any account, compare clients, or plan next steps. Attach screenshots, PDFs or CSV exports and I&apos;ll read them alongside the dashboard data.</div>
                {SUGGESTIONS.map(s => (
                  <button key={s} onClick={() => send(s)} style={{ textAlign: "left", padding: "10px 12px", borderRadius: "8px", background: tok["--card"], border, color: tok["--text-primary"], fontSize: "13px", cursor: "pointer" }}>{s}</button>
                ))}
              </div>
            )}
            {messages.map((m, i) => (
              m.role === "user" ? (
                <div key={i} style={{ alignSelf: "flex-end", maxWidth: "88%", display: "flex", flexDirection: "column", alignItems: "flex-end", gap: "6px" }}>
                  {m.attachments && m.attachments.length > 0 && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", justifyContent: "flex-end" }}>
                      {m.attachments.map((a, ai) => <Chip key={ai} a={a} tok={tok} />)}
                    </div>
                  )}
                  {m.content && (
                    <div style={{ padding: "9px 12px", borderRadius: "12px 12px 4px 12px", background: tok["--accent-dim"], border: `1px solid ${tok["--accent"]}33`, fontSize: bodySize, lineHeight: 1.55, color: tok["--text-primary"], wordBreak: "break-word", whiteSpace: "pre-wrap" }}>{m.content}</div>
                  )}
                </div>
              ) : (
                <div key={i} style={{ fontSize: bodySize, lineHeight: 1.65, color: tok["--text-primary"], wordBreak: "break-word" }}>
                  {m.content ? <Markdown text={m.content} tok={tok} /> : <span style={{ color: tok["--text-dim"] }}>Thinking…</span>}
                </div>
              )
            ))}
            </div>
          </div>

          <form onSubmit={e => { e.preventDefault(); send(input); }} style={{ padding: full ? "12px 24px 20px" : "10px 14px 14px", borderTop: border, flexShrink: 0 }}>
            <div style={col}>
            {fileError && <div style={{ fontSize: "12px", color: tok["--negative"] ?? "#ef4444", marginBottom: "8px", lineHeight: 1.4 }}>{fileError}</div>}
            <div style={{ borderRadius: "12px", background: tok["--card"], border, padding: "8px", display: "flex", flexDirection: "column", gap: "8px" }}>
              {pending.length > 0 && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                  {pending.map((a, ai) => <Chip key={ai} a={a} tok={tok} onRemove={() => setPending(p => p.filter((_, j) => j !== ai))} />)}
                </div>
              )}
              <textarea
                ref={textRef}
                value={input}
                onChange={e => setInput(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(input); } }}
                onPaste={e => {
                  const files = Array.from(e.clipboardData.files);
                  if (files.length) { e.preventDefault(); addFiles(files); }
                }}
                placeholder="Ask about your accounts…"
                rows={1}
                style={{ resize: "none", padding: "4px 6px", background: "transparent", border: "none", color: tok["--text-primary"], fontSize: "13.5px", lineHeight: 1.5, fontFamily: "inherit", outline: "none", minHeight: "24px" }}
              />
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <input ref={fileRef} type="file" multiple accept={ACCEPT} style={{ display: "none" }} onChange={e => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />
                <button type="button" onClick={() => fileRef.current?.click()} aria-label="Attach files" title="Attach images, PDFs or CSV/text files (or paste / drop them)" style={iconBtn}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" /></svg>
                </button>
                <span style={{ flex: 1, fontSize: "11px", color: tok["--text-dim"] }}>Enter to send · Shift+Enter for a new line</span>
                {busy ? (
                  <button type="button" onClick={() => abortRef.current?.abort()} style={{ padding: "6px 14px", borderRadius: "8px", background: "transparent", border, color: tok["--text-secondary"], fontSize: "13px", cursor: "pointer" }}>Stop</button>
                ) : (
                  <button type="submit" disabled={!canSend} style={{ padding: "6px 16px", borderRadius: "8px", background: tok["--accent"], border: "none", color: "#fff", fontSize: "13px", fontWeight: 600, cursor: canSend ? "pointer" : "default", opacity: canSend ? 1 : 0.45 }}>Send</button>
                )}
              </div>
            </div>
            </div>
          </form>
        </aside>
      )}
    </>
  );
}
