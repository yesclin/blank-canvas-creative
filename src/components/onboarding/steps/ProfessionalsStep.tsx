import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Users, ArrowRight, ArrowLeft, Info, Stethoscope, Briefcase, Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { ProfessionalProfileEditor } from "@/components/config/users/ProfessionalProfileEditor";

interface ProfessionalsStepProps {
  clinicId?: string;
  onNext: () => void;
  onBack: () => void;
}

export function ProfessionalsStep({ clinicId, onNext, onBack }: ProfessionalsStepProps) {
  const queryClient = useQueryClient();
  const [professionalId, setProfessionalId] = useState<string | null>(null);
  const [answer, setAnswer] = useState<"yes" | "no" | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!clinicId) return;
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      const { data } = await supabase
        .from("professionals")
        .select("id")
        .eq("clinic_id", clinicId)
        .eq("user_id", user.id)
        .limit(1)
        .maybeSingle();
      setProfessionalId(data?.id ?? null);
    })();
  }, [clinicId]);

  const choose = async (provides: boolean) => {
    if (!professionalId) {
      setAnswer(provides ? "yes" : "no");
      if (!provides) onNext();
      return;
    }
    setSaving(true);
    const { error } = await supabase
      .from("professionals")
      .update({ provides_care: provides })
      .eq("id", professionalId)
      .eq("clinic_id", clinicId!);
    setSaving(false);
    if (error) {
      toast.error("Não foi possível salvar sua resposta");
      return;
    }
    queryClient.invalidateQueries({ queryKey: ["professionals"] });
    setAnswer(provides ? "yes" : "no");
    if (!provides) onNext();
  };

  return (
    <motion.div initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} className="space-y-6">
      <div className="flex items-center gap-3">
        <div className="w-10 h-10 rounded-lg bg-primary/10 flex items-center justify-center">
          <Users className="h-5 w-5 text-primary" />
        </div>
        <div>
          <h2 className="text-xl font-semibold text-foreground">Profissionais</h2>
          <p className="text-sm text-muted-foreground">Você também atende pacientes nesta clínica?</p>
        </div>
      </div>

      {answer !== "yes" && (
        <div className="grid gap-3 sm:grid-cols-2">
          <button
            type="button"
            disabled={saving}
            onClick={() => choose(true)}
            className="rounded-lg border p-4 text-left hover:border-primary hover:bg-primary/5 transition-colors"
          >
            <Stethoscope className="h-5 w-5 text-primary mb-2" />
            <p className="font-medium text-foreground">Sim, também sou profissional</p>
            <p className="text-xs text-muted-foreground">Vou aparecer na agenda e completar meu cadastro.</p>
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => choose(false)}
            className="rounded-lg border p-4 text-left hover:border-primary hover:bg-primary/5 transition-colors"
          >
            <Briefcase className="h-5 w-5 text-muted-foreground mb-2" />
            <p className="font-medium text-foreground">Não, apenas administro a clínica</p>
            <p className="text-xs text-muted-foreground">Não apareço na agenda nem no agendamento online.</p>
          </button>
        </div>
      )}
      {saving && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}

      {answer === "yes" && professionalId && clinicId && (
        <ProfessionalProfileEditor professionalId={professionalId} clinicId={clinicId} mode="admin" onSaved={onNext} />
      )}

      <Alert className="border-primary/30 bg-primary/5">
        <Info className="h-4 w-4 text-primary" />
        <AlertDescription className="text-foreground text-sm">
          Outros profissionais e usuários podem ser adicionados em <strong>Configurações → Usuários & Permissões</strong>.
          Você pode alterar sua resposta depois em <strong>Meu cadastro profissional</strong>.
        </AlertDescription>
      </Alert>

      <div className="flex justify-between pt-4">
        <Button variant="outline" onClick={onBack}>
          <ArrowLeft className="mr-2 h-4 w-4" /> Voltar
        </Button>
        <Button variant="ghost" onClick={onNext}>
          Pular etapa <ArrowRight className="ml-2 h-4 w-4" />
        </Button>
      </div>
    </motion.div>
  );
}
