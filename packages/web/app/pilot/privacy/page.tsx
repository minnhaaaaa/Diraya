import { PilotNotice } from "../PilotNotice";

export const metadata = {
  title: "Privacy notice · إشعار الخصوصية | Diraya",
  description: "How Diraya handles information during the internal Microsoft Teams trial.",
  robots: { index: false, follow: false },
};

export default function Privacy() {
  return <PilotNotice
    related="terms"
    en={{
      title: "Privacy notice",
      sections: [
        ["What Diraya uses", "Use only approved, non-sensitive test material. Keep customer data out of the trial. Diraya uses your Teams requests and Microsoft account details to check access and search PDFs in the SharePoint library selected by the administrator."],
        ["Where information goes", "Diraya stores indexed PDF text, assignments, citations and access records in Azure. When the administrator approves Cloudflare Workers AI, it processes document passages and queries for search and answers."],
        ["What others can see", "Members of a Teams group can see what you share there. Diraya checks each reader’s file access before sharing a cited answer. Messages already delivered may remain visible after access changes."],
        ["How long records last", "Assignments persist between sessions. The trial administrator sets their retention period, which may have no fixed end. Expiry blocks access in Diraya. It does not automatically erase records, backups or Teams messages."],
      ],
      contact: "Contact your trial administrator about access, retention or removal of a record.",
    }}
    ar={{
      title: "إشعار الخصوصية",
      sections: [
        ["ما الذي تستخدمه دراية؟", "استخدم فقط مواد اختبار معتمدة وغير حساسة. لا تُدخل بيانات العملاء في التجربة. تستخدم دراية طلباتك في Teams وبيانات حسابك في Microsoft للتحقق من صلاحياتك والبحث في ملفات PDF ضمن مكتبة SharePoint التي يختارها المسؤول."],
        ["أين تُعالَج البيانات؟", "تحفظ دراية في Azure نصوص الملفات المفهرسة والمهام والمراجع وسجلات الوصول. عند موافقة المسؤول على استخدام Cloudflare Workers AI، تعالج هذه الخدمة مقتطفات المستندات والاستفسارات للبحث وإعداد الإجابات."],
        ["من يرى ما تشاركه؟", "يرى أعضاء المجموعة في Teams ما تشاركه فيها. تتحقق دراية من صلاحية كل قارئ لفتح الملف قبل مشاركة إجابة تستند إليه. قد تظل الرسائل التي وصلت إلى الأعضاء مرئية بعد تغيير الصلاحيات."],
        ["ما مدة الاحتفاظ بالسجلات؟", "تبقى المهام محفوظة بين الجلسات. يحدد مسؤول التجربة مدة الاحتفاظ بها، وقد تكون بلا تاريخ انتهاء محدد. عند انتهاء المدة، يتوقف الوصول إلى المهمة في دراية من دون حذف السجلات أو النسخ الاحتياطية أو رسائل Teams تلقائيًا."],
      ],
      contact: "تواصل مع مسؤول التجربة للاستفسار عن صلاحيات الوصول أو مدة الاحتفاظ بالسجلات أو لطلب حذف سجل.",
    }}
  />;
}
