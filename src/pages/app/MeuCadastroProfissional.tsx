import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { supabase } from "@/integrations/supabase/client";
import { useActiveClinicScope } from "@/hooks/useActiveClinicScope";
import { ProfessionalProfileEditor } from "@/components/config/users/ProfessionalProfileEditor";

export default function MeuCadastroProfissional() {
  const { scope } = useActiveClinicScope();
  const { userId, clinicId, role } = scope;
  const isAdmin = role === "owner" || role === "admin";

  const { data: professional, isLoading } = useQuery({
    queryKey: ["my-professional", clinicId, userId],
    enabled: !!clinicId && !!userId,
    queryFn: async () => {
      const { data } = await supabase
        .from("professionals")
        .select("id")
        .eq("clinic_id", clinicId!)
        .eq("user_id", userId!)
        .limit(1)
        .maybeSingle();
      return data;
    },
  });

  return (
    <div className="max-w-3xl mx-auto p-4 md:p-6">
      <Card>
        <CardHeader>
          <CardTitle>Meu cadastro profissional</CardTitle>
          <CardDescription>Seus dados como profissional desta clínica.</CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading || !clinicId ? (
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          ) : professional ? (
            <ProfessionalProfileEditor
              professionalId={professional.id}
              clinicId={clinicId}
              mode={isAdmin ? "admin" : "self"}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              Sua conta não possui cadastro profissional nesta clínica.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
