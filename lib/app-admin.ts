import { readAppConfig, updateAppConfig } from "@/lib/app-config";
import { prisma } from "@/lib/db";

/** The admin is the first account on this instance unless the config names another one that still exists. */
export async function instanceAdminId(): Promise<number | null> {
  const configured = readAppConfig().adminUserId;
  if (configured && (await prisma.user.findUnique({ where: { id: configured }, select: { id: true } }))) return configured;
  const first = await prisma.user.findFirst({ orderBy: { id: "asc" }, select: { id: true } });
  if (!first) return null;
  return updateAppConfig((current) => ({
    ...current,
    adminUserId: first.id,
    hostPcAccess: current.adminUserId === first.id && current.hostPcAccess,
  })).adminUserId;
}

export async function isInstanceAdmin(userId: number): Promise<boolean> {
  return (await instanceAdminId()) === userId;
}
