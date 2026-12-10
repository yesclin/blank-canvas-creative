/**
 * useUnifiedDocumentSigning
 *
 * Single, reusable signing engine consumed by Prontuário and Atendimento.
 *
 * Pipeline:
 *  1. Validate context (clinic, professional, document not yet signed).
 *  2. Re-authenticate user via password (assinatura eletrônica simples).
 *  3. Generate SHA-256 hash of the document snapshot for integrity.
 *  4. Upload the handwritten signature image (if provided) into
 *     `signature-evidence/<userId>/...` and capture the path as evidence.
 *  5. Persist the signature in `medical_record_signatures` with snapshot,
 *     hash, sign_method, IP, user agent, evidence_snapshot.
 *  6. Update the source row (consolidated_document, evolution, anamnesis)
 *     to status=signed/assinado + signed_at + signed_by.
 *  7. Append events to `medical_signature_events` (timeline).
 *
 * The same hook is used regardless of source module — consumers only pass a
 * `SignableDocumentContext` object.
 */
import { useCallback, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useClinicData } from "@/hooks/useClinicData";
import { usePermissions } from "@/hooks/usePermissions";
import { toast } from "sonner";
import { logAppError } from "@/lib/logAppError";
import { newTraceId } from "@/lib/traceId";

export type SignableDocumentType =
  | "consolidated_document"
  | "evolution"
  | "anamnesis";

export type SignMethod = "saved_signature" | "handwritten";

export interface SignableDocumentContext {
  document_type: SignableDocumentType;
  document_id: string;
  patient_id: string;
  clinic_id: string;
  /** Snapshot used for hashing + immutable storage. */
  snapshot: Record<string, unknown> | null;
  /** Display label for toasts/audit. */
  professional_name?: string;
  /** Optional override of the source table to update. */
  target_table?: string;
}

export interface GeolocationEvidence {
  status: "granted" | "denied" | "unavailable" | "skipped";
  latitude?: number | null;
  longitude?: number | null;
  accuracy?: number | null;
  captured_at: string;
  error?: string | null;
}

export interface SignDocumentInput {
  context: SignableDocumentContext;
  password: string;
  /** Mode chosen by the user. */
  method: SignMethod;
  /** When method === 'handwritten', PNG dataURL produced by the canvas. */
  handwrittenDataUrl?: string;
  /** When method === 'saved_signature', a dataURL captured at sign time
   *  so the document keeps its own immutable copy. */
  savedSignatureDataUrl?: string;
  /** Selfie captured during the signing flow (PNG dataURL). */
  selfieDataUrl?: string | null;
  /** Geolocation evidence captured during the signing flow. */
  geolocation?: GeolocationEvidence | null;
}

export interface SignDocumentResult {
  success: boolean;
  signatureId?: string;
  documentHash?: string;
}

/**
 * Metadata describing a required signature-context field, including where it
 * is expected to come from in the application data flow. Used to produce
 * actionable error messages when the context is incomplete.
 */
export type SignatureContextFieldKey = "document_id" | "clinic_id" | "patient_id";

export interface SignatureContextFieldInfo {
  field: SignatureContextFieldKey;
  /** Human-readable label (UI). */
  label: string;
  /** High-level source bucket the value normally comes from. */
  source: "documento" | "atendimento" | "metadados";
  /** Short hint pointing the developer/user to the typical origin. */
  hint: string;
}

const SIGNATURE_CONTEXT_FIELD_INFO: Record<SignatureContextFieldKey, SignatureContextFieldInfo> = {
  document_id: {
    field: "document_id",
    label: "Documento",
    source: "documento",
    hint: "vem do documento consolidado / registro clínico (ex.: clinical_attendance_documents.id). Gere ou recarregue o documento.",
  },
  patient_id: {
    field: "patient_id",
    label: "Paciente",
    source: "atendimento",
    hint: "vem do atendimento atual (appointments.patient_id) ou do snapshot do documento. Verifique se o atendimento foi carregado.",
  },
  clinic_id: {
    field: "clinic_id",
    label: "Clínica",
    source: "metadados",
    hint: "vem dos metadados de sessão da clínica ativa (useClinicData). Recarregue a página para reidratar o contexto.",
  },
};

/**
 * Returns the metadata for a single required signature-context field.
 */
export function getSignatureContextFieldInfo(
  field: SignatureContextFieldKey,
): SignatureContextFieldInfo {
  return SIGNATURE_CONTEXT_FIELD_INFO[field];
}

/**
 * Inspects a SignableDocumentContext (which may be partial / null) and returns
 * the list of required fields that are missing. An empty array means the
 * context is ready to be used by the signing wizard.
 */
export function getMissingSignatureContextFields(
  context: Partial<SignableDocumentContext> | null | undefined,
): SignatureContextFieldKey[] {
  const missing: SignatureContextFieldKey[] = [];
  if (!context?.document_id) missing.push("document_id");
  if (!context?.clinic_id) missing.push("clinic_id");
  if (!context?.patient_id) missing.push("patient_id");
  return missing;
}

/**
 * Same as getMissingSignatureContextFields, but returns the full metadata for
 * each missing field (label + source + hint).
 */
export function getMissingSignatureContextFieldDetails(
  context: Partial<SignableDocumentContext> | null | undefined,
): SignatureContextFieldInfo[] {
  return getMissingSignatureContextFields(context).map(getSignatureContextFieldInfo);
}

/**
 * Validates the signature context and, when something is missing, surfaces a
 * toast listing the missing fields and where each one is expected to come
 * from. Returns `true` when ready to sign.
 *
 * Use this at call sites BEFORE opening the wizard, to prevent showing the
 * heavy modal when we already know the data is incomplete.
 */
export function assertSignatureContextReady(
  context: Partial<SignableDocumentContext> | null | undefined,
): boolean {
  const missing = getMissingSignatureContextFieldDetails(context);
  if (missing.length === 0) return true;
  const description = missing
    .map((m) => `• ${m.label} (esperado em: ${m.source}) — ${m.hint}`)
    .join("\n");
  toast.error("Não é possível abrir a assinatura", {
    description,
    duration: 8000,
  });
  console.warn("[SIGN] Blocked wizard open — missing context fields:", missing, context);
  return false;
}

const SOURCE_TABLE_MAP: Record<SignableDocumentType, string> = {
  consolidated_document: "clinical_attendance_documents",
  evolution: "clinical_evolutions",
  anamnesis: "anamnesis_records",
};

const RECORD_TYPE_MAP: Record<SignableDocumentType, string> = {
  consolidated_document: "consolidated_document",
  evolution: "evolution",
  anamnesis: "anamnesis",
};

async function sha256(content: unknown): Promise<string> {
  const json = JSON.stringify(
    content,
    content && typeof content === "object" ? Object.keys(content as object).sort() : undefined
  );
  const buf = new TextEncoder().encode(json);
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function dataUrlToBlob(dataUrl: string): Blob | null {
  try {
    const [meta, b64] = dataUrl.split(",");
    const mime = meta.match(/data:(.*?);base64/)?.[1] || "image/png";
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: mime });
  } catch {
    return null;
  }
}

async function uploadSignatureEvidence(
  userId: string,
  documentId: string,
  dataUrl: string,
  kind: "signature" | "selfie" = "signature"
): Promise<string | null> {
  const blob = dataUrlToBlob(dataUrl);
  if (!blob) return null;
  const path = `${userId}/${documentId}-${kind}-${Date.now()}.png`;
  const { error } = await supabase.storage
    .from("signature-evidence")
    .upload(path, blob, { contentType: "image/png", upsert: false });
  if (error) {
    console.warn(`[SIGN] ${kind} upload failed:`, error);
    return null;
  }
  return path;
}

export async function logSignatureEvent(
  signatureId: string | null,
  clinicId: string,
  eventType: string,
  metadata: Record<string, unknown> = {}
) {
  try {
    const { data: userData } = await supabase.auth.getUser();
    const userId = userData?.user?.id || null;
    const enriched = {
      ...metadata,
      // Garante que `trace_id` sempre apareça no topo do metadata, se fornecido
      trace_id: (metadata as any)?.trace_id ?? null,
      user_agent: typeof navigator !== "undefined" ? navigator.userAgent : null,
      logged_at: new Date().toISOString(),
    };
    if (signatureId) {
      await supabase.from("medical_signature_events").insert({
        signature_id: signatureId,
        clinic_id: clinicId,
        event_type: eventType,
        metadata: enriched as any,
        created_by: userId,
      });
    } else {
      await supabase.from("access_logs").insert({
        clinic_id: clinicId,
        user_id: userId || "",
        action: `signature_event_${eventType}`,
        resource_type: "medical_signature",
        details: enriched as any,
      });
    }
  } catch (e) {
    console.warn("[SIGN] log event failed:", e);
  }
}

// Backwards-compatible alias used internally below
const logEvent = logSignatureEvent;

// TODO (ICP-Brasil/gov.br): connect a certified provider at this central signing
// entry point only after a dedicated integration is approved. The current flow
// is a simple electronic signature; SHA-256 and audit evidence are not a
// certified signature. Preserve the existing hash, evidence and audit pipeline.
export function useUnifiedDocumentSigning() {
  const { clinic } = useClinicData();
  const { professionalId } = usePermissions();
  const [signing, setSigning] = useState(false);

  const reAuthenticate = useCallback(async (password: string): Promise<boolean> => {
    const { data: userData } = await supabase.auth.getUser();
    const currentUserId = userData?.user?.id;
    const email = userData?.user?.email;
    if (!email) {
      toast.error("Sessão expirada. Faça login novamente.");
      return false;
    }
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      toast.error("Senha incorreta. Tente novamente.");
      return false;
    }
    if (currentUserId && data?.user?.id && data.user.id !== currentUserId) {
      console.error("[AUTH_SECURITY] Reautenticação retornou usuário diferente", { currentUserId, receivedUserId: data.user.id });
      // NÃO chamar signOut global aqui: poderia derrubar a sessão atual.
      // Apenas encerra a sessão local divergente e força nova autenticação.
      await supabase.auth.signOut({ scope: "local" });
      toast.error("Sessão inconsistente detectada. Faça login novamente.");
      return false;
    }

    return true;
  }, []);

  const signDocument = useCallback(
    async (input: SignDocumentInput): Promise<SignDocumentResult> => {
      const {
        context,
        password,
        method,
        handwrittenDataUrl,
        savedSignatureDataUrl,
        selfieDataUrl,
        geolocation,
      } = input;

      if (!clinic?.id) {
        toast.error("Clínica não identificada.");
        return { success: false };
      }
      const missingFields: string[] = [];
      if (!context.document_id) missingFields.push("document_id");
      if (!context.clinic_id) missingFields.push("clinic_id");
      if (!context.patient_id) missingFields.push("patient_id");
      if (missingFields.length > 0) {
        const label = missingFields.length === 1 ? "campo ausente" : "campos ausentes";
        toast.error(`Contexto do documento incompleto (${label}: ${missingFields.join(", ")})`);
        console.warn("[useUnifiedDocumentSigning] missing context fields", {
          missing: missingFields,
          context: {
            document_type: context.document_type,
            document_id: context.document_id,
            clinic_id: context.clinic_id,
            patient_id: context.patient_id,
          },
        });
        return { success: false };
      }
      if (method === "handwritten" && !handwrittenDataUrl) {
        toast.error("Assinatura manuscrita está vazia.");
        return { success: false };
      }
      if (method === "saved_signature" && !savedSignatureDataUrl) {
        toast.error("Assinatura padrão indisponível.");
        return { success: false };
      }

      // Trace ID único por tentativa de assinatura — amarra todas as etapas
      // (validação, reauth, hash, upload, insert, update, eventos, audit).
      const traceId = newTraceId("sig");

      const signatureLength =
        method === "handwritten"
          ? handwrittenDataUrl?.length ?? 0
          : savedSignatureDataUrl?.length ?? 0;

      const baseLogContext = {
        screen: "Assinatura eletrônica simples",
        component: "useUnifiedDocumentSigning",
        traceId,
        clinicId: clinic.id,
        patientId: context.patient_id,
        extra: {
          trace_id: traceId,
          document_type: context.document_type,
          document_id: context.document_id,
          appointment_id: (context.snapshot as any)?.appointment_id ?? null,
          method,
          signature_length: signatureLength,
          has_selfie: !!selfieDataUrl,
          has_geolocation: !!geolocation,
        },
      };

      console.info("[useUnifiedDocumentSigning] sign requested", {
        trace_id: traceId,
        document_type: context.document_type,
        document_id: context.document_id,
        patient_id: context.patient_id,
        clinic_id: clinic.id,
        method,
        signature_length: signatureLength,
        has_selfie: !!selfieDataUrl,
        has_geolocation: !!geolocation,
      });

      setSigning(true);
      try {
        const { data: userData } = await supabase.auth.getUser();
        const userId = userData?.user?.id;
        if (!userId) {
          toast.error("Usuário não autenticado.");
          return { success: false };
        }

        // Nome do assinante é obrigatório (NOT NULL em medical_record_signatures).
        const signerName =
          context.professional_name?.trim() ||
          (userData?.user?.user_metadata?.full_name as string | undefined)?.trim() ||
          userData?.user?.email ||
          "Profissional";

        // Evita assinatura duplicada do mesmo registro (não recria evidências
        // nem deixa o documento em estado inconsistente).
        const { data: existingSig } = await supabase
          .from("medical_record_signatures")
          .select("id")
          .eq("record_id", context.document_id)
          .eq("clinic_id", clinic.id)
          .eq("is_revoked", false)
          .limit(1)
          .maybeSingle();
        if (existingSig?.id) {
          toast.error("Este documento já possui assinatura registrada.");
          return { success: false, signatureId: existingSig.id };
        }

        await logEvent(null, clinic.id, "signature_requested", {
          trace_id: traceId,
          document_id: context.document_id,
          document_type: context.document_type,
          signature_length: signatureLength,
        });


        // Re-auth
        const ok = await reAuthenticate(password);
        if (!ok) {
          await logEvent(null, clinic.id, "reauth_failed", {
            trace_id: traceId,
            document_id: context.document_id,
          });
          return { success: false };
        }
        await logEvent(null, clinic.id, "reauth_passed", {
          trace_id: traceId,
          document_id: context.document_id,
        });

        // Hash + IP + UA
        const documentHash = await sha256({
          ...(context.snapshot || {}),
          __sign_method: method,
        });
        const userAgent = navigator.userAgent;
        let ipAddress: string | null = null;
        try {
          // Timeout curto: a captura de IP é evidência opcional e nunca deve
          // travar o fluxo de assinatura.
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 3000);
          const r = await fetch("https://api.ipify.org?format=json", { signal: ctrl.signal });
          clearTimeout(timer);
          const j = await r.json();
          ipAddress = j?.ip || null;
        } catch { /* ignore */ }


        // Upload evidence (signature image used in this signing act)
        const evidenceDataUrl = method === "handwritten" ? handwrittenDataUrl! : savedSignatureDataUrl!;
        const evidencePath = await uploadSignatureEvidence(
          userId,
          context.document_id,
          evidenceDataUrl,
          "signature"
        );

        // Upload selfie evidence, if captured
        let selfiePath: string | null = null;
        if (selfieDataUrl) {
          selfiePath = await uploadSignatureEvidence(
            userId,
            context.document_id,
            selfieDataUrl,
            "selfie"
          );
        }

        const evidenceSnapshot = {
          method,
          trace_id: traceId,
          has_saved_signature: method === "saved_signature",
          handwritten_path: evidencePath,
          signature_data_url: evidenceDataUrl, // immutable copy embedded in row
          selfie_path: selfiePath,
          selfie_captured: !!selfieDataUrl,
          geolocation: geolocation || null,
          captured_at: new Date().toISOString(),
        };

        // Insert signature row
        const { data: sigRow, error: sigErr } = await supabase
          .from("medical_record_signatures")
          .insert({
            clinic_id: clinic.id,
            patient_id: context.patient_id,
            record_id: context.document_id,
            record_type: RECORD_TYPE_MAP[context.document_type],
            signature_hash: documentHash,
            document_snapshot_json: (context.snapshot || {}) as any,
            signed_by: userId,
            signed_by_professional_id: professionalId,
            signed_by_name: signerName,
            sign_method: method,
            ip_address: ipAddress,
            user_agent: userAgent,
            handwritten_path: evidencePath,
            selfie_path: selfiePath,
            geolocation: (geolocation || null) as any,
            evidence_snapshot: evidenceSnapshot as any,
            signature_level: "advanced",
            auth_method: "password_reauth",
          })
          .select("id")
          .single();
        if (sigErr) {
          logAppError(sigErr, {
            ...baseLogContext,
            action: "insertSignatureRow",
            userId,
            extra: {
              ...baseLogContext.extra,
              table: "medical_record_signatures",
              supabase_code: (sigErr as any)?.code,
              supabase_details: (sigErr as any)?.details,
              supabase_hint: (sigErr as any)?.hint,
            },
          });
          throw sigErr;
        }

        console.info("[useUnifiedDocumentSigning] signature row inserted", {
          trace_id: traceId,
          signature_id: sigRow.id,
          document_type: context.document_type,
        });

        await logEvent(sigRow.id, clinic.id, "document_hashed", {
          trace_id: traceId,
          hash_preview: documentHash.substring(0, 16),
        });

        if (selfiePath) {
          await logEvent(sigRow.id, clinic.id, "selfie_captured", {
            trace_id: traceId,
            selfie_path: selfiePath,
          });
        } else {
          await logEvent(sigRow.id, clinic.id, "selfie_skipped", {
            trace_id: traceId,
            reason: "Selfie não capturada (indisponível ou não exigida).",
          });
        }

        if (geolocation) {
          await logEvent(sigRow.id, clinic.id, "geolocation_collected", {
            trace_id: traceId,
            status: geolocation.status,
            latitude: geolocation.latitude ?? null,
            longitude: geolocation.longitude ?? null,
          });
        }

        // Update source table
        const targetTable = context.target_table || SOURCE_TABLE_MAP[context.document_type];
        const now = new Date().toISOString();
        const updatePayload: Record<string, unknown> =
          context.document_type === "consolidated_document"
            ? {
                signed_at: now,
                signed_by: userId,
                status: "signed",
                is_locked: true,
                locked_at: now,
                hash_sha256: documentHash,
                signature_metadata: {
                  trace_id: traceId,
                  method,
                  signed_at: now,
                  user_id: userId,
                  ip_address: ipAddress,
                  user_agent: userAgent,
                  document_hash: documentHash,
                  signature_id: sigRow.id,
                  sign_method_label:
                    method === "saved_signature"
                      ? "Assinatura eletrônica simples (assinatura salva)"
                      : "Assinatura eletrônica simples (manuscrita)",
                },
              }
            : {
                status: "assinado",
                signed_at: now,
                signed_by: userId,
              };

        const { data: updRows, error: updErr } = await supabase
          .from(targetTable as any)
          .update(updatePayload as any)
          .eq("id", context.document_id)
          .select("id");
        if (updErr) {
          logAppError(updErr, {
            ...baseLogContext,
            action: "updateSourceDocument",
            userId,
            extra: {
              ...baseLogContext.extra,
              target_table: targetTable,
              signature_id: sigRow.id,
              supabase_code: (updErr as any)?.code,
              supabase_details: (updErr as any)?.details,
              supabase_hint: (updErr as any)?.hint,
            },
          });
          if ((updErr as any).code === "42501") {
            throw new Error(
              "Permissão negada: você não é o profissional responsável por este registro."
            );
          }
          throw updErr;
        }

        // RLS não gera erro quando a linha simplesmente não é visível/atualizável:
        // o update retorna 0 linhas. Sem esta checagem a assinatura seria
        // registrada e o documento continuaria como rascunho.
        if (!updRows || updRows.length === 0) {
          logAppError(new Error("SIGN_UPDATE_NO_ROWS"), {
            ...baseLogContext,
            action: "updateSourceDocument",
            userId,
            extra: {
              ...baseLogContext.extra,
              target_table: targetTable,
              signature_id: sigRow.id,
              reason: "update afetou 0 linhas (RLS ou status já alterado)",
            },
          });
          // Remove a assinatura órfã para permitir nova tentativa.
          await supabase.from("medical_record_signatures").delete().eq("id", sigRow.id);
          throw new Error(
            "Não foi possível concluir a assinatura: você não é o profissional responsável por este registro (ou ele não está mais como rascunho). Solicite ao profissional autor ou a um administrador da clínica.",
          );
        }


        console.info("[useUnifiedDocumentSigning] document signed", {
          trace_id: traceId,
          signature_id: sigRow.id,
          document_type: context.document_type,
          target_table: targetTable,
        });

        await logEvent(sigRow.id, clinic.id, "document_signed", {
          trace_id: traceId,
          document_type: context.document_type,
          method,
          signer_name: context.professional_name || null,
          ip_address: ipAddress,
        });

        await logEvent(sigRow.id, clinic.id, "document_locked", {
          trace_id: traceId,
          document_type: context.document_type,
          target_table: targetTable,
          locked_at: now,
        });

        // Audit access_logs
        await supabase.from("access_logs").insert({
          clinic_id: clinic.id,
          user_id: userId,
          action: "advanced_sign_document",
          resource_type: context.document_type,
          resource_id: context.document_id,
          ip_address: ipAddress,
          user_agent: userAgent,
          details: { trace_id: traceId, method, signature_id: sigRow.id } as any,
        });

        toast.success("Documento assinado com assinatura eletrônica simples.");
        return { success: true, signatureId: sigRow.id, documentHash };
      } catch (err: any) {
        logAppError(err, {
          ...baseLogContext,
          action: "signDocument",
          extra: {
            ...baseLogContext.extra,
            supabase_code: err?.code,
            supabase_details: err?.details,
            supabase_hint: err?.hint,
          },
        });
        toast.error(err?.message || "Erro ao assinar documento.");
        return { success: false };
      } finally {
        setSigning(false);
      }
    },
    [clinic?.id, professionalId, reAuthenticate]
  );

  return { signing, signDocument, reAuthenticate };
}
