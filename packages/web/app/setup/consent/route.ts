import { handler } from "../../api/setup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const serve = handler("consent");
export { serve as GET };
