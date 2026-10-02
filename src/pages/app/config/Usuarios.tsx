import { useState, useEffect, useCallback } from "react";
import {
  UserCog, Plus, Search, Edit, RotateCcw, ToggleLeft, ToggleRight,
  Shield, AlertCircle, Crown, Loader2, Users, CheckCircle2, XCircle,
  Mail, Clock, Send, RefreshCw, X, History, Save, Copy, MailX, MailCheck, CalendarClock
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Label } from "@/components/ui/label";

import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Separator } from "@/components/ui/separator";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PermissionsManager } from "@/components/permissions/PermissionsManager";
import { UserAuditLog } from "@/components/config/UserAuditLog";
import { SystemAuditLog } from "@/components/config/SystemAuditLog";
import { useClinicUsers, ClinicUser } from "@/hooks/useClinicUsers";
import { useUserInvitations } from "@/hooks/useUserInvitations";
import { useSpecialties } from "@/hooks/useSpecialties";
import { usePlanLimitGate } from "@/hooks/usePlanLimitGate";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Tooltip, TooltipContent, TooltipProvider, TooltipTrigger,
} from "@/components/ui/tooltip";
import { formatDistanceToNow, format, differenceInCalendarDays } from "date-fns";
import { ptBR } from "date-fns/locale";

type DeliveryStatus = "pending" | "sent" | "email_failed" | "accepted" | "expired" | "cancelled";

const deliveryStatusMeta: Record<DeliveryStatus, { label: string; className: string; Icon: typeof Mail }> = {
  pending:      { label: "Pendente",       className: "bg-amber-500/10 text-amber-600 border-amber-500/20",   Icon: Clock },
  sent:         { label: "Enviado",        className: "bg-emerald-500/10 text-emerald-600 border-emerald-500/20", Icon: MailCheck },
  email_failed: { label: "Falha no e-mail", className: "bg-destructive/10 text-destructive border-destructive/20", Icon: MailX },
  accepted:     { label: "Aceito",         className: "bg-primary/10 text-primary border-primary/20",         Icon: CheckCircle2 },
  expired:      { label: "Expirado",       className: "bg-muted text-muted-foreground border-border",         Icon: CalendarClock },
  cancelled:    { label: "Cancelado",      className: "bg-muted text-muted-foreground border-border",         Icon: XCircle },
};
import {
  UserTypeSelector, UserType, ProfessionalFields, ProfessionalColorField, ProfessionalProfileEditor,
  GranularPermissions, getDefaultPermissions, ModuleAction,
} from "@/components/config/users";

const roleLabels: Record<string, string> = {
  owner: "Proprietário",
  admin: "Administrador",
  profissional: "Profissional",
  recepcionista: "Recepção",
};

const roleColors: Record<string, string> = {
  owner: "bg-amber-500/10 text-amber-600 border-amber-500/20",
  admin: "bg-primary/10 text-primary border-primary/20",
  profissional: "bg-emerald-500/10 text-emerald-600 border-emerald-500/20",
  recepcionista: "bg-blue-500/10 text-blue-600 border-blue-500/20",
};

interface NewUserFormState {
  full_name: string;
  email: string;
  userRole: string;
  userType: UserType;
  professionalType: string;
  registrationNumber: string;
  selectedSpecialtyIds: string[];
  primarySpecialtyId: string;
  council: string;
  councilState: string;
  rqe: string;
  permissions: Record<string, ModuleAction[]>;
}

const initialFormState: NewUserFormState = {
  full_name: "",
  email: "",
  userRole: "",
  userType: "administrative",
  professionalType: "",
  registrationNumber: "",
  selectedSpecialtyIds: [],
  primarySpecialtyId: "",
  council: "",
  councilState: "",
  rqe: "",
  permissions: {},
};

export default function ConfigUsuarios() {
  const [search, setSearch] = useState("");
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<ClinicUser | null>(null);
  const [isEditDialogOpen, setIsEditDialogOpen] = useState(false);
  const [editForm, setEditForm] = useState({ full_name: "", email: "" });
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  // Profissional vinculado ao usuário em edição (para editar a cor da Agenda)
  const [editProfessional, setEditProfessional] = useState<{ id: string; color: string | null } | null>(null);
  const [editColor, setEditColor] = useState<string | null>(null);
  const [isLoadingProfessional, setIsLoadingProfessional] = useState(false);
  const [profileEditorId, setProfileEditorId] = useState<string | null>(null);
  const [resetUser, setResetUser] = useState<ClinicUser | null>(null);
  const [isSendingReset, setIsSendingReset] = useState(false);
  const [newUserForm, setNewUserForm] = useState<NewUserFormState>(initialFormState);
  const queryClient = useQueryClient();


  const { 
    users, 
    currentUser, 
    clinicId,
    isLoading, 
    error,
    activeUsersCount, 
    maxUsers, 
    canCreateUser,
    isAdmin,
    isOwner,
    canManageUsers,
    toggleUserStatus,
    refetch,
  } = useClinicUsers();

  const {
    pendingInvitations,
    isSending,
    fetchInvitations,
    sendInvite,
    cancelInvite,
    resendInvite,
  } = useUserInvitations(clinicId);

  const { data: specialties = [], isLoading: loadingSpecialties } = useSpecialties();
  const { ensureCanCreate } = usePlanLimitGate();

  // Fetch invitations when clinicId is available
  useEffect(() => {
    if (clinicId) {
      fetchInvitations();
    }
  }, [clinicId, fetchInvitations]);

  const filteredUsers = users.filter((user) =>
    user.full_name.toLowerCase().includes(search.toLowerCase()) ||
    user.email.toLowerCase().includes(search.toLowerCase())
  );

  const toggleSpecialty = useCallback((specialtyId: string) => {
    setNewUserForm((prev) => ({
      ...prev,
      selectedSpecialtyIds: prev.selectedSpecialtyIds.includes(specialtyId)
        ? prev.selectedSpecialtyIds.filter((id) => id !== specialtyId)
        : [...prev.selectedSpecialtyIds, specialtyId],
    }));
  }, []);

  const togglePermissionAction = useCallback((module: string, action: ModuleAction) => {
    setNewUserForm((prev) => {
      const current = prev.permissions[module] || [];
      const hasAction = current.includes(action);
      return {
        ...prev,
        permissions: {
          ...prev.permissions,
          [module]: hasAction
            ? current.filter((a) => a !== action)
            : [...current, action],
        },
      };
    });
  }, []);

  const togglePermissionModule = useCallback((module: string, enabled: boolean) => {
    setNewUserForm((prev) => {
      if (enabled) {
        // Enable with default view permission
        return {
          ...prev,
          permissions: { ...prev.permissions, [module]: ["view"] },
        };
      }
      // Remove module permissions
      const { [module]: _, ...rest } = prev.permissions;
      return { ...prev, permissions: rest };
    });
  }, []);

  const handleUserTypeChange = useCallback((userType: UserType) => {
    const defaultPerms = getDefaultPermissions(userType);
    let suggestedRole = "";

    if (userType === "administrative") {
      suggestedRole = "recepcionista";
    } else if (userType === "professional") {
      suggestedRole = "profissional";
    } else {
      suggestedRole = "admin";
    }

    setNewUserForm((prev) => ({
      ...prev,
      userType,
      userRole: suggestedRole,
      permissions: defaultPerms,
      // Clear professional fields if switching away
      ...(userType === "administrative" && {
        professionalType: "",
        registrationNumber: "",
        selectedSpecialtyIds: [],
        primarySpecialtyId: "",
        council: "",
        councilState: "",
        rqe: "",
      }),
    }));
  }, []);

  const resetForm = useCallback(() => {
    setNewUserForm(initialFormState);
  }, []);

  const refetchSpecialties = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["specialties", clinicId] });
  }, [queryClient, clinicId]);

  const isProfessional = newUserForm.userType === "professional" || newUserForm.userType === "hybrid";

  const handleCreateUser = async () => {
    // Validate form
    if (!newUserForm.full_name || !newUserForm.email || !newUserForm.userRole) {
      toast.error("Preencha todos os campos obrigatórios");
      return;
    }

    // Validate email format
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(newUserForm.email)) {
      toast.error("E-mail inválido");
      return;
    }

    // Validate professional data
    if (isProfessional) {
      if (newUserForm.selectedSpecialtyIds.length === 0) {
        toast.error("Selecione pelo menos uma especialidade para o profissional");
        return;
      }
      // Conselho é definido pelo tipo de profissional
      if (!newUserForm.professionalType) {
        toast.error("Selecione o tipo de profissional");
        return;
      }
      const { getCouncilRuleByProfessionalType } = await import("@/constants/specialtyCouncilMap");
      const rule = getCouncilRuleByProfessionalType(newUserForm.professionalType);
      const councilApplies =
        rule.suggested !== "NAO_SE_APLICA" && newUserForm.council !== "NAO_SE_APLICA";
      if (rule.required && councilApplies) {
        if (!newUserForm.registrationNumber.trim()) {
          toast.error("Informe o número de registro profissional");
          return;
        }
        if (!newUserForm.councilState) {
          toast.error("Informe a UF do conselho profissional");
          return;
        }
      }

    }

    // Bloqueio por limite do plano (apenas para profissionais)
    if (isProfessional) {
      const allowed = await ensureCanCreate('professionals');
      if (!allowed) return;
    }

    // Convert granular permissions to simple array for the API
    const permissionKeys = Object.keys(newUserForm.permissions).filter(
      (key) => newUserForm.permissions[key]?.length > 0
    );

    const success = await sendInvite({
      email: newUserForm.email,
      fullName: newUserForm.full_name,
      role: newUserForm.userRole,
      permissions: permissionKeys,
      // Professional data
      isProfessional,
      professionalType: newUserForm.professionalType || undefined,
      registrationNumber: newUserForm.registrationNumber || undefined,
      specialtyIds: isProfessional ? newUserForm.selectedSpecialtyIds : undefined,
      primarySpecialtyId: newUserForm.primarySpecialtyId || undefined,
      council: newUserForm.council || undefined,
      councilState: newUserForm.councilState || undefined,
      rqe: newUserForm.rqe || undefined,
    });

    if (success) {
      setIsDialogOpen(false);
      resetForm();
    }
  };

  const handleToggleStatus = async (userId: string) => {
    await toggleUserStatus(userId);
  };

  const handleSendPasswordReset = async () => {
    if (!resetUser) return;
    const email = resetUser.email?.trim();
    if (!email) {
      toast.error("Este usuário não possui e-mail cadastrado. Cadastre um e-mail antes de redefinir a senha.");
      return;
    }

    setIsSendingReset(true);
    try {
      const { data, error: fnError } = await supabase.functions.invoke("send-password-reset", {
        body: { email },
      });

      if (fnError) throw fnError;
      if (data && (data as { error?: string }).error) {
        throw new Error((data as { error?: string }).error);
      }

      toast.success("E-mail de redefinição enviado com sucesso");
      setResetUser(null);
    } catch (err) {
      console.error("[Usuarios] Falha ao enviar redefinição de senha:", err);
      const message = err instanceof Error ? err.message : "Erro desconhecido";
      toast.error(`Não foi possível enviar o e-mail de redefinição. ${message}`);
    } finally {
      setIsSendingReset(false);
    }
  };


  const handleEditUser = async (user: ClinicUser) => {
    setEditingUser(user);
    setEditForm({ full_name: user.full_name, email: user.email || "" });
    setEditProfessional(null);
    setEditColor(null);
    setIsEditDialogOpen(true);

    if (!clinicId) return;
    setIsLoadingProfessional(true);
    try {
      const { data, error: profError } = await supabase
        .from("professionals")
        .select("id, color")
        .eq("clinic_id", clinicId)
        .eq("user_id", user.user_id)
        .limit(1)
        .maybeSingle();

      if (profError) throw profError;
      if (data) {
        setEditProfessional({ id: data.id, color: data.color ?? null });
        setEditColor(data.color ?? null);
      }
    } catch (err) {
      console.error("[Usuarios] Falha ao carregar profissional:", err);
    } finally {
      setIsLoadingProfessional(false);
    }
  };

  const handleSaveEdit = async () => {
    if (!editingUser) return;
    if (!editForm.full_name.trim()) {
      toast.error("Nome é obrigatório");
      return;
    }

    setIsSavingEdit(true);
    try {
      const { error } = await supabase
        .from("profiles")
        .update({ full_name: editForm.full_name.trim() })
        .eq("user_id", editingUser.user_id);

      if (error) throw error;

      // Cor na Agenda (apenas quando o usuário é um profissional e a cor mudou)
      if (editProfessional && editColor && editColor !== editProfessional.color) {
        const { error: colorError } = await supabase
          .from("professionals")
          .update({ color: editColor })
          .eq("id", editProfessional.id)
          .eq("clinic_id", clinicId!);

        if (colorError) throw colorError;

        queryClient.invalidateQueries({ queryKey: ["professionals"] });
        queryClient.invalidateQueries({ queryKey: ["appointments"] });
      }

      toast.success("Dados atualizados com sucesso");
      setIsEditDialogOpen(false);
      setEditingUser(null);
      setEditProfessional(null);
      setEditColor(null);
      refetch();
    } catch (err) {
      console.error("Error updating user:", err);
      toast.error("Erro ao atualizar dados do usuário");
    } finally {
      setIsSavingEdit(false);
    }
  };

  const getInitials = (name: string) => {
    return name
      .split(" ")
      .map((n) => n[0])
      .join("")
      .toUpperCase()
      .slice(0, 2);
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="text-center space-y-3">
          <Loader2 className="h-8 w-8 animate-spin mx-auto text-primary" />
          <p className="text-muted-foreground">Carregando usuários...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
            <UserCog className="h-6 w-6 text-primary" />
            Usuários & Permissões
          </h1>
          <p className="text-muted-foreground mt-1">
            Gerencie os usuários e controle de acesso da clínica
          </p>
        </div>
        
        {currentUser && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground bg-muted/50 px-3 py-2 rounded-lg">
            <span>Você está logado como</span>
            <Badge variant="outline" className={roleColors[currentUser.role]}>
              {roleLabels[currentUser.role]}
            </Badge>
          </div>
        )}
      </div>

      <Tabs defaultValue="users" className="space-y-4">
        <TabsList>
          <TabsTrigger value="users" className="gap-2">
            <Users className="h-4 w-4" />
            Usuários
          </TabsTrigger>
          <TabsTrigger value="permissions" className="gap-2">
            <Shield className="h-4 w-4" />
            Permissões por Módulo
          </TabsTrigger>
          <TabsTrigger value="audit" className="gap-2">
            <History className="h-4 w-4" />
            Auditoria de usuários
          </TabsTrigger>
          <TabsTrigger value="system-audit" className="gap-2">
            <History className="h-4 w-4" />
            Auditoria do sistema
          </TabsTrigger>
        </TabsList>

        <TabsContent value="users" className="space-y-4">
          <div className="flex items-center justify-between">
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <div>
                    <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
                      <DialogTrigger asChild>
                        <Button disabled={!canCreateUser || !canManageUsers}>
                          <Plus className="h-4 w-4 mr-2" />
                          Novo Usuário
                        </Button>
                      </DialogTrigger>
                      <DialogContent className="sm:max-w-[550px] max-h-[90vh] overflow-y-auto">
                        <DialogHeader>
                          <DialogTitle>Novo Usuário</DialogTitle>
                          <DialogDescription>
                            Cadastre um novo usuário para a clínica. {maxUsers == null ? 'Seu plano não limita a quantidade de usuários ativos.' : `Limite: ${maxUsers} usuários ativos.`}
                          </DialogDescription>
                        </DialogHeader>
                        <div className="grid gap-4 py-4">
                          <div className="grid gap-2">
                            <Label htmlFor="name">Nome Completo *</Label>
                            <Input 
                              id="name" 
                              placeholder="Nome do usuário" 
                              value={newUserForm.full_name}
                              onChange={(e) => setNewUserForm(prev => ({ ...prev, full_name: e.target.value }))}
                            />
                          </div>
                          <div className="grid gap-2">
                            <Label htmlFor="email">E-mail *</Label>
                            <Input 
                              id="email" 
                              type="email" 
                              placeholder="email@exemplo.com" 
                              value={newUserForm.email}
                              onChange={(e) => setNewUserForm(prev => ({ ...prev, email: e.target.value }))}
                            />
                          </div>
                          {/* User Type Selection */}
                          <UserTypeSelector
                            value={newUserForm.userType}
                            onChange={handleUserTypeChange}
                          />

                          <div className="grid gap-2">
                            <Label htmlFor="role">Perfil do Sistema *</Label>
                            <Select
                              value={newUserForm.userRole}
                              onValueChange={(value) => setNewUserForm(prev => ({ ...prev, userRole: value }))}
                            >
                              <SelectTrigger>
                                <SelectValue placeholder="Selecione o perfil" />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="admin">Administrador</SelectItem>
                                <SelectItem value="profissional">Profissional</SelectItem>
                                <SelectItem value="recepcionista">Recepção</SelectItem>
                              </SelectContent>
                            </Select>
                            <p className="text-xs text-muted-foreground">
                              Define o nível de acesso base. Permissões podem ser ajustadas abaixo.
                            </p>
                          </div>

                          {/* Professional Fields (shown for professional or hybrid) */}
                          {isProfessional && (
                            <>
                              <Separator />
                              <ProfessionalFields
                                professionalType={newUserForm.professionalType}
                                onProfessionalTypeChange={(v) => setNewUserForm(prev => ({ ...prev, professionalType: v }))}
                                registrationNumber={newUserForm.registrationNumber}
                                onRegistrationNumberChange={(v) => setNewUserForm(prev => ({ ...prev, registrationNumber: v }))}
                                selectedSpecialtyIds={newUserForm.selectedSpecialtyIds}
                                onToggleSpecialty={toggleSpecialty}
                                specialties={specialties}
                                loadingSpecialties={loadingSpecialties}
                                clinicId={clinicId}
                                onSpecialtyAdded={refetchSpecialties}
                                primarySpecialtyId={newUserForm.primarySpecialtyId}
                                onPrimarySpecialtyChange={(v) => setNewUserForm(prev => ({ ...prev, primarySpecialtyId: v }))}
                                council={newUserForm.council}
                                onCouncilChange={(v) => setNewUserForm(prev => ({ ...prev, council: v }))}
                                councilState={newUserForm.councilState}
                                onCouncilStateChange={(v) => setNewUserForm(prev => ({ ...prev, councilState: v }))}
                                rqe={newUserForm.rqe}
                                onRqeChange={(v) => setNewUserForm(prev => ({ ...prev, rqe: v }))}
                              />
                            </>
                          )}

                          <Separator />

                          {/* Granular Permissions */}
                          <GranularPermissions
                            userType={newUserForm.userType}
                            userRole={newUserForm.userRole}
                            permissions={newUserForm.permissions}
                            onToggleAction={togglePermissionAction}
                            onToggleModule={togglePermissionModule}
                          />
                        </div>
                        <DialogFooter>
                          <Button variant="outline" onClick={() => { setIsDialogOpen(false); resetForm(); }} disabled={isSending}>
                            Cancelar
                          </Button>
                          <Button onClick={handleCreateUser} disabled={isSending}>
                            {isSending ? (
                              <>
                                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                                Enviando...
                              </>
                            ) : (
                              <>
                                <Send className="h-4 w-4 mr-2" />
                                Enviar Convite
                              </>
                            )}
                          </Button>
                        </DialogFooter>
                      </DialogContent>
                    </Dialog>
                  </div>
                </TooltipTrigger>
                {!canManageUsers && (
                  <TooltipContent>
                    <p>Apenas o proprietário pode criar usuários</p>
                  </TooltipContent>
                )}
                {!canCreateUser && canManageUsers && (
                  <TooltipContent>
                    <p>Limite de {maxUsers} usuários ativos atingido</p>
                  </TooltipContent>
                )}
              </Tooltip>
            </TooltipProvider>
          </div>

          {!canCreateUser && (
            <Alert>
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>
                Limite de {maxUsers} usuários ativos atingido neste plano. 
                Desative um usuário para adicionar outro ou entre em contato para upgrade.
              </AlertDescription>
            </Alert>
          )}

          {error && (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {/* Pending Invitations */}
          {pendingInvitations.length > 0 && (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base flex items-center gap-2">
                  <Clock className="h-4 w-4 text-muted-foreground" />
                  Convites Pendentes ({pendingInvitations.length})
                </CardTitle>
                <CardDescription>
                  Convites enviados aguardando aceitação
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="space-y-2">
                  {pendingInvitations.map((invitation) => {
                    const delivery = (invitation.delivery_status ?? "pending") as DeliveryStatus;
                    const meta = deliveryStatusMeta[delivery];
                    const StatusIcon = meta.Icon;
                    const expiresDate = invitation.expires_at ? new Date(invitation.expires_at) : null;
                    const daysToExpire = expiresDate
                      ? differenceInCalendarDays(expiresDate, new Date())
                      : null;
                    const isExpired = daysToExpire !== null && daysToExpire < 0;
                    const isExpiringSoon = daysToExpire !== null && daysToExpire >= 0 && daysToExpire <= 2;

                    return (
                      <div
                        key={invitation.id}
                        className="p-3 rounded-lg border bg-muted/30 space-y-2"
                      >
                        <div className="flex items-center justify-between gap-3 flex-wrap">
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="bg-amber-500/10 p-2 rounded-full shrink-0">
                              <Mail className="h-4 w-4 text-amber-600" />
                            </div>
                            <div className="min-w-0">
                              <p className="font-medium text-sm truncate">{invitation.full_name}</p>
                              <p className="text-xs text-muted-foreground truncate">{invitation.email}</p>
                            </div>
                            <Badge variant="outline" className={roleColors[invitation.role]}>
                              {roleLabels[invitation.role]}
                            </Badge>
                            <Badge variant="outline" className={`${meta.className} gap-1`}>
                              <StatusIcon className="h-3 w-3" />
                              {meta.label}
                            </Badge>
                          </div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <div className="flex flex-col items-end text-xs text-muted-foreground">
                              <span>
                                Enviado {formatDistanceToNow(new Date(invitation.created_at), {
                                  addSuffix: true,
                                  locale: ptBR,
                                })}
                              </span>
                              {expiresDate && (
                                <TooltipProvider>
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <span
                                        className={
                                          isExpired
                                            ? "text-destructive font-medium"
                                            : isExpiringSoon
                                            ? "text-amber-600 font-medium"
                                            : ""
                                        }
                                      >
                                        {isExpired
                                          ? "Expirado"
                                          : `Expira em ${formatDistanceToNow(expiresDate, { locale: ptBR })}`}
                                      </span>
                                    </TooltipTrigger>
                                    <TooltipContent>
                                      {format(expiresDate, "dd/MM/yyyy 'às' HH:mm", { locale: ptBR })}
                                    </TooltipContent>
                                  </Tooltip>
                                </TooltipProvider>
                              )}
                            </div>
                            <TooltipProvider>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    onClick={() => resendInvite(invitation)}
                                    disabled={isSending}
                                  >
                                    <RefreshCw className="h-4 w-4" />
                                  </Button>
                                </TooltipTrigger>
                                <TooltipContent>Reenviar convite</TooltipContent>
                              </Tooltip>
                            </TooltipProvider>
                            <TooltipProvider>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    onClick={() => cancelInvite(invitation.id)}
                                  >
                                    <X className="h-4 w-4" />
                                  </Button>
                                </TooltipTrigger>
                                <TooltipContent>Cancelar convite</TooltipContent>
                              </Tooltip>
                            </TooltipProvider>
                          </div>
                        </div>

                        {/* Link de aceite — visível quando o e-mail falhou para
                            permitir cópia manual; também exibido após envio
                            bem-sucedido na sessão atual para conveniência. */}
                        {invitation.accept_url && (
                          <div
                            className={`flex items-center gap-2 rounded-md border px-2 py-1.5 ${
                              delivery === "email_failed"
                                ? "border-destructive/30 bg-destructive/5"
                                : "border-border bg-background"
                            }`}
                          >
                            <Label className="text-[11px] font-medium text-muted-foreground shrink-0">
                              Link de aceite
                            </Label>
                            <Input
                              readOnly
                              value={invitation.accept_url}
                              onFocus={(e) => e.currentTarget.select()}
                              className="h-7 text-xs font-mono bg-transparent border-0 focus-visible:ring-0 px-1"
                            />
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 gap-1 shrink-0"
                              onClick={() => {
                                navigator.clipboard.writeText(invitation.accept_url!).then(
                                  () => toast.success("Link de aceite copiado"),
                                  () => toast.error("Não foi possível copiar")
                                );
                              }}
                            >
                              <Copy className="h-3.5 w-3.5" />
                              Copiar
                            </Button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <div className="relative flex-1 max-w-sm">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder="Buscar usuário..."
                    className="pl-9"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className="gap-1">
                    <Users className="h-3 w-3" />
                    {activeUsersCount}/{maxUsers == null ? '∞' : maxUsers} ativos
                  </Badge>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {users.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground">
                  <Users className="h-12 w-12 mx-auto mb-3 opacity-50" />
                  <p>Nenhum usuário encontrado</p>
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Usuário</TableHead>
                      <TableHead>Perfil</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Ações</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredUsers.map((user) => (
                      <TableRow key={user.id} className={user.user_id === currentUser?.user_id ? "bg-primary/5" : ""}>
                        <TableCell>
                          <div className="flex items-center gap-3">
                            <div className="relative">
                              <Avatar className="h-9 w-9">
                                <AvatarImage src={user.avatar_url || undefined} />
                                <AvatarFallback className="bg-primary/10 text-primary text-xs">
                                  {getInitials(user.full_name)}
                                </AvatarFallback>
                              </Avatar>
                              {user.is_primary_admin && (
                                <div className="absolute -top-1 -right-1 bg-amber-500 rounded-full p-0.5">
                                  <Crown className="h-2.5 w-2.5 text-white" />
                                </div>
                              )}
                            </div>
                            <div>
                              <div className="font-medium flex items-center gap-2">
                                {user.full_name}
                                {user.user_id === currentUser?.user_id && (
                                  <Badge variant="outline" className="text-[10px] h-4">
                                    Você
                                  </Badge>
                                )}
                              </div>
                              <div className="text-sm text-muted-foreground">
                                {user.email || "E-mail não disponível"}
                              </div>
                            </div>
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className={roleColors[user.role]}>
                            {user.is_primary_admin && <Crown className="h-3 w-3 mr-1" />}
                            {roleLabels[user.role]}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <Badge 
                            variant="outline"
                            className={user.is_active 
                              ? "bg-emerald-500/10 text-emerald-600 border-emerald-500/20" 
                              : "bg-muted text-muted-foreground"
                            }
                          >
                            {user.is_active ? (
                              <><CheckCircle2 className="h-3 w-3 mr-1" /> Ativo</>
                            ) : (
                              <><XCircle className="h-3 w-3 mr-1" /> Inativo</>
                            )}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-1">
                            <TooltipProvider>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                    <Button 
                                      variant="ghost" 
                                      size="icon" 
                                      disabled={!canManageUsers && user.user_id !== currentUser?.user_id}
                                      onClick={() => handleEditUser(user)}
                                  >
                                    <Edit className="h-4 w-4" />
                                  </Button>
                                </TooltipTrigger>
                                <TooltipContent>Editar usuário</TooltipContent>
                              </Tooltip>
                            </TooltipProvider>

                            <TooltipProvider>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                    <Button 
                                      variant="ghost" 
                                      size="icon" 
                                      disabled={!canManageUsers}
                                      onClick={() => setResetUser(user)}
                                  >
                                    <RotateCcw className="h-4 w-4" />
                                  </Button>

                                </TooltipTrigger>
                                <TooltipContent>Redefinir senha</TooltipContent>
                              </Tooltip>
                            </TooltipProvider>

                            {!user.is_primary_admin && (
                              <TooltipProvider>
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Button 
                                      variant="ghost" 
                                      size="icon" 
                                      onClick={() => handleToggleStatus(user.user_id)}
                                      disabled={!canManageUsers}
                                    >
                                      {user.is_active ? (
                                        <ToggleRight className="h-4 w-4 text-primary" />
                                      ) : (
                                        <ToggleLeft className="h-4 w-4" />
                                      )}
                                    </Button>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    {user.is_active ? "Desativar" : "Ativar"} usuário
                                  </TooltipContent>
                                </Tooltip>
                              </TooltipProvider>
                            )}

                            {user.is_primary_admin && (
                              <TooltipProvider>
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <div className="w-8 h-8 flex items-center justify-center">
                                      <Shield className="h-4 w-4 text-amber-500" />
                                    </div>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    Administrador principal não pode ser desativado
                                  </TooltipContent>
                                </Tooltip>
                              </TooltipProvider>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          {/* Owner info card */}
          {currentUser && isOwner && (
            <Card className="border-primary/20 bg-primary/5">
              <CardContent className="pt-4">
                <div className="flex items-start gap-3">
                  <Crown className="h-5 w-5 text-amber-500 mt-0.5" />
                  <div>
                    <h4 className="font-medium">Você é o Proprietário</h4>
                    <p className="text-sm text-muted-foreground mt-1">
                      Como proprietário, você tem controle total do sistema e pode gerenciar 
                      todos os usuários e permissões da clínica. Este perfil não pode ser alterado ou desativado.
                    </p>
                  </div>
                </div>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="permissions">
          <PermissionsManager />
        </TabsContent>

        <TabsContent value="audit">
          <UserAuditLog clinicId={clinicId} />
        </TabsContent>

        <TabsContent value="system-audit">
          <SystemAuditLog clinicId={clinicId} />
        </TabsContent>
      </Tabs>

      <Dialog open={!!profileEditorId} onOpenChange={(o) => !o && setProfileEditorId(null)}>
        <DialogContent className="sm:max-w-[640px] max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Cadastro profissional</DialogTitle>
            <DialogDescription>Dados de atendimento, conselho e dados privados.</DialogDescription>
          </DialogHeader>
          {profileEditorId && clinicId && (
            <ProfessionalProfileEditor
              professionalId={profileEditorId}
              clinicId={clinicId}
              mode="admin"
              onSaved={() => { setProfileEditorId(null); refetch(); }}
            />
          )}
        </DialogContent>
      </Dialog>

      {/* Edit User Dialog */}
      <Dialog open={isEditDialogOpen} onOpenChange={setIsEditDialogOpen}>
        <DialogContent className="sm:max-w-[450px]">
          <DialogHeader>
            <DialogTitle>Editar Usuário</DialogTitle>
            <DialogDescription>
              {editingUser?.role === "owner" 
                ? "Edite seus dados pessoais. Perfil e permissões não podem ser alterados."
                : "Edite os dados do usuário."}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="grid gap-2">
              <Label htmlFor="edit-name">Nome Completo *</Label>
              <Input
                id="edit-name"
                value={editForm.full_name}
                onChange={(e) => setEditForm(prev => ({ ...prev, full_name: e.target.value }))}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="edit-email">E-mail</Label>
              <Input
                id="edit-email"
                type="email"
                value={editForm.email}
                disabled
                className="opacity-60"
              />
              <p className="text-xs text-muted-foreground">
                O e-mail não pode ser alterado por aqui.
              </p>
            </div>

            {/* Show role as read-only */}
            {editingUser && (
              <div className="grid gap-2">
                <Label>Perfil</Label>
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className={roleColors[editingUser.role]}>
                    {editingUser.role === "owner" && <Crown className="h-3 w-3 mr-1" />}
                    {roleLabels[editingUser.role]}
                  </Badge>
                  {editingUser.role === "owner" && (
                    <span className="text-xs text-muted-foreground">
                      (não editável)
                    </span>
                  )}
                </div>
              </div>
            )}

            {isLoadingProfessional && (
              <p className="text-xs text-muted-foreground flex items-center gap-2">
                <Loader2 className="h-3 w-3 animate-spin" />
                Carregando dados do profissional...
              </p>
            )}

            {editProfessional && (
              <>
                <Separator />
                <ProfessionalColorField
                  value={editColor}
                  professionalId={editProfessional.id}
                  previewName={editForm.full_name || editingUser?.full_name}
                  onChange={setEditColor}
                  disabled={isSavingEdit || !canManageUsers}
                />
                {canManageUsers && (
                  <Button variant="outline" size="sm" className="w-fit" onClick={() => setProfileEditorId(editProfessional.id)}>
                    Editar cadastro profissional completo
                  </Button>
                )}
              </>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setIsEditDialogOpen(false)} disabled={isSavingEdit}>
              Cancelar
            </Button>
            <Button onClick={handleSaveEdit} disabled={isSavingEdit}>
              {isSavingEdit ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Salvando...
                </>
              ) : (
                <>
                  <Save className="h-4 w-4 mr-2" />
                  Salvar
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Confirmação de redefinição de senha */}
      <AlertDialog open={!!resetUser} onOpenChange={(open) => !open && setResetUser(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Redefinir senha</AlertDialogTitle>
            <AlertDialogDescription>
              Um e-mail com o link de redefinição de senha será enviado para{" "}
              <strong>{resetUser?.email || "e-mail não cadastrado"}</strong>
              {resetUser?.full_name ? ` (${resetUser.full_name})` : ""}. O link expira em 60 minutos.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isSendingReset}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                void handleSendPasswordReset();
              }}
              disabled={isSendingReset || !resetUser?.email}
            >
              {isSendingReset ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Enviando...
                </>
              ) : (
                "Enviar e-mail"
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>

  );
}
