# Diraya | دراية

**Everything your company knows, working together.**

Diraya is a proposed bilingual company agent for UAE operations teams. Employees will be able to start work in Microsoft Teams, bring a colleague into the same assignment and check the result in the app where it belongs.

> **Planning stage** · This repository contains the product and engineering plans. There is no runnable application or live integration yet.

[Product plan](plan.md) · [Architecture](architecture.md) · [Technology choices](tech_stack.md) · [Contributor guide](agents.md)

## One assignment, two languages

> Find the latest agreement, check the delivery date with the team and prepare an email draft for my review.
>
> ابحث عن أحدث اتفاقية، وأكّد موعد التسليم مع الفريق، وجهّز مسودة بريد إلكتروني لمراجعتها.

Here is how the proposed experience works.

1. **Find the evidence.** Diraya looks up the agreement in an approved source and cites the relevant PDF page.
2. **Bring in a colleague.** The employee previews what the colleague can see. The colleague can confirm the date without gaining access to private email.
3. **Verify the result.** Diraya saves the draft in Outlook, reads it back and gives the requester a link. Sending requires separate authority.

The example illustrates one possible assignment. The objective, available information and company policies determine each plan.

## Launch scope

| Area | Planned support |
|---|---|
| Employee experience | Microsoft Teams, individual work identities, English and Arabic including mixed and right-to-left text |
| Company Brain | Admin-selected Gmail, Outlook, Teams, Slack, SharePoint and Entra directory data |
| Documents | Automatic PDF text extraction, OCR for scans and page citations |
| Multiplayer work | Invitations, evidence, approvals, corrections, takeover and handoff on one persistent assignment |
| AI providers | Customer-funded Claude, OpenAI, Grok or Gemini API access |

## Commercial model

One enterprise platform subscription per organisation. The company selects an authorised AI provider and pays it directly. Employees use their existing work identities. Each person keeps their own access rights.

## Project status

The first milestone is a hosted service with verified work identities, administrator-controlled connections and assignments that survive interruption. See the [12 release checks](plan.md#release-evidence) for how progress will be assessed.

## Licence

[MIT](LICENSE) · Copyright © 2026 Minha Shameer
