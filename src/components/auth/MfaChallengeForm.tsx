import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { AlertCircle, Loader2, ShieldCheck } from "lucide-react";
import { verifyMfaCode } from "@/hooks/useMfa";

type Props = {
  factorId: string;
  onVerified: () => void;
  onCancel?: () => void;
};

export function MfaChallengeForm({ factorId, onVerified, onCancel }: Props) {
  const [code, setCode] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (verifying || code.length !== 6) return;
    setVerifying(true);
    setError(null);
    const result = await verifyMfaCode(factorId, code);
    setVerifying(false);
    if (!result.ok) {
      setCode("");
      setError(result.message ?? "Código inválido.");
      return;
    }
    onVerified();
  };

  return (
    <Card className="w-full max-w-md">
      <CardHeader className="space-y-2">
        <div className="flex items-center gap-2 text-primary">
          <ShieldCheck className="h-5 w-5" />
          <CardTitle className="text-lg">Verificação em 2 etapas</CardTitle>
        </div>
        <CardDescription>
          Digite o código de 6 dígitos do seu app autenticador para concluir o acesso.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {error && (
          <div className="mb-4 flex items-start gap-3 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
            <span>{error}</span>
          </div>
        )}
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="mfa-challenge-code">Código de 6 dígitos</Label>
            <Input
              id="mfa-challenge-code"
              autoFocus
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="000000"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              className="h-12 tracking-[0.4em]"
            />
          </div>
          <Button type="submit" className="w-full" size="lg" disabled={verifying || code.length !== 6}>
            {verifying && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Confirmar código
          </Button>
          {onCancel && (
            <Button type="button" variant="ghost" className="w-full" onClick={onCancel} disabled={verifying}>
              Sair e entrar com outra conta
            </Button>
          )}
        </form>
      </CardContent>
    </Card>
  );
}
