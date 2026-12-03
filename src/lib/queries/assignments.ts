import "server-only";
import { requirePermission } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import { MOCK_CORE as MOCK } from "@/lib/mock";
import * as mock from "@/lib/mock/data";
import type { ProfileRecruiters } from "./types";

const HISTORY_LIMIT = 30;

/** Checklist de reclutadores activos de una vacante y el historial de cambios. Solo admin. */
export async function getProfileRecruiters(profileId: string): Promise<ProfileRecruiters> {
  await requirePermission("manage_assignments");

  if (MOCK) {
    const assigned = mock.profileAssignments.filter((a) => a.profile_id === profileId);
    return {
      recruiters: mock.users
        .filter((u) => u.role === "recruiter" && u.is_active)
        .map((u) => {
          const a = assigned.find((x) => x.recruiter_id === u.id);
          return { id: u.id, full_name: u.full_name, email: u.email, avatar_url: u.avatar_url, assigned: !!a, assigned_at: a?.assigned_at ?? null };
        }),
      history: mock.assignmentEvents
        .filter((e) => e.profile_id === profileId)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .map((e) => ({ ...e, recruiter_name: mock.usersById(e.recruiter_id)?.full_name ?? "", actor_name: mock.usersById(e.actor_user_id)?.full_name ?? null })),
    };
  }

  const supabase = await createClient();
  const [recruiters, assigned, history] = await Promise.all([
    supabase.from("users").select("id, full_name, email, avatar_url").eq("role", "recruiter").eq("is_active", true).order("full_name"),
    supabase.from("job_profile_assignments").select("recruiter_id, assigned_at").eq("profile_id", profileId),
    supabase
      .from("job_profile_assignment_events")
      .select("*, recruiter:users!job_profile_assignment_events_recruiter_id_fkey(full_name), actor:users!job_profile_assignment_events_actor_user_id_fkey(full_name)")
      .eq("profile_id", profileId)
      .order("created_at", { ascending: false })
      .limit(HISTORY_LIMIT),
  ]);
  if (recruiters.error) throw recruiters.error;
  if (assigned.error) throw assigned.error;
  if (history.error) throw history.error;

  return {
    recruiters: recruiters.data.map((u) => {
      const a = assigned.data.find((x) => x.recruiter_id === u.id);
      return { ...u, assigned: !!a, assigned_at: a?.assigned_at ?? null };
    }),
    history: history.data.map(({ recruiter, actor, ...e }) => ({ ...e, recruiter_name: recruiter?.full_name ?? "", actor_name: actor?.full_name ?? null })),
  };
}

export type RecruiterOption = { id: string; full_name: string | null; email: string };

/** Reclutadores activos para marcar al crear una vacante (levantamiento). Solo admin. */
export async function listActiveRecruiters(): Promise<RecruiterOption[]> {
  await requirePermission("manage_assignments");
  if (MOCK) return mock.users.filter((u) => u.role === "recruiter" && u.is_active).map((u) => ({ id: u.id, full_name: u.full_name, email: u.email }));
  const supabase = await createClient();
  const { data, error } = await supabase.from("users").select("id, full_name, email").eq("role", "recruiter").eq("is_active", true).order("full_name");
  if (error) throw error;
  return data;
}

export type VacancyTeams = Record<string, { id: string; full_name: string }[]>;

/**
 * Reclutadores activos de cada vacante (id de la vacante → equipo), para el select de responsable del
 * alta y de la ficha: solo puede ser responsable quien trabaja la vacante (0037). Solo admin.
 */
export async function listVacancyTeams(): Promise<VacancyTeams> {
  await requirePermission("manage_assignments");
  let rows: { recruiter_id: string; profile_id: string }[] = mock.profileAssignments;
  let people: { id: string; full_name: string | null; email: string }[] = mock.users.filter((u) => u.role === "recruiter" && u.is_active);
  if (!MOCK) {
    const supabase = await createClient();
    const [assigned, recruiters] = await Promise.all([
      supabase.from("job_profile_assignments").select("recruiter_id, profile_id"),
      supabase.from("users").select("id, full_name, email").eq("role", "recruiter").eq("is_active", true).order("full_name"),
    ]);
    if (assigned.error) throw assigned.error;
    if (recruiters.error) throw recruiters.error;
    rows = assigned.data;
    people = recruiters.data;
  }
  const teams: VacancyTeams = {};
  for (const u of people) {
    for (const r of rows) {
      if (r.recruiter_id === u.id) (teams[r.profile_id] ??= []).push({ id: u.id, full_name: u.full_name || u.email });
    }
  }
  return teams;
}
