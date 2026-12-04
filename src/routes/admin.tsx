import { createFileRoute } from "@tanstack/react-router";
import { PortalLayout } from "@/components/portal/PortalLayout";
import { portals } from "@/components/portal/portals";
import { AdminGate } from "@/components/portal/AdminGate";

export const Route = createFileRoute("/admin")({
  head: () => ({
    meta: [
      { title: "Central Administrativa | MultiSet Store" },
      { name: "description", content: "Central Administrativa da plataforma comercial MCI." },
      { property: "og:title", content: "Central Administrativa | MultiSet Store" },
      { property: "og:description", content: "Central Administrativa da plataforma comercial MCI." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: () => (
    <AdminGate>
      <PortalLayout title={portals.admin.title} base="/admin" sections={portals.admin.sections} />
    </AdminGate>
  ),
});
