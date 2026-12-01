import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const allowedOrigins = new Set([
  "https://fibraengenharia.netlify.app",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
]);
function corsHeaders(origin: string | null) {
  const safeOrigin = origin && allowedOrigins.has(origin) ? origin : "https://fibraengenharia.netlify.app";
  return {
    "Access-Control-Allow-Origin": safeOrigin,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(req.headers.get("Origin")) });
  if (req.method !== "POST") return respond({ error: "METHOD_NOT_ALLOWED" }, 405, req.headers.get("Origin"));
  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const authorization = req.headers.get("Authorization");
  if (!url || !anonKey || !serviceKey || !authorization) return respond({ error: "SERVER_CONFIGURATION_OR_SESSION_MISSING" }, 500, req.headers.get("Origin"));

  try {
    const userClient = createClient(url, anonKey, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false } });
    const { data: { user }, error: userError } = await userClient.auth.getUser();
    if (userError || !user) return respond({ error: "AUTHENTICATION_REQUIRED" }, 401, req.headers.get("Origin"));
    const input = await req.json();
    const organizationId = String(input.organization_id ?? "");
    const action = String(input.action ?? "invite");
    const email = String(input.email ?? "").trim().toLowerCase();
    const workUnitId = String(input.work_unit_id ?? "");
    const workRole = String(input.work_role ?? "");
    if (!/^[0-9a-f-]{36}$/i.test(organizationId) || !["invite", "list"].includes(action)) {
      return respond({ error: "INVALID_INVITATION_FIELDS" }, 400, req.headers.get("Origin"));
    }
    const { data: admin, error: adminError } = await userClient.from("organization_members")
      .select("role").eq("organization_id", organizationId).eq("user_id", user.id).maybeSingle();
    if (adminError || admin?.role !== "administrator") return respond({ error: "ADMINISTRATOR_PERMISSION_REQUIRED" }, 403, req.headers.get("Origin"));

    const adminClient = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
    if (action === "list") {
      const { data: assignments, error: assignmentsError } = await adminClient.from("work_unit_members")
        .select("user_id,work_unit_id,role").eq("organization_id", organizationId).order("created_at");
      if (assignmentsError) throw assignmentsError;
      const emailById = new Map<string, string>();
      for (let page = 1; page <= 100; page++) {
        const { data, error } = await adminClient.auth.admin.listUsers({ page, perPage: 1000 });
        if (error) throw error;
        for (const candidate of data.users) if (candidate.email) emailById.set(candidate.id, candidate.email);
        if (data.users.length < 1000) break;
      }
      return respond({ success: true, assignments: (assignments ?? []).map((assignment) => ({
        ...assignment,
        email: emailById.get(assignment.user_id) ?? null,
      })) }, 200, req.headers.get("Origin"));
    }
    if (!/^[0-9a-f-]{36}$/i.test(workUnitId) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
      || !["manager", "finance", "operator", "viewer"].includes(workRole)) {
      return respond({ error: "INVALID_INVITATION_FIELDS" }, 400, req.headers.get("Origin"));
    }
    const { data: unit, error: unitError } = await adminClient.from("work_units").select("id")
      .eq("organization_id", organizationId).eq("id", workUnitId).single();
    if (unitError || !unit) return respond({ error: "WORK_UNIT_NOT_FOUND" }, 404, req.headers.get("Origin"));

    let target = null as { id: string; email?: string } | null;
    for (let page = 1; page <= 100; page++) {
      const { data, error } = await adminClient.auth.admin.listUsers({ page, perPage: 1000 });
      if (error) throw error;
      target = data.users.find((candidate) => candidate.email?.toLowerCase() === email) ?? null;
      if (target || data.users.length < 1000) break;
    }
    let invited = false;
    if (!target) {
      const { data, error } = await adminClient.auth.admin.inviteUserByEmail(email, {
        data: { organization_name: "FIBRA Engenharia" },
      });
      if (error) throw error;
      target = data.user ? { id: data.user.id, email: data.user.email } : null;
      invited = true;
    }
    if (!target) return respond({ error: "USER_INVITATION_FAILED" }, 502, req.headers.get("Origin"));

    const { data: current } = await adminClient.from("organization_members").select("role")
      .eq("organization_id", organizationId).eq("user_id", target.id).maybeSingle();
    const organizationRole = current?.role === "administrator" ? "administrator" : workRole === "viewer" ? "viewer" : "operator";
    const { error: memberError } = await adminClient.from("organization_members").upsert({
      organization_id: organizationId, user_id: target.id, role: organizationRole,
    }, { onConflict: "organization_id,user_id" });
    if (memberError) throw memberError;
    const { error: assignmentError } = await adminClient.from("work_unit_members").upsert({
      organization_id: organizationId, work_unit_id: workUnitId, user_id: target.id, role: workRole,
    }, { onConflict: "work_unit_id,user_id" });
    if (assignmentError) throw assignmentError;
    return respond({ success: true, invited, user_id: target.id, email }, 200, req.headers.get("Origin"));
  } catch (error) {
    console.error("manage-work-access failed", error);
    return respond({ error: "WORK_ACCESS_UPDATE_FAILED" }, 500, req.headers.get("Origin"));
  }

  function respond(body: Record<string, unknown>, status = 200, origin: string | null = null) {
    return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders(origin), "Content-Type": "application/json" } });
  }
});
