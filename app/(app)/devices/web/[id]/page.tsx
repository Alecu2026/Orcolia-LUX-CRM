import { notFound, redirect } from "next/navigation";
import { requirePermission } from "@/lib/dal";
import { can } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { DEMO } from "@/lib/demo";
import { deviceLinks } from "@/lib/devices";
import { deviceScope } from "@/lib/services/devices";
import DeviceViewer from "@/app/components/DeviceViewer";

export const dynamic = "force-dynamic";

/** Pagina de gestionare a device-ului, în interiorul CRM-ului. Cadrele spre device-uri sunt permise de proxy.ts numai aici. */
export default async function DeviceWebPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ adr?: string }> }) {
  const user = await requirePermission("devices.view");
  if (!can(user, "devices.open")) redirect("/devices");
  const { id } = await params;
  if (DEMO || !/^[a-f0-9]{24}$/i.test(id)) notFound();
  const device = await prisma.device.findFirst({ where: { AND: [{ id }, deviceScope(user)] } });
  if (!device) notFound();
  const links = deviceLinks(device);
  if (!links.length) redirect(`/devices?id=${id}`);
  const { adr } = await searchParams;
  return <DeviceViewer key={`${id} ${adr ?? ""}`} deviceId={id} name={device.name} links={links} address={adr} hasLogin={can(user, "devices.connect") && !!(device.webUser || device.webPassword)} />;
}
