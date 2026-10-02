import { useCallback, useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, AlertTriangle, ShieldCheck, Lock } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { useSpecialties } from "@/hooks/useSpecialties";
import { ProfessionalFields } from "./ProfessionalFields";
import { ProfessionalColorField } from "./ProfessionalColorField";

/**
 * Editor único do cadastro profissional — usado em "Meu cadastro profissional"
 * (mode="self") e por owner/admin em Configurações → Usuários (mode="admin").
 * CPF/nascimento ficam somente em professional_private_data.
 */
export interface ProfessionalProfileEditorProps {
  professionalId: string;
  clinicId: string;
  mode: "self" | "admin";
  onSaved?: () => void;
}

interface FormState {
  full_name: string;
  phone: string;
  email: string;
  professional_type: string;
  council: string;
  council_state: string;
  registration_number: string;
  rqe: string;
  color: string | null;
  provides_care: boolean;
  specialtyIds: string[];
  primarySpecialtyId: string;
  cpf: string;
  birth_date: string;
}

const onlyDigits = (v: string) => v.replace(/\D/g, "");
const formatCpf = (v: string) => {
  const d = onlyDigits(v).slice(0, 11);
  return d
    .replace(/(\d{3})(\d)/, "$1.$2")
    .replace(/(\d{3})(\d)/, "$1.$2")
    .replace(/(\d{3})(\d{1,2})$/, "$1-$2");
};

export function getCareMissingFields(f: Pick<FormState, "full_name" | "specialtyIds" | "professional_type">) {
  const missing: string[] = [];
  if (!f.full_name.trim()) missing.push("Nome profissional");
  if (!f.professional_type) missing.push("Tipo de profissional");
  if (f.specialtyIds.length === 0) missing.push("Especialidade");
  return missing;
}

/** Mesma validação do backend da Memed (nome, CPF, nascimento, conselho, número, UF). */
export function getMemedMissingFields(f: Pick<FormState, "full_name" | "cpf" | "birth_date" | "council" | "registration_number" | "council_state">) {
  const missing: string[] = [];
  if (!f.full_name.trim()) missing.push("Nome");
  if (onlyDigits(f.cpf).length !== 11) missing.push("CPF");
  if (!f.birth_date) missing.push("Data de nascimento");
  if (!f.council || f.council === "NAO_SE_APLICA") missing.push("Conselho");
  if (!f.registration_number.trim()) missing.push("Número do conselho");
  if (!f.council_state) missing.push("UF do conselho");
  return missing;
}

export function ProfessionalProfileEditor({ professionalId, clinicId, mode, onSaved }: ProfessionalProfileEditorProps) {
  const queryClient = useQueryClient();
  const isAdmin = mode === "admin";
  const { data: specialties = [], isLoading: loadingSpecialties } = useSpecialties();
  const [form, setForm] = useState<FormState | null>(null);
  const [hasPrivateRow, setHasPrivateRow] = useState(false);
  const [initialPrivate, setInitialPrivate] = useState({ cpf: "", birth_date: "" });
  const [memedEnabled, setMemedEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      const [profRes, specRes, privRes, memedRes] = await Promise.all([
        supabase
          .from("professionals")
          .select("id, full_name, phone, email, professional_type, council, council_state, registration_number, rqe, color, provides_care, primary_specialty_id, specialty_id")
          .eq("id", professionalId)
          .eq("clinic_id", clinicId)
          .limit(1)
          .maybeSingle(),
        supabase.from("professional_specialties").select("specialty_id, is_primary").eq("professional_id", professionalId),
        supabase.from("professional_private_data").select("cpf, birth_date").eq("professional_id", professionalId).limit(1).maybeSingle(),
        supabase.rpc("clinic_integration_enabled" as never, { _clinic_id: clinicId, _feature_key: "memed" } as never).then(
          (r) => r,
          () => ({ data: false, error: null }),
        ),
      ]);
      if (cancelled) return;
      const p = profRes.data;
      if (!p) {
        setForm(null);
        setLoading(false);
        return;
      }
      const specIds = (specRes.data ?? []).map((s) => s.specialty_id);
      const primary =
        p.primary_specialty_id ||
        (specRes.data ?? []).find((s) => s.is_primary)?.specialty_id ||
        p.specialty_id ||
        specIds[0] ||
        "";
      const priv = privRes.data;
      setHasPrivateRow(!!priv);
      setInitialPrivate({ cpf: priv?.cpf ?? "", birth_date: priv?.birth_date ?? "" });
      setMemedEnabled((memedRes as { data: unknown }).data === true);
      setForm({
        full_name: p.full_name ?? "",
        phone: p.phone ?? "",
        email: p.email ?? "",
        professional_type: p.professional_type ?? "",
        council: p.council ?? "",
        council_state: p.council_state ?? "",
        registration_number: p.registration_number ?? "",
        rqe: p.rqe ?? "",
        color: p.color ?? null,
        provides_care: p.provides_care ?? true,
        specialtyIds: specIds.length ? specIds : p.specialty_id ? [p.specialty_id] : [],
        primarySpecialtyId: primary,
        cpf: priv?.cpf ? formatCpf(priv.cpf) : "",
        birth_date: priv?.birth_date ?? "",
      });
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [professionalId, clinicId]);

  const set = useCallback(<K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));
  }, []);

  const toggleSpecialty = useCallback(
    (id: string) => {
      if (!isAdmin) return;
      setForm((prev) =>
        prev
          ? {
              ...prev,
              specialtyIds: prev.specialtyIds.includes(id)
                ? prev.specialtyIds.filter((s) => s !== id)
                : [...prev.specialtyIds, id],
            }
          : prev,
      );
    },
    [isAdmin],
  );
  const onPrimary = useCallback((v: string) => set("primarySpecialtyId", v), [set]);
  const onCouncil = useCallback((v: string) => set("council", v), [set]);

  const careMissing = useMemo(() => (form ? getCareMissingFields(form) : []), [form]);
  const memedMissing = useMemo(() => (form ? getMemedMissingFields(form) : []), [form]);

  if (loading) {
    return (
      <p className="text-sm text-muted-foreground flex items-center gap-2">
        <Loader2 className="h-4 w-4 animate-spin" /> Carregando cadastro profissional...
      </p>
    );
  }
  if (!form) {
    return <p className="text-sm text-muted-foreground">Cadastro profissional não encontrado.</p>;
  }

  const handleSave = async () => {
    if (!form.full_name.trim()) {
      toast.error("Informe o nome profissional");
      return;
    }
    const cpfDigits = onlyDigits(form.cpf);
    if (cpfDigits && cpfDigits.length !== 11) {
      toast.error("CPF deve ter 11 dígitos");
      return;
    }
    if (isAdmin && form.provides_care && form.specialtyIds.length === 0) {
      toast.error("Selecione pelo menos uma especialidade para quem atende pacientes");
      return;
    }
    setSaving(true);
    try {
      const base: Record<string, unknown> = {
        full_name: form.full_name.trim(),
        phone: form.phone.trim() || null,
        email: form.email.trim() || null,
        professional_type: form.professional_type || null,
        council: form.council || null,
        council_state: form.council_state || null,
        registration_number: form.registration_number.trim() || null,
        rqe: form.rqe.trim() || null,
        color: form.color,
      };
      if (isAdmin) {
        const primary = form.specialtyIds.includes(form.primarySpecialtyId)
          ? form.primarySpecialtyId
          : form.specialtyIds[0] ?? null;
        base.provides_care = form.provides_care;
        base.primary_specialty_id = primary;
        base.specialty_id = primary;
      }
      const { error: upErr } = await supabase
        .from("professionals")
        .update(base as never)
        .eq("id", professionalId)
        .eq("clinic_id", clinicId);
      if (upErr) throw upErr;

      if (isAdmin) {
        const primary = form.specialtyIds.includes(form.primarySpecialtyId)
          ? form.primarySpecialtyId
          : form.specialtyIds[0];
        const { error: delErr } = await supabase
          .from("professional_specialties")
          .delete()
          .eq("professional_id", professionalId);
        if (delErr) throw delErr;
        if (form.specialtyIds.length) {
          const { error: insErr } = await supabase.from("professional_specialties").insert(
            form.specialtyIds.map((sid) => ({
              professional_id: professionalId,
              specialty_id: sid,
              is_primary: sid === primary,
            })),
          );
          if (insErr) throw insErr;
        }
      }

      const privChanged =
        cpfDigits !== onlyDigits(initialPrivate.cpf) || (form.birth_date || "") !== (initialPrivate.birth_date || "");
      if (privChanged) {
        const payload = { cpf: cpfDigits || null, birth_date: form.birth_date || null };
        const { error: privErr } = hasPrivateRow
          ? await supabase.from("professional_private_data").update(payload).eq("professional_id", professionalId)
          : await supabase
              .from("professional_private_data")
              .insert({ ...payload, professional_id: professionalId, clinic_id: clinicId });
        if (privErr) throw privErr;
        setHasPrivateRow(true);
        setInitialPrivate({ cpf: cpfDigits, birth_date: form.birth_date });
      }

      queryClient.invalidateQueries({ queryKey: ["professionals"] });
      queryClient.invalidateQueries({ queryKey: ["professional-specialties"] });
      toast.success("Cadastro profissional atualizado");
      onSaved?.();
    } catch (err) {
      console.error("[ProfessionalProfileEditor] falha ao salvar");
      toast.error("Não foi possível salvar o cadastro profissional. Verifique suas permissões.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      {isAdmin ? (
        <div className="flex items-center justify-between rounded-lg border p-3">
          <div>
            <Label className="text-sm">Atende pacientes nesta clínica</Label>
            <p className="text-xs text-muted-foreground">
              Desligado: não aparece na agenda nem no agendamento online.
            </p>
          </div>
          <Switch checked={form.provides_care} onCheckedChange={(v) => set("provides_care", v)} />
        </div>
      ) : (
        !form.provides_care && (
          <Alert>
            <AlertDescription className="text-sm">
              Você está marcado como quem não atende pacientes. Peça a um administrador para alterar, se necessário.
            </AlertDescription>
          </Alert>
        )
      )}

      {form.provides_care && careMissing.length > 0 && (
        <Alert className="border-destructive/30 bg-destructive/5">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle className="text-sm">Dados necessários para atendimento</AlertTitle>
          <AlertDescription className="text-xs">Faltando: {careMissing.join(", ")}</AlertDescription>
        </Alert>
      )}
      {form.provides_care && memedEnabled && memedMissing.length > 0 && (
        <Alert className="border-primary/30 bg-primary/5">
          <ShieldCheck className="h-4 w-4" />
          <AlertTitle className="text-sm">Dados necessários para prescrição digital (Memed)</AlertTitle>
          <AlertDescription className="text-xs">Faltando: {memedMissing.join(", ")}</AlertDescription>
        </Alert>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-2 sm:col-span-2">
          <Label htmlFor="pp-name">Nome profissional *</Label>
          <Input id="pp-name" value={form.full_name} onChange={(e) => set("full_name", e.target.value)} />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="pp-phone">Telefone</Label>
          <Input id="pp-phone" value={form.phone} onChange={(e) => set("phone", e.target.value)} />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="pp-email">E-mail profissional</Label>
          <Input id="pp-email" type="email" value={form.email} onChange={(e) => set("email", e.target.value)} />
        </div>
      </div>

      {!isAdmin && (
        <p className="text-xs text-muted-foreground flex items-center gap-1">
          <Lock className="h-3 w-3" /> Especialidades são definidas pelo administrador da clínica.
        </p>
      )}

      <div className={!isAdmin ? "[&_[data-specialty-area]]:pointer-events-none" : undefined}>
        <ProfessionalFields
          professionalType={form.professional_type}
          onProfessionalTypeChange={(v) => set("professional_type", v)}
          registrationNumber={form.registration_number}
          onRegistrationNumberChange={(v) => set("registration_number", v)}
          selectedSpecialtyIds={form.specialtyIds}
          onToggleSpecialty={toggleSpecialty}
          specialties={isAdmin ? specialties : specialties.filter((s) => form.specialtyIds.includes(s.id))}
          loadingSpecialties={loadingSpecialties}
          clinicId={clinicId}
          primarySpecialtyId={form.primarySpecialtyId}
          onPrimarySpecialtyChange={isAdmin ? onPrimary : undefined}
          council={form.council}
          onCouncilChange={onCouncil}
          councilState={form.council_state}
          onCouncilStateChange={(v) => set("council_state", v)}
          rqe={form.rqe}
          onRqeChange={(v) => set("rqe", v)}
        />
      </div>

      <ProfessionalColorField
        value={form.color}
        professionalId={professionalId}
        previewName={form.full_name}
        onChange={(c) => set("color", c)}
        disabled={saving}
      />

      <Separator />
      <div className="space-y-3">
        <div>
          <Label className="flex items-center gap-2">
            <Lock className="h-3.5 w-3.5" /> Dados pessoais (privados)
          </Label>
          <p className="text-xs text-muted-foreground">
            Visíveis apenas para você e para a administração da clínica. Usados somente quando necessário (ex.: prescrição digital).
          </p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-2">
            <Label htmlFor="pp-cpf">CPF</Label>
            <Input
              id="pp-cpf"
              inputMode="numeric"
              autoComplete="off"
              placeholder="000.000.000-00"
              value={form.cpf}
              onChange={(e) => set("cpf", formatCpf(e.target.value))}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="pp-birth">Data de nascimento</Label>
            <Input id="pp-birth" type="date" value={form.birth_date} onChange={(e) => set("birth_date", e.target.value)} />
          </div>
        </div>
      </div>

      <div className="flex justify-end">
        <Button onClick={handleSave} disabled={saving}>
          {saving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
          Salvar cadastro profissional
        </Button>
      </div>
    </div>
  );
}
