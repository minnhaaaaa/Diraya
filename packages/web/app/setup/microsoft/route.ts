import { handler } from "../../api/setup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const serve = handler("signIn");
export { serve as GET, serve as POST };
