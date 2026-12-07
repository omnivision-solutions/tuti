import type { TeamRole } from "@tuti/db";

export const ROLE_LABELS: Record<TeamRole, string> = {
  OWNER: "Owner",
  ADMIN: "Admin",
  MEMBER: "Member",
};

/**
 * What each role may do (the router's middleware: `access` "team", "admin" or "owner"), on Team's Roles card and in the
 * invite. Naming no product, as one may be off or, as Code changes, not on this server; Code changes' own page says
 * its settings are the owners'.
 */
export const ROLE_DESCRIPTIONS: Record<TeamRole, string> = {
  OWNER: "Everything, other owners included",
  ADMIN: "Everything a member can, plus Settings and boards",
  MEMBER: "Day-to-day work, without Settings or boards",
};

export function isAdminRole(role: TeamRole): boolean {
  return role === "OWNER" || role === "ADMIN";
}

/**
 * Owners manage everyone. Admins manage admins and members, but can't touch
 * owners or hand out the owner role. Members (the role) manage nobody.
 */
export function canManageTeamMember(actor: TeamRole, target: TeamRole): boolean {
  return actor === "OWNER" || (actor === "ADMIN" && target !== "OWNER");
}

export function canAssignRole(actor: TeamRole, role: TeamRole): boolean {
  return actor === "OWNER" || (actor === "ADMIN" && role !== "OWNER");
}
