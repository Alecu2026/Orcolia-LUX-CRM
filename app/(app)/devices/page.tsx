import { requirePermission } from "@/lib/dal";
import { can } from "@/lib/permissions";
import { deviceProjectOptions, deviceUserOptions, listDevices } from "@/lib/services/devices";
import DevicesTable from "@/app/components/DevicesTable";

export const dynamic = "force-dynamic";

export default async function DevicesPage({ searchParams }: { searchParams: Promise<{ id?: string; proj?: string }> }) {
  const user = await requirePermission("devices.view");
  const sp = await searchParams;
  const [devices, users, projects] = await Promise.all([listDevices(user), deviceUserOptions(), deviceProjectOptions()]);
  return (
    <div className="w-full">
      <DevicesTable
        devices={devices}
        users={users}
        projects={projects}
        openId={sp.id}
        presetProject={sp.proj}
        perms={{
          create: can(user, "devices.create"),
          edit: can(user, "devices.edit"),
          remove: can(user, "devices.delete"),
          open: can(user, "devices.open"),
          connect: can(user, "devices.open") && can(user, "devices.connect"),
          secrets: can(user, "devices.secrets"),
          access: can(user, "devices.access"),
          clients: can(user, "clients.view"),
          export: can(user, "devices.export"),
          import: can(user, "devices.import"),
        }}
      />
    </div>
  );
}
