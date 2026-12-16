"use client";

import { useRef, useState, useTransition } from "react";
import { Loader2, Paperclip, RefreshCw, Send, X } from "lucide-react";
import {
  listWhatsAppTemplates,
  sendWhatsAppMedia,
  sendWhatsAppTemplate,
  sendWhatsAppText,
  startWhatsAppUpload,
  syncWhatsAppConversation,
  type WhatsAppTemplateOption,
} from "@/actions/whatsapp";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { alertErrorClass, alertSuccessClass, inputClass, labelClass } from "@/components/ui/form";

type Mode = "text" | "template";
type Notice = { tone: "error" | "ok"; text: string } | null;
/** Adjunto del mensaje: se sube a Storage al elegirlo y se manda al pulsar Enviar. */
type Attachment = { name: string; status: "uploading" } | { name: string; status: "ready"; path: string };

const ACCEPT = ".pdf,.doc,.docx,.xls,.xlsx,.jpg,.jpeg,.png,.mp4,application/pdf,image/jpeg,image/png,video/mp4";

/** Mensaje libre con o sin archivo (ventana de 24 h abierta) o plantilla aprobada, y traer el historial de Whaapy. */
export function WhatsAppComposer({
  applicationId,
  firstName,
  jobTitle,
  senderName = "",
  windowOpen,
}: {
  applicationId: string;
  firstName: string;
  jobTitle: string;
  /** Quien envía (para "Soy {{1}} de …"). */
  senderName?: string;
  windowOpen: boolean;
}) {
  const [mode, setMode] = useState<Mode>(windowOpen ? "text" : "template");
  const [text, setText] = useState("");
  const [templates, setTemplates] = useState<WhatsAppTemplateOption[] | null>(null);
  const [selected, setSelected] = useState<string>("");
  const [params, setParams] = useState<string[]>([]);
  const [notice, setNotice] = useState<Notice>(null);
  const [pending, startTransition] = useTransition();
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const template = templates?.find((t) => `${t.name}|${t.language}` === selected) ?? null;
  const preview = template ? template.content.replace(/\{\{\s*(\d+)\s*\}\}/g, (all, n: string) => params[Number(n) - 1] || all) : "";

  function loadTemplates() {
    if (templates) return;
    startTransition(async () => {
      const r = await listWhatsAppTemplates();
      if (!r.ok) return setNotice({ tone: "error", text: r.error });
      setTemplates(r.templates);
      if (r.templates.length === 0) setNotice({ tone: "error", text: "No hay plantillas aprobadas en Whaapy." });
    });
  }

  function pick(key: string) {
    setSelected(key);
    const t = templates?.find((x) => `${x.name}|${x.language}` === key);
    setParams(Array.from({ length: t?.variables ?? 0 }, (_, i) => guessVariable(t?.content ?? "", i + 1, { firstName, jobTitle, senderName })));
  }

  function switchTo(next: Mode) {
    setMode(next);
    setNotice(null);
    if (next === "template") loadTemplates();
  }

  function run(action: () => Promise<{ ok: true; detail?: string } | { ok: false; error: string }>, onOk?: () => void) {
    setNotice(null);
    startTransition(async () => {
      const r = await action();
      if (!r.ok) return setNotice({ tone: "error", text: r.error });
      onOk?.();
      setNotice({ tone: "ok", text: r.detail ?? "Enviado" });
    });
  }

  async function attach(file: File | undefined) {
    if (!file) return;
    setNotice(null);
    setAttachment({ name: file.name, status: "uploading" });
    const ticket = await startWhatsAppUpload({ size: file.size, type: file.type });
    if ("error" in ticket) {
      setAttachment(null);
      return setNotice({ tone: "error", text: ticket.error });
    }
    const { error } = await createClient().storage.from("wa-media").uploadToSignedUrl(ticket.path, ticket.token, file, { contentType: file.type });
    if (error) {
      setAttachment(null);
      return setNotice({ tone: "error", text: `No se pudo subir el archivo: ${error.message}` });
    }
    setAttachment({ name: file.name, status: "ready", path: ticket.path });
  }

  function send() {
    if (attachment?.status === "ready") {
      const { path, name } = attachment;
      run(() => sendWhatsAppMedia({ applicationId, path, fileName: name, caption: text }), () => {
        setText("");
        setAttachment(null);
      });
    } else {
      run(() => sendWhatsAppText(applicationId, text), () => setText(""));
    }
  }

  const uploading = attachment?.status === "uploading";
  const canSend = attachment ? attachment.status === "ready" : !!text.trim();

  return (
    <div className="rounded-card border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-lg border border-line p-0.5 text-sm">
          {(["text", "template"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => switchTo(m)}
              className={`rounded-md px-3 py-1 ${mode === m ? "bg-forest text-on-forest" : "text-ink-muted hover:text-ink"}`}
            >
              {m === "text" ? "Mensaje" : "Plantilla"}
            </button>
          ))}
        </div>
        <Button type="button" variant="ghost" disabled={pending} onClick={() => run(() => syncWhatsAppConversation(applicationId))}>
          <RefreshCw className={`h-4 w-4 ${pending ? "animate-spin" : ""}`} />
          Traer de Whaapy
        </Button>
      </div>

      {mode === "text" ? (
        <form
          className="mt-3 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          {!windowOpen && (
            <p className="text-xs text-amber">El candidato no ha escrito en las últimas 24 h: WhatsApp solo deja mandar una plantilla.</p>
          )}
          <textarea
            className={`${inputClass} min-h-20`}
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={attachment ? 1024 : 4096}
            placeholder={attachment ? "Texto que acompaña al archivo (opcional)…" : "Escribe un mensaje…"}
          />
          {attachment && (
            <div className="flex items-center gap-2 rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink">
              {uploading ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-ink-muted" /> : <Paperclip className="h-4 w-4 shrink-0 text-forest" />}
              <span className="truncate">{attachment.name}</span>
              <span className="text-ink-muted">{uploading ? "Subiendo…" : "Listo para enviar"}</span>
              <button type="button" onClick={() => setAttachment(null)} disabled={pending} aria-label="Quitar archivo" title="Quitar archivo" className="ml-auto text-ink-faint hover:text-danger">
                <X className="h-4 w-4" />
              </button>
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <input
              ref={fileInput}
              type="file"
              accept={ACCEPT}
              className="sr-only"
              onChange={(e) => {
                void attach(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
            <Button type="button" variant="ghost" disabled={pending || uploading} onClick={() => fileInput.current?.click()} title="PDF, Word, Excel, foto JPG/PNG o video MP4">
              <Paperclip className="h-4 w-4" />
              Adjuntar archivo
            </Button>
            <Button type="submit" disabled={pending || uploading || !canSend}>
              <Send className="h-4 w-4" />
              Enviar
            </Button>
          </div>
        </form>
      ) : (
        <form
          className="mt-3 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!template) return;
            run(() => sendWhatsAppTemplate(applicationId, { name: template.name, language: template.language, parameters: params }), () => setSelected(""));
          }}
        >
          <label className={labelClass}>
            Plantilla
            <select className={inputClass} value={selected} onChange={(e) => pick(e.target.value)} disabled={!templates || pending}>
              <option value="">{templates ? "Elige una plantilla" : "Cargando…"}</option>
              {templates?.map((t) => (
                <option key={`${t.name}|${t.language}`} value={`${t.name}|${t.language}`}>
                  {t.name} ({t.language})
                </option>
              ))}
            </select>
          </label>
          {template &&
            params.map((value, i) => (
              <label key={i} className={labelClass}>
                Variable {`{{${i + 1}}}`}
                <span className="ml-2 font-normal text-ink-muted">{variableContext(template.content, i + 1)}</span>
                <input className={inputClass} value={value} onChange={(e) => setParams((p) => p.map((v, j) => (j === i ? e.target.value : v)))} />
              </label>
            ))}
          {template && <p className="whitespace-pre-wrap rounded-lg bg-canvas px-3 py-2 text-sm text-ink">{preview}</p>}
          <div className="flex justify-end">
            <Button type="submit" disabled={pending || !template || params.some((p) => !p.trim())}>
              <Send className="h-4 w-4" />
              Enviar plantilla
            </Button>
          </div>
        </form>
      )}

      {notice && <p className={`mt-3 ${notice.tone === "error" ? alertErrorClass : alertSuccessClass}`}>{notice.text}</p>}
    </div>
  );
}

/** Dónde está {{n}} en la plantilla. */
function findVariable(content: string, n: number): RegExpExecArray | null {
  return new RegExp(String.raw`\{\{\s*` + n + String.raw`\s*\}\}`).exec(content);
}

/** El texto alrededor de {{n}} en la plantilla, para saber qué va ahí: "Soy {{1}} de PRIMEHRINNOVATION." */
function variableContext(content: string, n: number): string {
  const m = findVariable(content, n);
  if (!m) return "";
  const before = content.slice(Math.max(0, m.index - 30), m.index).split("\n").pop() ?? "";
  const after = content.slice(m.index + m[0].length, m.index + m[0].length + 30).split("\n")[0] ?? "";
  const text = `${before.length >= 30 ? "…" : ""}${before}{{${n}}}${after}${after.length >= 30 ? "…" : ""}`;
  // Otras variables en el mismo pedazo se ven como "…" para no confundir.
  return text.replace(/\{\{\s*(\d+)\s*\}\}/g, (all, k: string) => (Number(k) === n ? all : "…"));
}

/**
 * Valor inicial de {{n}} según lo que dice antes: "Soy {{n}}" / "me llamo {{n}}" es quien envía. Si no,
 * como las plantillas de Prime: {{1}} el nombre del candidato y {{2}} la vacante. Siempre se puede editar.
 */
function guessVariable(content: string, n: number, v: { firstName: string; jobTitle: string; senderName: string }): string {
  const m = findVariable(content, n);
  const before = m ? content.slice(Math.max(0, m.index - 20), m.index).toLowerCase() : "";
  if (/(soy|me llamo|mi nombre es)\s*$/.test(before)) return v.senderName;
  return n === 1 ? v.firstName : n === 2 ? v.jobTitle : "";
}
