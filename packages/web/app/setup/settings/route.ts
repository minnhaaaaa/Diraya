import { handler } from "../../api/setup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const serve = handler("settings");
export { serve as POST };
