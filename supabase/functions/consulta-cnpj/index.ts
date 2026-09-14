import { getCorsHeaders } from "../_shared/cors.ts";
import { enforceRateLimits, getClientIp } from "../_shared/rate-limit.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

interface CNPJResponse {
  cnpj: string;
  razao_social: string;
  nome_fantasia: string;
  situacao_cadastral: string;
  descricao_situacao_cadastral: string;
  data_situacao_cadastral: string;
  natureza_juridica: string;
  porte: string;
  capital_social: number;
  cnae_fiscal: number;
  cnae_fiscal_descricao: string;
  cep: string;
  logradouro: string;
  numero: string;
  complemento: string;
  bairro: string;
  municipio: string;
  uf: string;
  ddd_telefone_1: string;
  email: string;
}

serve(async (req) => {
  const corsHeaders = getCorsHeaders(req);
  
  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { cnpj } = await req.json();
    
    if (!cnpj) {
      console.error('CNPJ não fornecido');
      return new Response(
        JSON.stringify({ error: 'CNPJ é obrigatório' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Clean CNPJ - remove non-digits
    const cleanCNPJ = cnpj.replace(/\D/g, '');
    
    if (cleanCNPJ.length !== 14) {
      console.error('CNPJ inválido:', cleanCNPJ);
      return new Response(
        JSON.stringify({ error: 'CNPJ deve ter 14 dígitos' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Rate limit: 20 lookups per IP/hour (protects the upstream Receita API).
    // FAIL-OPEN (justified): read-only lookup of public company registry data,
    // no writes and no sensitive data. Upstream Receita API has its own limits.
    const cnpjLimited = await enforceRateLimits([
      { scope: 'cnpj_ip', identifier: getClientIp(req), limit: 20, windowSeconds: 3600 },
    ], corsHeaders, "open");
    if (cnpjLimited) return cnpjLimited;

    console.log('Consultando CNPJ:', cleanCNPJ);

    // Query BrasilAPI (free, no auth required)
    const response = await fetch(`https://brasilapi.com.br/api/cnpj/v1/${cleanCNPJ}`);
    
    if (!response.ok) {
      const errorText = await response.text();
      console.error('Erro na API:', response.status, errorText);
      
      if (response.status === 404) {
        return new Response(
          JSON.stringify({ error: 'CNPJ não encontrado na base da Receita Federal' }),
          { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
      
      return new Response(
        JSON.stringify({ error: 'Erro ao consultar CNPJ' }),
        { status: response.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const data: CNPJResponse = await response.json();
    console.log('CNPJ encontrado:', data.razao_social);

    // Return formatted response
    return new Response(
      JSON.stringify({
        success: true,
        data: {
          cnpj: data.cnpj,
          razao_social: data.razao_social,
          nome_fantasia: data.nome_fantasia || '',
          situacao: data.descricao_situacao_cadastral,
          situacao_ativa: data.situacao_cadastral === '02',
          natureza_juridica: data.natureza_juridica,
          porte: data.porte,
          capital_social: data.capital_social,
          atividade_principal: data.cnae_fiscal_descricao,
          endereco: {
            cep: data.cep,
            logradouro: data.logradouro,
            numero: data.numero,
            complemento: data.complemento,
            bairro: data.bairro,
            cidade: data.municipio,
            estado: data.uf,
          },
          telefone: data.ddd_telefone_1,
          email: data.email,
        }
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (error) {
    console.error('Erro interno:', error);
    return new Response(
      JSON.stringify({ error: 'Erro interno do servidor' }),
      { status: 500, headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json' } }
    );
  }
});
