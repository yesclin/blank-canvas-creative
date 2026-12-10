import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { MessageCircle, Mail, Smartphone, Pill } from "lucide-react";
import { WhatsAppUazapiManager } from "@/components/integrations/whatsapp/WhatsAppUazapiManager";

export default function ConfigIntegracoes() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">Integrações</h1>
        <p className="text-muted-foreground">Configure os canais de comunicação e os serviços conectados da sua clínica</p>
      </div>

      <Tabs defaultValue="whatsapp" className="space-y-4">
        <TabsList>
          <TabsTrigger value="whatsapp" className="flex items-center gap-2">
            <MessageCircle className="h-4 w-4" />
            WhatsApp
          </TabsTrigger>
          <TabsTrigger value="memed" className="flex items-center gap-2">
            <Pill className="h-4 w-4" />
            Prescrição digital
          </TabsTrigger>
          <TabsTrigger value="email" disabled className="flex items-center gap-2">
            <Mail className="h-4 w-4" />
            E-mail
            <Badge variant="outline" className="ml-1 text-xs">Em breve</Badge>
          </TabsTrigger>
          <TabsTrigger value="sms" disabled className="flex items-center gap-2">
            <Smartphone className="h-4 w-4" />
            SMS
            <Badge variant="outline" className="ml-1 text-xs">Em breve</Badge>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="whatsapp">
          <WhatsAppUazapiManager />
        </TabsContent>
        <TabsContent value="memed">
          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <CardTitle>Prescrição digital Memed</CardTitle>
                <Badge variant="outline">Homologação</Badge>
              </div>
              <CardDescription>
                Integração disponível somente para clínicas explicitamente habilitadas nesta etapa de testes.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-sm text-muted-foreground">
              <p>
                A disponibilidade da sua clínica e os dados obrigatórios do prescritor são verificados no prontuário,
                em <strong className="text-foreground">Prescrições</strong>. Se a integração não estiver habilitada,
                a própria tela informará isso e a prescrição manual continuará disponível.
              </p>
              <p>
                Nenhuma ativação em produção é feita nesta tela. O uso em homologação depende de cadastro profissional
                completo e de liberação específica para a clínica.
              </p>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
