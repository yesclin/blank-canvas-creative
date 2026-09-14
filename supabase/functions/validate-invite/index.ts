import { getCorsHeaders } from "../_shared/cors.ts";
import { enforceRateLimits, getClientIp } from "../_shared/rate-limit.ts";
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";


const handler = async (req: Request): Promise<Response> => {
  const corsHeaders = getCorsHeaders(req, { methods: "GET, POST, OPTIONS" });
  
  // Handle CORS preflight requests
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    console.log("Starting validate-invite function");

    const url = new URL(req.url);
    let token = url.searchParams.get("token");
    if (!token && req.method === "POST") {
      try {
        const body = await req.json();
        token = body?.token ?? null;
      } catch (_) {
        // ignore body parse errors
      }
    }
    console.log("[validate-invite] token received:", token ? `${token.slice(0, 8)}…(${token.length})` : null);

    if (!token) {
      return new Response(
        JSON.stringify({ valid: false, error: "Token não fornecido" }),
        { status: 400, headers: { "Content-Type": "application/json", ...corsHeaders } }
      );
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);

    // Rate limit: 20 per IP/15min + 20 per token/15min (blocks token guessing
    // without leaking whether the invite exists).
    // FAIL-CLOSED: token guessing endpoint that returns invite/clinic data —
    // without a working limiter it becomes an enumeration oracle.
    const inviteLimited = await enforceRateLimits([
      { scope: "validate_invite_ip", identifier: getClientIp(req), limit: 20, windowSeconds: 900 },
      { scope: "validate_invite_token", identifier: token.trim(), limit: 20, windowSeconds: 900 },
    ], corsHeaders, "closed");
    if (inviteLimited) return inviteLimited;

    // Find the invitation
    const { data: invitation, error: inviteError } = await supabaseAdmin
      .from("user_invitations")
      .select(`
        id,
        email,
        full_name,
        role,
        status,
        expires_at,
        clinic_id,
        clinics (name)
      `)
      .eq("token", token)
      .maybeSingle();

    if (inviteError || !invitation) {
      console.error("Invitation not found:", inviteError);
      return new Response(
        JSON.stringify({ 
          valid: false,
          error: "Convite não encontrado" 
        }),
        { status: 404, headers: { "Content-Type": "application/json", ...corsHeaders } }
      );
    }

    // Check status
    if (invitation.status !== "pending") {
      const statusMessages: Record<string, string> = {
        accepted: "Este convite já foi utilizado",
        expired: "Este convite expirou",
        cancelled: "Este convite foi cancelado",
      };

      return new Response(
        JSON.stringify({ 
          valid: false,
          error: statusMessages[invitation.status] || "Convite inválido" 
        }),
        { status: 400, headers: { "Content-Type": "application/json", ...corsHeaders } }
      );
    }

    // Check if expired
    if (new Date(invitation.expires_at) < new Date()) {
      // Mark as expired
      await supabaseAdmin
        .from("user_invitations")
        .update({ status: "expired" })
        .eq("id", invitation.id);

      return new Response(
        JSON.stringify({ 
          valid: false,
          error: "Este convite expirou. Solicite um novo convite ao administrador." 
        }),
        { status: 400, headers: { "Content-Type": "application/json", ...corsHeaders } }
      );
    }

    const roleLabels: Record<string, string> = {
      admin: "Administrador",
      profissional: "Profissional",
      recepcionista: "Recepção",
    };

    console.log("Invitation valid:", invitation.id);

    return new Response(
      JSON.stringify({
        valid: true,
        invitation: {
          id: invitation.id,
          email: invitation.email,
          fullName: invitation.full_name,
          role: invitation.role,
          roleLabel: roleLabels[invitation.role] || invitation.role,
          clinicName: (invitation.clinics as any)?.name || "Clínica",
          expiresAt: invitation.expires_at,
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json", ...corsHeaders } }
    );

  } catch (error) {
    console.error("[validate-invite] Error:", error);
    return new Response(
      JSON.stringify({ valid: false, error: "Erro interno do servidor" }),
      { status: 500, headers: { "Content-Type": "application/json", ...getCorsHeaders(req) } }
    );
  }
};

serve(handler);
