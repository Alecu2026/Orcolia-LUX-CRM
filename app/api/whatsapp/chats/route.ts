import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/dal";
import { can } from "@/lib/permissions";
import { waChatInfo, waChats, waMarkRead, waMessages } from "@/lib/services/wa-chat";

export const dynamic = "force-dynamic";

const CHAT_ID = /^\d{6,20}@(c\.us|lid|s\.whatsapp\.net)$/;
const noStore = { "Cache-Control": "no-store" };

/** Pagina „Mesaje”: lista conversațiilor, sau (cu ?chat=) mesajele unei conversații — deschiderea ei o marchează citită. Doar cu permisiunea „Mesaje WhatsApp”. */
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return new NextResponse("unauthorized", { status: 401 });
  if (!can(user, "whatsapp.inbox")) return new NextResponse("forbidden", { status: 403 });
  const chat = new URL(req.url).searchParams.get("chat");
  if (!chat) return NextResponse.json({ chats: await waChats() }, { headers: noStore });
  if (!CHAT_ID.test(chat)) return new NextResponse("bad request", { status: 400 });
  const [info, messages] = await Promise.all([waChatInfo(chat), waMessages(chat)]);
  if (!info) return new NextResponse("not found", { status: 404 });
  await waMarkRead(chat);
  return NextResponse.json({ chat: { chatId: chat, ...info }, messages }, { headers: noStore });
}
