# Split Dog workspace guidance

- Split Dog should support private personal expenses and shared group expenses through one quick add flow. Personal entries are visible only to their owner. Shared entries follow group membership and affect group balances.
- Prioritize fast entry, responsive lists, and near-realtime sync across devices. Favor indexed and paginated queries, atomic ledger writes, and targeted updates. Measure query and sync performance before adding infrastructure or derived tables.
- Preserve existing on-device shared ledgers when introducing cloud sync. Keep money in integer paise and preserve balance and repayment behavior.
- Make spending category, payment medium, and post-purchase mood optional. Keep these details private per account, including annotations on shared expenses.
- Support dated income entries and editable monthly opening balances. Count personal expenses and the user's own shares in spending totals. Keep repayments out of spending and income totals.
- Design monthly recaps from ledger data, with per-user category and split summaries. Keep any future delivery opt-in and separate from the expense save path.
- Work through this feature in order: database design and migration, application data and sync changes, then UI mockups and implementation. Provide SQL Editor-ready migrations when database changes are needed.
- Support a one-off split by typing names, including when the creator is signed out. Keep named groups optional and preserve local guest data through explicit account import.
- Support optional UPI profiles, scoped sharing, and copyable payment details. Record repayments only after an explicit user action or verified payment confirmation.
- See [the product plan](PRODUCT_PLAN.md) for guest identity, offline sync, settlement UX, and delivery order.
- Plan for optional owner-private accounts, credit card statements, assets, liabilities, loans, EMIs, investments, and dated net worth. Distinguish spending, cash flow, and balances so transfers, principal repayments, and investment contributions do not inflate spending totals.
- Record own-account transfers and statement-linked card payments once, outside spending and income. Offer opt-in device notifications on the due date and one or three days before. Reconcile reminders with the outstanding statement balance.
