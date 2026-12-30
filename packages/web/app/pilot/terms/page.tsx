import { PilotNotice } from "../PilotNotice";

export const metadata = {
  title: "Terms of use · شروط الاستخدام | Diraya",
  description: "How invited testers can use Diraya in the internal Microsoft Teams trial.",
  robots: { index: false, follow: false },
};

export default function Terms() {
  return <PilotNotice
    related="privacy"
    en={{
      title: "Terms of use",
      sections: [
        ["Use your test account", "These terms apply only to the internal Diraya trial. Use the Microsoft account assigned to you and work only in the Teams chats and SharePoint library approved for this test."],
        ["Keep test material separate", "Use only approved, non-sensitive test material. Do not enter customer data, personal records, confidential files, passwords or access codes."],
        ["Check before sharing", "Review the group members and the material before sharing an assignment. Share only what every recipient is allowed to see. Do not try to bypass access controls."],
        ["Verify the result", "AI answers can be wrong. Open the cited PDF and check the page yourself. Review any proposed action and its destination before approval. Keep real business decisions and transactions outside the trial."],
      ],
      contact: "If you see unexpected information or an incorrect result, stop and notify your trial administrator.",
    }}
    ar={{
      title: "شروط الاستخدام",
      sections: [
        ["استخدم حساب الاختبار المخصّص لك", "تسري هذه الشروط على تجربة دراية الداخلية فقط. استخدم حساب Microsoft المخصّص لك، والتزم بمحادثات Teams ومكتبة SharePoint المعتمدة لهذا الاختبار."],
        ["استخدم مواد الاختبار فقط", "استخدم مواد اختبار معتمدة وغير حساسة فقط. لا تُدخل بيانات العملاء أو السجلات الشخصية أو الملفات السرية أو كلمات المرور أو رموز الوصول."],
        ["راجع ما تشاركه", "راجع قائمة أعضاء المجموعة والمحتوى قبل مشاركة أي مهمة. شارك فقط ما يحق لجميع المستلمين الاطلاع عليه. لا تحاول تجاوز ضوابط الوصول."],
        ["تحقّق من النتيجة", "قد يخطئ الذكاء الاصطناعي. افتح ملف PDF المشار إليه وراجع الصفحة بنفسك. تحقّق من أي إجراء مقترح ووجهته قبل الموافقة عليه. لا تستخدم التجربة لاتخاذ قرارات عمل فعلية أو تنفيذ معاملات حقيقية."],
      ],
      contact: "إذا ظهرت لك معلومات غير متوقعة أو نتيجة خاطئة، توقّف وأبلغ مسؤول التجربة.",
    }}
  />;
}
