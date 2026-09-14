import { getCorsHeaders } from "../_shared/cors.ts";
import { checkClinicCanWrite, CLINIC_WRITE_BLOCKED_MESSAGE } from "../_shared/clinic-write-guard.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";


Deno.serve(async (req) => {
  const corsHeaders = getCorsHeaders(req, { methods: "POST, OPTIONS" });

  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Não autorizado" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Create client with user token to verify identity
    const supabaseUser = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } }
    );

    const { data: { user }, error: userError } = await supabaseUser.auth.getUser();
    if (userError || !user) {
      return new Response(JSON.stringify({ error: "Usuário não autenticado" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { clinic_id } = await req.json();
    if (!clinic_id) {
      return new Response(JSON.stringify({ error: "clinic_id é obrigatório" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Use service role to bypass RLS and disable triggers
    const supabaseAdmin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    // Verify user is admin/owner of this clinic
    const { data: profile } = await supabaseAdmin
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .eq("clinic_id", clinic_id)
      .single();

    if (!profile || !["admin", "proprietario", "owner"].includes(profile.role)) {
      return new Response(JSON.stringify({ error: "Permissão negada" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const clinicWrite = await checkClinicCanWrite(supabaseAdmin, clinic_id);
    if (!clinicWrite.allowed) {
      return new Response(
        JSON.stringify({ error: CLINIC_WRITE_BLOCKED_MESSAGE, code: "CLINIC_WRITE_BLOCKED" }),
        { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Execute reset using raw SQL to disable trigger temporarily
    const { error: resetError } = await supabaseAdmin.rpc("reset_anamnesis_templates", {
      p_clinic_id: clinic_id,
      p_user_id: user.id,
    });

    if (resetError) {
      const reqId = crypto.randomUUID();
      console.error(`[reset-anamnesis-templates] [${reqId}] Reset error:`, resetError);
      return new Response(
        JSON.stringify({
          error: "Não foi possível restaurar os modelos. Tente novamente.",
          request_id: reqId,
        }),
        {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    return new Response(JSON.stringify({ success: true }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error("Unexpected error:", err);
    return new Response(JSON.stringify({ error: "Erro interno" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
