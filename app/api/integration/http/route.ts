import { receive } from "@/lib/integration-receive";

export const dynamic = "force-dynamic";

/** `POST /api/integration/http`: primirea mesajelor de integrare pe canalul HTTP (canalul e impus de rută; același token și același răspuns ca la /api/integration). Pentru integrarea HTTP a ChirpStack (antet: Authorization: Bearer <INTEGRATION_TOKEN>). */
export const POST = (req: Request) => receive(req, "http");
