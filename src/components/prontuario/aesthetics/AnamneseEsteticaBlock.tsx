/**
 * ESTÉTICA - Anamnese Estética (Unified Selector)
 *
 * Manual save only — NO autosave.
 * Full lifecycle: draft → saved (editable window) → locked → signed → addendum
 * Advanced YesClin signature only — no legacy simple signature.
 */

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  Save,
  FileText,
  Lock,
  User,
  Printer,
  Download,
  Clock,
  Plus,
  Undo2,
  ShieldCheck,
  PenLine,
  FilePlus,
  Trash2,
  Ban,
  ArrowLeft,
} from 'lucide-react';
import { format, parseISO } from 'date-fns';
import { ptBR } from 'date-fns/locale';

import { useInstitutionalPdf } from '@/hooks/useInstitutionalPdf';
import { DynamicAnamneseRenderer } from './DynamicAnamneseRenderer';
import { StandardTemplateRenderer } from './StandardTemplateRenderer';
import { useDynamicAnamneseEstetica } from '@/hooks/aesthetics/useDynamicAnamneseEstetica';
import { ADVANCED_TEMPLATE_MAP } from '@/hooks/prontuario/estetica/esteticaAdvancedTemplates';
import {
  getCatalogEntry,
  getRendererKind,
  ESTETICA_TEMPLATE_CATALOG,
  CATEGORY_LABELS,
  type RendererKind,
  type TemplateCategory,
} from '@/hooks/prontuario/estetica/esteticaTemplateCatalog';
import type { DynamicFormValues } from './anamnese-fields/types';
import { useAnamnesisTemplatesV2, useAnamnesisRecords } from '@/hooks/useAnamnesisTemplatesV2';
import type { AnamnesisTemplateV2 } from '@/hooks/useAnamnesisTemplatesV2';
import { useAnamnesisEditability } from '@/hooks/prontuario/useAnamnesisEditability';
import { RecordEditLockBanner } from '@/components/prontuario/RecordEditLockBanner';
import { AddendumSection } from '@/components/prontuario/AddendumSection';
import { UnifiedSignatureWizard } from '@/components/signature/UnifiedSignatureWizard';
import type { SignableDocumentContext } from '@/hooks/useUnifiedDocumentSigning';
import { useClinicData } from '@/hooks/useClinicData';
import { supabase } from '@/integrations/supabase/client';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { cn } from '@/lib/utils';

// ─── Template classification using catalog ─────────────────────────
type TemplateKind = 'advanced' | 'standard' | 'incomplete';

function classifyTemplate(t: AnamnesisTemplateV2): TemplateKind {
  const kind = getRendererKind({ template_type: t.template_type, name: t.name });
  if (kind === 'dynamic') return 'advanced';
  if (t.structure && t.structure.length > 0) return 'standard';
  return 'incomplete';
}

function getTemplateCategory(t: AnamnesisTemplateV2): TemplateCategory {
  const entry = getCatalogEntry({ template_type: t.template_type, name: t.name });
  return entry?.category || 'procedural';
}

function getDisplayOrder(t: AnamnesisTemplateV2): number {
  const entry = getCatalogEntry({ template_type: t.template_type, name: t.name });
  return entry?.displayOrder ?? 99;
}

function kindLabel(kind: TemplateKind): string {
  switch (kind) {
    case 'advanced': return 'Avançado';
    case 'standard': return 'Padrão';
    case 'incomplete': return 'Incompleto';
  }
}

function kindBadgeClass(kind: TemplateKind): string {
  switch (kind) {
    case 'advanced': return 'bg-primary/10 text-primary border-primary/20';
    case 'standard': return 'bg-secondary text-secondary-foreground';
    case 'incomplete': return 'bg-destructive/10 text-destructive border-destructive/20';
  }
}

// ─── Editability status helpers ────────────────────────────────────
type AnamneseUiStatus = 'draft_local' | 'saved_editable' | 'locked' | 'signed' | 'discarded';

function resolveUiStatus(record: any | null, editability: ReturnType<typeof useAnamnesisEditability>): AnamneseUiStatus {
  if (!record) return 'draft_local';
  if (record.discarded_at || editability.status === 'discarded') return 'discarded';
  if (record.signed_at) return 'signed';
  if (editability.status === 'locked' || editability.status === 'addendum_only') return 'locked';
  if (editability.status === 'signed') return 'signed';
  return 'saved_editable';
}

// ─── Props ──────────────────────────────────────────────────────────
interface AnamneseEsteticaBlockProps {
  patientId: string | null;
  clinicId: string | null;
  appointmentId?: string | null;
  canEdit?: boolean;
  specialtyId?: string | null;
  procedureId?: string | null;
  patientName?: string;
  patientBirthDate?: string | null;
  patientPhone?: string | null;
  patientCpf?: string | null;
  professionalName?: string | null;
  professionalRegistration?: string | null;
  canExport?: boolean;
}

export function AnamneseEsteticaBlock({
  patientId,
  clinicId,
  appointmentId,
  canEdit = false,
  specialtyId,
  procedureId,
  patientName,
  patientBirthDate,
  patientPhone,
  patientCpf,
  professionalName,
  professionalRegistration,
  canExport = true,
}: AnamneseEsteticaBlockProps) {
  // ─── Template resolution ──────────────────────────────────────────
  const { templates: allTemplates, isLoading: loadingTemplates } = useAnamnesisTemplatesV2({
    specialtyId,
    activeOnly: true,
  });

  // ─── V2 Records ──────────────────────────────────────────────────
  const { records: v2Records } = useAnamnesisRecords(patientId, null, specialtyId);

  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null);
  const [isCreatingNew, setIsCreatingNew] = useState(false);
  const [restoringTemplates, setRestoringTemplates] = useState(false);
  const queryClient = useQueryClient();

  // Classify, filter incomplete, sort locked first then by catalog display order
  const selectableTemplates = useMemo(() => {
    return allTemplates
      .filter(t => classifyTemplate(t) !== 'incomplete')
      .sort((a, b) => {
        if (a.system_locked && !b.system_locked) return -1;
        if (!a.system_locked && b.system_locked) return 1;
        return getDisplayOrder(a) - getDisplayOrder(b);
      });
  }, [allTemplates]);

  // Active template:
  // - In CREATE mode: ONLY use the explicitly selected template (no auto-pick).
  //   This forces the user to choose a model before any record is created/loaded.
  // - In VIEW mode (selectedRecordId set): use the template of the selected record.
  // - In LIST mode (no record + no creation): no active template until user acts.
  const activeTemplate = useMemo(() => {
    if (!selectableTemplates.length) return null;
    if (selectedTemplateId) {
      const found = selectableTemplates.find(t => t.id === selectedTemplateId);
      if (found) return found;
    }
    return null;
  }, [selectableTemplates, selectedTemplateId]);

  const activeKind = activeTemplate ? classifyTemplate(activeTemplate) : null;

  // NOTE: Removed auto-selection of first/default template. The user must
  // explicitly pick a template via "Nova Anamnese" or by opening a record.

  // ─── Advanced dynamic pipeline ──────────────────────────────────
  const templateType = activeTemplate?.template_type || null;
  const isAdvanced = activeKind === 'advanced';

  const {
    record: dynamicRecord,
    fields: dynamicFields,
    loading: dynamicLoading,
    saving: dynamicSaving,
    saveResponses,
    refetch: refetchDynamic,
    isSigned: dynamicSigned,
  } = useDynamicAnamneseEstetica({
    patientId: isAdvanced ? patientId : null,
    appointmentId,
    templateId: isAdvanced ? activeTemplate?.id || null : null,
    templateVersionId: isAdvanced ? activeTemplate?.current_version_id || null : null,
    templateType,
    specialtyId,
    // In CREATE mode, do NOT fetch the latest existing record — start from a clean draft.
    skipFetch: isCreatingNew,
  });

  // ─── Standard template state (for legacy/standard templates) ────
  const [standardValues, setStandardValues] = useState<Record<string, unknown>>({});
  const [standardHasChanges, setStandardHasChanges] = useState(false);
  const [standardSaving, setStandardSaving] = useState(false);
  const [standardRecord, setStandardRecord] = useState<any>(null);
  const [standardLoading, setStandardLoading] = useState(false);

  // Load standard record when template changes — but NOT when creating new (clean draft).
  useEffect(() => {
    if (activeKind !== 'standard' || !patientId || !activeTemplate?.id || !clinicId || isCreatingNew) {
      setStandardRecord(null);
      setStandardValues({});
      return;
    }

    let cancelled = false;
    setStandardLoading(true);

    (async () => {
      try {
        const { supabase } = await import('@/integrations/supabase/client');
        const { data } = await supabase
          .from('anamnesis_records')
          .select('*')
          .eq('patient_id', patientId)
          .eq('clinic_id', clinicId)
          .eq('template_id', activeTemplate.id)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (!cancelled) {
          setStandardRecord(data);
          setStandardValues((data?.responses as Record<string, unknown>) || {});
          setStandardHasChanges(false);
        }
      } catch (err) {
        console.error('Error loading standard record:', err);
      } finally {
        if (!cancelled) setStandardLoading(false);
      }
    })();

    return () => { cancelled = true; };
  }, [activeKind, patientId, clinicId, activeTemplate?.id, isCreatingNew]);

  const handleStandardFieldChange = useCallback((fieldId: string, value: unknown) => {
    setStandardValues(prev => ({ ...prev, [fieldId]: value }));
    setStandardHasChanges(true);
  }, []);

  const handleStandardSave = useCallback(async () => {
    if (!patientId || !clinicId || !activeTemplate?.id) return;
    setStandardSaving(true);
    try {
      const { supabase } = await import('@/integrations/supabase/client');
      const { toast } = await import('sonner');
      const { data: userData } = await supabase.auth.getUser();
      if (!userData.user) throw new Error('Usuário não autenticado');

      const { data: professional } = await supabase
        .from('professionals')
        .select('id')
        .eq('user_id', userData.user.id)
        .eq('clinic_id', clinicId)
        .maybeSingle();

      const professionalId = professional?.id || userData.user.id;

      const { getEditWindowFields } = await import('@/hooks/prontuario/anamnesisEditWindowUtils');
      const editWindowFields = getEditWindowFields();

      if (standardRecord && !standardRecord.signed_at) {
        await supabase
          .from('anamnesis_records')
          .update({
            responses: standardValues as any,
            data: standardValues as any,
            updated_at: new Date().toISOString(),
            ...editWindowFields,
          })
          .eq('id', standardRecord.id);
        setStandardRecord((prev: any) => prev ? { ...prev, ...editWindowFields, updated_at: new Date().toISOString() } : prev);
        toast.success('Anamnese salva');
      } else {
        const { data } = await supabase
          .from('anamnesis_records')
          .insert({
            patient_id: patientId,
            clinic_id: clinicId,
            professional_id: professionalId,
            template_id: activeTemplate.id,
            template_version_id: activeTemplate.current_version_id,
            specialty_id: specialtyId,
            appointment_id: appointmentId || null,
            responses: standardValues as any,
            structure_snapshot: activeTemplate.structure as any,
            data: standardValues as any,
            status: 'rascunho',
            created_by: userData.user.id,
            ...editWindowFields,
          })
          .select()
          .single();
        setStandardRecord(data);
        toast.success('Anamnese criada');
      }
      setStandardHasChanges(false);
    } catch (err) {
      console.error('Error saving standard anamnese:', err);
      const { toast } = await import('sonner');
      toast.error('Erro ao salvar anamnese');
    } finally {
      setStandardSaving(false);
    }
  }, [patientId, clinicId, activeTemplate, standardValues, standardRecord, specialtyId, appointmentId]);

  // ─── Dynamic form state — NO AUTOSAVE ────────────────────────────
  const [dynamicValues, setDynamicValues] = useState<DynamicFormValues>({});
  const [dynamicHasChanges, setDynamicHasChanges] = useState(false);

  // Only hydrate from DB when record ID changes (new record loaded)
  const hydratedRecordIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (dynamicRecord?.responses && dynamicRecord.id !== hydratedRecordIdRef.current) {
      hydratedRecordIdRef.current = dynamicRecord.id;
      setDynamicValues(dynamicRecord.responses);
      setDynamicHasChanges(false);
    }
  }, [dynamicRecord]);

  // Field change — local only, NO autosave
  const handleDynamicFieldChange = useCallback((fieldId: string, value: unknown) => {
    setDynamicValues(prev => ({ ...prev, [fieldId]: value }));
    setDynamicHasChanges(true);
  }, []);

  // Explicit manual save
  const handleDynamicSave = useCallback(async () => {
    await saveResponses(dynamicValues);
    setDynamicHasChanges(false);
  }, [saveResponses, dynamicValues]);

  // Discard local changes
  const handleDiscard = useCallback(() => {
    if (isAdvanced && dynamicRecord?.responses) {
      setDynamicValues(dynamicRecord.responses);
      setDynamicHasChanges(false);
    } else if (!isAdvanced && standardRecord?.responses) {
      setStandardValues(standardRecord.responses as Record<string, unknown>);
      setStandardHasChanges(false);
    }
  }, [isAdvanced, dynamicRecord, standardRecord]);

  // ─── Editability / Lock / Sign ───────────────────────────────────
  const currentRecord = isAdvanced ? dynamicRecord : standardRecord;

  const editabilityRecord = useMemo(() => {
    if (!currentRecord) return null;
    return {
      id: currentRecord.id,
      created_at: currentRecord.created_at,
      signed_at: currentRecord.signed_at,
      saved_at: currentRecord.saved_at,
      edit_window_until: currentRecord.edit_window_until,
      locked_at: currentRecord.locked_at,
      status: currentRecord.status,
      discarded_at: currentRecord.discarded_at,
    };
  }, [currentRecord]);

  const anamnesisEditability = useAnamnesisEditability(editabilityRecord);
  const uiStatus = resolveUiStatus(currentRecord, anamnesisEditability);

  // Signature flow — Unified Advanced YesClin
  const { clinic } = useClinicData();
  const [showAdvancedSignDialog, setShowAdvancedSignDialog] = useState(false);
  const [signatureContext, setSignatureContext] = useState<SignableDocumentContext | null>(null);
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
  const [discardReason, setDiscardReason] = useState('');

  const handleSign = useCallback(async () => {
    if (!currentRecord || !patientId || !clinic?.id) return;
    const currentHasChanges = isAdvanced ? dynamicHasChanges : standardHasChanges;
    if (currentHasChanges) {
      const { toast } = await import('sonner');
      toast.error('Salve as alterações antes de assinar.');
      return;
    }
    setSignatureContext({
      document_type: 'anamnesis',
      document_id: currentRecord.id,
      patient_id: patientId,
      clinic_id: clinic.id,
      snapshot: (isAdvanced ? dynamicValues : standardValues) as Record<string, unknown>,
      professional_name: professionalName || 'Profissional',
    });
    setShowAdvancedSignDialog(true);
  }, [currentRecord, patientId, clinic?.id, isAdvanced, dynamicHasChanges, standardHasChanges, dynamicValues, standardValues, professionalName]);

  const handleSignatureCompleted = useCallback(() => {
    if (isAdvanced) {
      refetchDynamic();
    } else {
      setStandardRecord((prev: any) => prev ? { ...prev, signed_at: new Date().toISOString() } : prev);
    }
    setSignatureContext(null);
  }, [isAdvanced, refetchDynamic]);

  // ─── Unsaved changes guard ───────────────────────────────────────
  const [showUnsavedDialog, setShowUnsavedDialog] = useState(false);
  const pendingNavigationRef = useRef<(() => void) | null>(null);

  const currentHasChanges = isAdvanced ? dynamicHasChanges : standardHasChanges;
  const currentSaving = isAdvanced ? dynamicSaving : standardSaving;
  const currentSigned = uiStatus === 'signed';
  const currentLoading = isAdvanced ? dynamicLoading : standardLoading;
  const hasAnyRecord = !!currentRecord || v2Records.length > 0;
  const isFormReadonly = uiStatus === 'locked' || uiStatus === 'signed' || uiStatus === 'discarded';
  const isDiscarded = uiStatus === 'discarded';

  // Discard handler
  const handleDiscard2 = useCallback(async () => {
    if (!currentRecord || !discardReason.trim()) return;
    await anamnesisEditability.discardRecord(currentRecord.id, discardReason.trim());
    setShowDiscardConfirm(false);
    setDiscardReason('');
    // Refetch
    if (isAdvanced) {
      refetchDynamic();
    } else {
      setStandardRecord((prev: any) => prev ? { ...prev, discarded_at: new Date().toISOString(), discard_reason: discardReason.trim() } : prev);
    }
    const { toast } = await import('sonner');
    toast.success('Documento descartado.');
  }, [currentRecord, discardReason, anamnesisEditability, isAdvanced, refetchDynamic]);

  // Browser beforeunload guard
  useEffect(() => {
    if (!currentHasChanges) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [currentHasChanges]);

  // ─── PDF export — anamnesis-only, no facial map / filler / evolution data ──
  const { generateAnamnesisPdf, generating: exportingPdf } = useInstitutionalPdf();

  const handlePrint = useCallback(async () => {
    // Resolve the record actually open on screen. Priority:
    //   1. currentRecord (advanced/standard hook)
    //   2. v2Records entry matching selectedRecordId (when the typed hook
    //      hasn't hydrated or fetched a different "latest" record)
    //   3. v2Records[0] (only one anamnesis visible on screen)
    const fallbackV2 = selectedRecordId
      ? v2Records.find((r) => r.id === selectedRecordId)
      : (v2Records.length === 1 ? v2Records[0] : undefined);
    const effectiveRecord: any = currentRecord ?? fallbackV2 ?? null;

    if (!patientId || !effectiveRecord?.id) {
      const { toast } = await import('sonner');
      toast.error('Abra uma anamnese para gerar o PDF.');
      return;
    }

    const recordResponses = (effectiveRecord.responses ?? {}) as Record<string, unknown>;

    // Field structure: prefer persisted snapshot, else dynamic/template fallback.
    const snapshot = (effectiveRecord.structure_snapshot ?? null) as
      | Array<{ id: string; label: string; section?: string; type?: string }>
      | null;
    const fallbackFields = isAdvanced
      ? (dynamicFields as Array<{ id: string; label: string; section?: string; type?: string }>)
      : ((activeTemplate?.structure ?? []) as Array<{ id: string; label: string; section?: string; type?: string }>);
    const dynamicStructure = (snapshot && snapshot.length > 0) ? snapshot : fallbackFields;

    await generateAnamnesisPdf(
      {
        name: patientName || 'Paciente',
        cpf: patientCpf || undefined,
        birth_date: patientBirthDate || undefined,
        phone: patientPhone || undefined,
        id: patientId,
      },
      {
        id: effectiveRecord.id,
        structured_data: recordResponses,
        created_at: effectiveRecord.created_at,
        created_by_name: professionalName || undefined,
        template_id: effectiveRecord.template_id || activeTemplate?.id,
        template_name: activeTemplate?.name || effectiveRecord.template_name,
        signed_at: effectiveRecord.signed_at,
      },
      [],
      {
        name: professionalName || undefined,
        crm: professionalRegistration || undefined,
      },
      dynamicStructure,
    );
  }, [
    patientId,
    selectedRecordId,
    currentRecord,
    v2Records,
    isAdvanced,
    dynamicFields,
    activeTemplate,
    patientName,
    patientBirthDate,
    patientPhone,
    patientCpf,
    professionalName,
    professionalRegistration,
    generateAnamnesisPdf,
  ]);

  // Template change with unsaved guard.
  // IMPORTANT: when in CREATE mode, switching the template MUST keep
  // `isCreatingNew=true` so we don't fall back into the records list nor
  // open an existing record for the newly-picked template.
  const handleTemplateChange = useCallback((templateId: string) => {
    const apply = () => {
      setSelectedTemplateId(templateId);
      setDynamicValues({});
      setDynamicHasChanges(false);
      setStandardValues({});
      setStandardHasChanges(false);
      // Preserve isCreatingNew if currently creating; otherwise clear it.
      // (When viewing an existing record, the dropdown is disabled, so this
      // path only triggers from the empty state or the create flow.)
    };
    if (currentHasChanges) {
      pendingNavigationRef.current = apply;
      setShowUnsavedDialog(true);
      return;
    }
    apply();
  }, [currentHasChanges]);

  // ─── Explicit-flow handlers (Nova Anamnese / open existing / back) ──
  const handleNewAnamnesisClick = useCallback(() => {
    // Reset all state so we start a clean draft. The user MUST pick a
    // template via the selector before any record is created or loaded.
    setSelectedRecordId(null);
    setSelectedTemplateId(null);
    setDynamicValues({});
    setDynamicHasChanges(false);
    setStandardValues({});
    setStandardHasChanges(false);
    setStandardRecord(null);
    setIsCreatingNew(true);
  }, []);

  const handleTemplateSelectedForCreate = useCallback((templateId: string) => {
    setSelectedTemplateId(templateId);
    setDynamicValues({});
    setDynamicHasChanges(false);
    setStandardValues({});
    setStandardHasChanges(false);
    setStandardRecord(null);
    setIsCreatingNew(true);
  }, []);

  const handleOpenExistingAnamnesis = useCallback((recordId: string, templateId?: string | null) => {
    setIsCreatingNew(false);
    setSelectedRecordId(recordId);
    if (templateId) setSelectedTemplateId(templateId);
    setDynamicValues({});
    setDynamicHasChanges(false);
    setStandardValues({});
    setStandardHasChanges(false);
  }, []);

  const handleBackToList = useCallback(() => {
    setSelectedRecordId(null);
    setSelectedTemplateId(null);
    setIsCreatingNew(false);
    setDynamicValues({});
    setDynamicHasChanges(false);
    setStandardValues({});
    setStandardHasChanges(false);
    setStandardRecord(null);
  }, []);

  const handleUnsavedSaveAndLeave = useCallback(async () => {
    setShowUnsavedDialog(false);
    if (isAdvanced) {
      await handleDynamicSave();
    } else {
      await handleStandardSave();
    }
    pendingNavigationRef.current?.();
    pendingNavigationRef.current = null;
  }, [isAdvanced, handleDynamicSave, handleStandardSave]);

  const handleUnsavedLeave = useCallback(() => {
    setShowUnsavedDialog(false);
    setDynamicHasChanges(false);
    setStandardHasChanges(false);
    pendingNavigationRef.current?.();
    pendingNavigationRef.current = null;
  }, []);

  // NOTE: Removed auto-selection of v2Records[0]. Explicit click required to open a record.

  // ─── Loading ──────────────────────────────────────────────────────
  if (loadingTemplates) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (!patientId) {
    return (
      <Card>
        <CardContent className="py-12 text-center">
          <User className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
          <p className="text-muted-foreground">Selecione um paciente para visualizar a anamnese.</p>
        </CardContent>
      </Card>
    );
  }

  if (selectableTemplates.length === 0) {
    return (
      <Card className="border-dashed">
        <CardContent className="p-10 text-center">
          <FileText className="h-10 w-10 mx-auto mb-4 text-muted-foreground opacity-50" />
          <h3 className="font-semibold mb-2">Nenhum modelo de anamnese disponível</h3>
          <p className="text-sm text-muted-foreground mb-4">
            Não foram encontrados modelos de anamnese para a especialidade estética.
          </p>
          <Button
            variant="outline"
            size="sm"
            disabled={restoringTemplates}
            onClick={async () => {
              if (!clinicId) return;
              try {
                setRestoringTemplates(true);
                const { data, error } = await supabase.rpc('restore_system_anamnesis_templates', {
                  p_clinic_id: clinicId,
                  p_specialty_id: specialtyId ?? null,
                });
                if (error) throw error;
                await queryClient.invalidateQueries({ queryKey: ['anamnesis-templates-v2'] });
                toast.success(
                  data && Number(data) > 0
                    ? `${data} modelo(s) restaurado(s) com sucesso.`
                    : 'Modelos verificados — nenhum precisava ser restaurado.'
                );
              } catch (err) {
                console.error('Erro ao restaurar modelos:', err);
                toast.error('Não foi possível restaurar os modelos padrão.');
              } finally {
                setRestoringTemplates(false);
              }
            }}
          >
            {restoringTemplates ? 'Restaurando...' : 'Restaurar modelos padrão'}
          </Button>
        </CardContent>
      </Card>
    );
  }

  // ─── Template selector dropdown ──────────────────────────────────
  // - Disabled when viewing/editing an existing record (record's template is fixed).
  // - Active during CREATE mode and on the empty state.
  const renderTemplateSelector = () => {
    if (selectableTemplates.length <= 1) return null;
    const isViewingExisting = !!selectedRecordId && !isCreatingNew;

    const baseTemplates = selectableTemplates.filter(t => getTemplateCategory(t) === 'avaliacao_base');
    const proceduralTemplates = selectableTemplates.filter(t => getTemplateCategory(t) === 'procedural');

    const renderGroup = (label: string, templates: AnamnesisTemplateV2[], showBorder = false) => {
      if (!templates.length) return null;
      return (
        <>
          <div className={cn(
            "px-2 py-1 text-[10px] font-semibold text-muted-foreground uppercase tracking-wider",
            showBorder && "mt-1 border-t border-border"
          )}>
            {label}
          </div>
          {templates.map(t => (
            <SelectItem key={t.id} value={t.id}>
              <div className="flex items-center gap-2">
                <span className="truncate">{t.name}</span>
                {t.is_system && <Lock className="h-3 w-3 text-muted-foreground flex-shrink-0" />}
              </div>
            </SelectItem>
          ))}
        </>
      );
    };

    return (
      <Select
        value={selectedTemplateId || ''}
        onValueChange={handleTemplateChange}
        disabled={isViewingExisting}
      >
        <SelectTrigger className="w-72 h-8 text-xs">
          <SelectValue placeholder="Selecionar modelo..." />
        </SelectTrigger>
        <SelectContent>
          {renderGroup(CATEGORY_LABELS.avaliacao_base, baseTemplates)}
          {renderGroup(CATEGORY_LABELS.procedural, proceduralTemplates, baseTemplates.length > 0)}
        </SelectContent>
      </Select>
    );
  };

  // ─── Status badge ────────────────────────────────────────────────
  const renderStatusBadge = () => {
    switch (uiStatus) {
      case 'draft_local':
        if (currentHasChanges) {
          return (
            <Badge variant="outline" className="text-amber-600 border-amber-300 bg-amber-50 dark:bg-amber-950/30">
              Alterações não salvas
            </Badge>
          );
        }
        return null;
      case 'saved_editable':
        if (currentHasChanges) {
          return (
            <Badge variant="outline" className="text-amber-600 border-amber-300 bg-amber-50 dark:bg-amber-950/30">
              Alterações não salvas
            </Badge>
          );
        }
        return (
          <Badge variant="outline" className="text-emerald-600 border-emerald-300 bg-emerald-50 dark:bg-emerald-950/30">
            Salvo
          </Badge>
        );
      case 'locked':
        return (
          <Badge variant="outline" className="text-amber-700 border-amber-400 bg-amber-50 dark:bg-amber-950/30">
            <Lock className="h-3 w-3 mr-1" />
            Bloqueado
          </Badge>
        );
      case 'signed':
        return (
          <Badge variant="outline" className="text-blue-700 border-blue-300 bg-blue-50 dark:bg-blue-950/30">
            <ShieldCheck className="h-3 w-3 mr-1" />
            Assinado
          </Badge>
        );
      case 'discarded':
        return (
          <Badge variant="destructive">
            <Ban className="h-3 w-3 mr-1" />
            Descartado
          </Badge>
        );
    }
  };

  // ─── Action buttons ──────────────────────────────────────────────
  const renderActions = () => {
    const actions: React.ReactNode[] = [];

    // Template selector always
    const selector = renderTemplateSelector();
    if (selector) actions.push(<span key="selector">{selector}</span>);

    // PDF/Print for saved records
    if (canExport && currentRecord) {
      actions.push(
        <Button key="print" variant="outline" size="sm" onClick={handlePrint} disabled={exportingPdf}>
          <Printer className="h-4 w-4 mr-1.5" />
          {exportingPdf ? 'Gerando...' : 'Imprimir'}
        </Button>
      );
      actions.push(
        <Button key="pdf" variant="outline" size="sm" onClick={handlePrint} disabled={exportingPdf}>
          <Download className="h-4 w-4 mr-1.5" />
          PDF
        </Button>
      );
    }

    // STATE-DEPENDENT ACTIONS
    if (uiStatus === 'draft_local' || uiStatus === 'saved_editable') {
      // Discard button when there are unsaved changes
      if (currentHasChanges && currentRecord) {
        actions.push(
          <Button key="discard" variant="ghost" size="sm" onClick={handleDiscard}>
            <Undo2 className="h-4 w-4 mr-1.5" />
            Descartar
          </Button>
        );
      }

      // Save button
      if (canEdit) {
        actions.push(
          <Button
            key="save"
            size="sm"
            onClick={isAdvanced ? handleDynamicSave : handleStandardSave}
            disabled={currentSaving || !currentHasChanges}
          >
            <Save className="h-4 w-4 mr-1.5" />
            {currentSaving ? 'Salvando...' : 'Salvar'}
          </Button>
        );
      }

      // Sign button (only after save)
      if (currentRecord && !currentHasChanges) {
        actions.push(
          <Button key="sign" variant="outline" size="sm" onClick={handleSign}>
            <ShieldCheck className="h-4 w-4 mr-1.5" />
            Assinatura eletrônica simples
          </Button>
        );
      }
      // Discard document button (saved, not signed)
      if (anamnesisEditability.canDiscard) {
        actions.push(
          <Button key="discard-doc" variant="outline" size="sm" className="text-destructive border-destructive/30 hover:bg-destructive/10" onClick={() => setShowDiscardConfirm(true)}>
            <Trash2 className="h-4 w-4 mr-1.5" />
            Descartar documento
          </Button>
        );
      }
    }

    if (uiStatus === 'locked') {
      // Can still sign if not yet signed
      if (currentRecord) {
        actions.push(
          <Button key="sign" variant="outline" size="sm" onClick={handleSign}>
            <ShieldCheck className="h-4 w-4 mr-1.5" />
            Assinatura eletrônica simples
          </Button>
        );
      }
      // Discard document button (locked but not signed)
      if (anamnesisEditability.canDiscard) {
        actions.push(
          <Button key="discard-doc" variant="outline" size="sm" className="text-destructive border-destructive/30 hover:bg-destructive/10" onClick={() => setShowDiscardConfirm(true)}>
            <Trash2 className="h-4 w-4 mr-1.5" />
            Descartar documento
          </Button>
        );
      }
    }

    // Discarded: no actions except view

    return actions;
  };

  // ─── Empty state ─────────────────────────────────────────────────
  if (!hasAnyRecord && !isCreatingNew) {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-3">
            <FileText className="h-5 w-5 text-primary" />
            <h3 className="font-semibold">Anamnese Estética</h3>
          </div>
        </div>

        <Card className="border-dashed">
          <CardContent className="p-8 text-center">
            <FileText className="h-10 w-10 mx-auto mb-3 text-muted-foreground opacity-50" />
            <h3 className="font-semibold mb-3">Nenhuma anamnese registrada</h3>
            <p className="text-sm text-muted-foreground mb-4">
              Clique em "Nova Anamnese" para escolher o modelo e iniciar o registro.
            </p>
            {canEdit && (
              <div>
                <Button onClick={handleNewAnamnesisClick}>
                  <Plus className="h-4 w-4 mr-2" />
                  Nova Anamnese
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    );
  }

  // ─── CREATE MODE — TEMPLATE PICKER STEP ─────────────────────────
  // Triggered by "Nova Anamnese". User must explicitly pick a template
  // before any new draft is created. Existing/signed records are NEVER
  // shown or reused here.
  if (isCreatingNew && !selectedTemplateId) {
    return (
      <div className="space-y-4">
        {v2Records.length > 0 && (
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9 w-9 shrink-0 px-0"
              onClick={handleBackToList}
              aria-label="Voltar para a lista de anamneses"
            >
              <ArrowLeft className="h-4 w-4" />
            </Button>
            <span className="text-xs text-muted-foreground">Voltar para lista</span>
          </div>
        )}

        <div className="flex items-center gap-3">
          <FilePlus className="h-5 w-5 text-primary" />
          <div>
            <h3 className="font-semibold">Nova Anamnese</h3>
            <p className="text-xs text-muted-foreground">
              Selecione o modelo de anamnese para iniciar um novo registro em rascunho.
            </p>
          </div>
        </div>

        {(() => {
          const baseTemplates = selectableTemplates.filter(t => getTemplateCategory(t) === 'avaliacao_base');
          const proceduralTemplates = selectableTemplates.filter(t => getTemplateCategory(t) === 'procedural');
          const renderTemplateCards = (label: string, templates: AnamnesisTemplateV2[]) => {
            if (!templates.length) return null;
            return (
              <div className="space-y-2">
                <div className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider px-1">
                  {label}
                </div>
                <div className="w-full rounded-lg border bg-card divide-y divide-border overflow-hidden">
                  {templates.map(t => {
                    const kind = classifyTemplate(t);
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => handleTemplateSelectedForCreate(t.id)}
                        title={t.name}
                        className={cn(
                          "w-full text-left px-4 py-3 transition-colors",
                          "flex items-center gap-3",
                          "hover:bg-muted/50",
                          "focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                          "cursor-pointer"
                        )}
                      >
                        <FileText className="h-4 w-4 text-primary/70 flex-shrink-0" />
                        <span className="text-sm font-medium flex-1 min-w-0 line-clamp-2 break-words">
                          {t.name}
                        </span>
                        <Badge variant="outline" className={cn('text-[10px] flex-shrink-0', kindBadgeClass(kind))}>
                          {kindLabel(kind)}
                        </Badge>
                        {t.is_system && (
                          <Lock className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          };
          return (
            <div className="space-y-4">
              {renderTemplateCards(CATEGORY_LABELS.avaliacao_base, baseTemplates)}
              {renderTemplateCards(CATEGORY_LABELS.procedural, proceduralTemplates)}
            </div>
          );
        })()}
      </div>
    );
  }

  // ─── LIST MODE: records exist, none selected, not creating ──
  // Explicit click required to open a record. NEVER auto-open.
  if (v2Records.length > 0 && !selectedRecordId && !isCreatingNew) {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-3">
            <FileText className="h-5 w-5 text-primary" />
            <h3 className="font-semibold">
              Anamneses registradas ({v2Records.length})
            </h3>
          </div>
          {canEdit && (
            <Button size="sm" onClick={handleNewAnamnesisClick}>
              <Plus className="h-4 w-4 mr-1.5" />
              Nova Anamnese
            </Button>
          )}
        </div>

        <div className="w-full rounded-lg border bg-card divide-y divide-border overflow-hidden">
          {v2Records.map((record) => {
            const r = record as any;
            const statusBadge = r.signed_at ? (
              <Badge variant="outline" className="text-[10px] bg-emerald-500/10 text-emerald-700 border-emerald-200 flex-shrink-0">
                Assinado
              </Badge>
            ) : r.locked_at ? (
              <Badge variant="outline" className="text-[10px] flex-shrink-0">
                Bloqueado
              </Badge>
            ) : (
              <Badge variant="outline" className="text-[10px] flex-shrink-0">
                Rascunho
              </Badge>
            );
            return (
              <button
                key={record.id}
                type="button"
                onClick={() => handleOpenExistingAnamnesis(record.id, record.template_id)}
                title={record.template_name || 'Anamnese'}
                className={cn(
                  "w-full text-left px-4 py-3 transition-colors",
                  "flex items-center gap-3",
                  "hover:bg-muted/50",
                  "focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                  "cursor-pointer"
                )}
              >
                <FileText className="h-4 w-4 text-primary/70 flex-shrink-0" />
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium line-clamp-2 break-words">
                    {record.template_name || 'Anamnese'}
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground mt-0.5">
                    <Clock className="h-3 w-3" />
                    {format(parseISO(record.created_at), "dd/MM/yyyy 'às' HH:mm", { locale: ptBR })}
                  </div>
                </div>
                {statusBadge}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  // ─── Main rendering (DETAIL MODE) ────────────────────────────────
  return (

    <div className="space-y-4">
      {/* Back to list — only when records exist (so there is a list to return to) */}
      {v2Records.length > 0 && (selectedRecordId || isCreatingNew) && (
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-9 w-9 shrink-0 px-0"
            onClick={() => {
              if (currentHasChanges) {
                pendingNavigationRef.current = handleBackToList;
                setShowUnsavedDialog(true);
                return;
              }
              handleBackToList();
            }}
            aria-label="Voltar para a lista de anamneses"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <span className="text-xs text-muted-foreground">
            Voltar para lista ({v2Records.length} {v2Records.length === 1 ? 'registro' : 'registros'})
          </span>
        </div>
      )}

      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-3">
          <FileText className="h-5 w-5 text-primary" />
          <div>
            <div className="flex items-center gap-2">
              <h3 className="font-semibold">
                {activeTemplate?.name || 'Anamnese Estética'}
              </h3>
              {activeKind && (
                <Badge variant="outline" className={cn('text-[10px]', kindBadgeClass(activeKind))}>
                  {kindLabel(activeKind)}
                </Badge>
              )}
              {renderStatusBadge()}
            </div>
            <p className="text-xs text-muted-foreground">
              {currentRecord
                ? `Registro de ${format(parseISO(currentRecord.created_at), "dd/MM/yyyy 'às' HH:mm", { locale: ptBR })}`
                : 'Novo registro'}
              {currentSigned && currentRecord?.signed_at && (
                <> • Assinado em {format(parseISO(currentRecord.signed_at), "dd/MM/yyyy 'às' HH:mm", { locale: ptBR })}</>
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {renderActions()}
        </div>
      </div>

      {/* Discarded banner */}
      {isDiscarded && currentRecord && (
        <div className="flex items-center gap-2 px-4 py-3 rounded-md bg-destructive/10 border border-destructive/30 text-sm text-destructive dark:bg-destructive/20">
          <Ban className="h-4 w-4 flex-shrink-0" />
          <div>
            <span className="font-semibold">Documento descartado</span>
            {currentRecord.discard_reason && (
              <span className="ml-1">— Motivo: {currentRecord.discard_reason}</span>
            )}
            {currentRecord.discarded_at && (
              <span className="ml-1 text-xs opacity-75">
                em {format(parseISO(currentRecord.discarded_at), "dd/MM/yyyy 'às' HH:mm", { locale: ptBR })}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Edit lock banner */}
      {currentRecord && !isDiscarded && (
        <RecordEditLockBanner editability={anamnesisEditability.editability} />
      )}

      {/* NOTE: Inline records list removed — list/detail navigation handled by LIST MODE branch + back arrow above. */}

      {/* Form content — routed by template kind */}
      {currentLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : isAdvanced && dynamicFields.length > 0 ? (
        <DynamicAnamneseRenderer
          fields={dynamicFields}
          values={dynamicValues}
          onChange={handleDynamicFieldChange}
          disabled={!canEdit || isFormReadonly}
          clinicId={clinicId}
          patientId={patientId}
          appointmentId={appointmentId ?? null}
        />
      ) : activeKind === 'standard' && activeTemplate?.structure && activeTemplate.structure.length > 0 ? (
        <StandardTemplateRenderer
          sections={activeTemplate.structure}
          values={standardValues}
          onChange={handleStandardFieldChange}
          disabled={!canEdit || isFormReadonly}
        />
      ) : (
        <Card>
          <CardContent className="p-8 text-center">
            <FileText className="h-10 w-10 mx-auto mb-3 text-muted-foreground opacity-50" />
            <p className="text-sm text-muted-foreground">
              Não foi possível carregar a estrutura deste modelo. Tente selecionar outro modelo.
            </p>
          </CardContent>
        </Card>
      )}

      {/* Addendum section — visible when locked or signed */}
      {currentRecord && patientId && anamnesisEditability.canAddAddendum && (
        <AddendumSection
          recordType="anamnesis"
          recordId={currentRecord.id}
          patientId={patientId}
          professionalId={currentRecord.professional_id || ''}
          specialtyId={specialtyId}
          moduleOrigin="anamnese"
          editability={anamnesisEditability.editability}
        />
      )}

      {/* Unified Advanced Signature Wizard */}
      <UnifiedSignatureWizard
        open={showAdvancedSignDialog}
        onOpenChange={(o) => {
          setShowAdvancedSignDialog(o);
          if (!o) setSignatureContext(null);
        }}
        context={signatureContext}
        patientName={patientName || 'Paciente'}
        generatedAt={currentRecord?.created_at}
        onSigned={handleSignatureCompleted}
      />

      {/* Unsaved changes confirmation dialog */}
      <AlertDialog open={showUnsavedDialog} onOpenChange={setShowUnsavedDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Alterações não salvas</AlertDialogTitle>
            <AlertDialogDescription>
              Existem alterações não salvas. Deseja salvar antes de sair?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => { setShowUnsavedDialog(false); pendingNavigationRef.current = null; }}>
              Cancelar
            </AlertDialogCancel>
            <Button variant="ghost" onClick={handleUnsavedLeave}>
              Sair sem salvar
            </Button>
            <AlertDialogAction onClick={handleUnsavedSaveAndLeave}>
              Salvar e sair
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Discard document confirmation dialog */}
      <AlertDialog open={showDiscardConfirm} onOpenChange={(open) => { setShowDiscardConfirm(open); if (!open) setDiscardReason(''); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Descartar documento</AlertDialogTitle>
            <AlertDialogDescription>
              Este documento será descartado e <strong>não poderá mais ser editado nem assinado</strong>. O histórico será preservado para auditoria.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="py-2">
            <label className="text-sm font-medium mb-1.5 block">Motivo do descarte <span className="text-destructive">*</span></label>
            <textarea
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm min-h-[80px] focus:outline-none focus:ring-2 focus:ring-ring"
              placeholder="Informe o motivo do descarte..."
              value={discardReason}
              onChange={(e) => setDiscardReason(e.target.value)}
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <Button variant="destructive" onClick={handleDiscard2} disabled={!discardReason.trim()}>
              <Trash2 className="h-4 w-4 mr-1.5" />
              Confirmar descarte
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
