export type Language = "en" | "ar";
export type CallOutcome = "accepted" | "failed" | "unknown" | "connected" | "completed" | "unanswered";
export type Voice = {
  dial(to: string, language: Language): Promise<string>;
  status(id: string): Promise<CallOutcome>;
};

const speech = {
  en: '<Say language="en-US">This is Diraya. Please check your private Teams chat for an urgent work alert.</Say>',
  ar: '<Say voice="Polly.Zayd-Neural" language="ar-AE">معك دراية. يرجى مراجعة محادثتك الخاصة في تيمز لتنبيه عمل عاجل.</Say>',
};
export const phone = /^\+[1-9]\d{7,14}$/;
const callId = /^CA[0-9a-f]{32}$/i;

// No caller-supplied TwiML, webhook, mail text or recording. The host must
// verify ownership separately and approve the destination before enabling it.
export function twilioVoice(config: {
  account: string; from: string; secret(): Promise<string>;
  destinations: readonly string[];
}, http: typeof fetch = fetch): Voice {
  const { account, from } = config;
  const allowed = new Set(config.destinations);
  if (!/^AC[0-9a-f]{32}$/i.test(account) || !phone.test(from)) throw new Error("Invalid voice account");
  async function call(path: string, body?: URLSearchParams) {
    const key = await config.secret();
    if (!key) throw new Error("Missing voice credential");
    const res = await http("https://api.twilio.com/2010-04-01/Accounts/" + account + "/Calls" + path + ".json", {
      method: body ? "POST" : "GET", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(8000),
      headers: { Authorization: "Basic " + Buffer.from(account + ":" + key).toString("base64") }, body,
    });
    if (!res.ok) throw new Error("Voice service unavailable");
    const data = await res.json();
    if (data?.account_sid !== account || !callId.test(data.sid)) throw new Error("Invalid call receipt");
    return data;
  }
  return {
    async dial(to, language) {
      if (!allowed.has(to) || !phone.test(to) || !(language === "en" || language === "ar"))
        throw new Error("Unapproved destination");
      const data = await call("", new URLSearchParams({ From: from, To: to,
        Twiml: "<Response>" + speech[language] + "<Hangup/></Response>" }));
      if (data.to !== to || data.from !== from) throw new Error("Call destination mismatch");
      return data.sid;
    },
    async status(id) {
      if (!callId.test(id)) throw new Error("Invalid receipt");
      const data = await call("/" + id);
      if (data.sid !== id || data.from !== from || !allowed.has(data.to)) throw new Error("Call mismatch");
      switch (data.status) {
        case "queued": case "ringing": case "initiated": return "accepted";
        case "in-progress": return "connected";
        case "completed": return "completed";
        case "busy": case "no-answer": return "unanswered";
        case "failed": case "canceled": return "failed";
        default: return "unknown";
      }
    },
  };
}
