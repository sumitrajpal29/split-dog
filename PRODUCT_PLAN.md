# Split Dog product and implementation plan

## What a user can do

| Task | Experience |
|---|---|
| Record a personal expense | Enter an INR amount and description, with the date defaulting to today. Category, payment medium, and post-purchase mood are optional and private. |
| Split with anyone | Start with You, type one or more names, choose the payer, and split equally, by exact amounts, or by percentages. Both the creator and the people entered can use guest identities. |
| Use a recurring group | Open a named group to prefill its members. Keep per-member balances, settlement suggestions, activity, edits, and partial repayments. |
| Track a budget | Record dated income and adjust a month's opening balance. Carry the previous remaining amount forward by default. |
| Review the month | Show opening, income, own spending and closing, category totals, and the most frequently split categories. Keep untagged purchases in totals. Future month-end delivery requires opt-in and runs independently of saves. |
| Settle up | Optionally add, change, or remove a UPI ID in Profile. Let the payee choose whether fellow participants can see it. Show the recipient, amount, Copy UPI ID, Copy payment details, and Record repayment. |

## Screen design

Home has a single prominent **+ Add** action, recent personal and split activity, and access to recurring groups. In the add sheet, **Personal / Split** retains the amount, date, and description when switched. **Add details** reveals the three optional fields. In Split mode the default destination is **With people**. Typing “Ravi” offers **Add Ravi** immediately. **Choose existing group** is available alongside it. Opening Add from a group preselects that group. Show each person's rupee share before saving. After a guest saves, show **Saved on this device**.

Example: Enter ₹600 for lunch, tap Split, add Ravi, and leave You as payer. The preview shows ₹300 each. Saving creates a recent split, and Ravi owes you ₹300. Your monthly spending includes ₹300. If Ravi pays ₹100, record ₹100 once and show ₹200 remaining. Your spending total still includes ₹300.

**Settle up** shows the creditor's payment details only when available. Guests can share a plain-text summary through their device's share sheet by explicit action. Include UPI details only when the sender elects to share their own ID. A name entered on another person's device creates a ledger participant with no automatic account access. Independent guest devices do not share live state. A later account-link flow should require an explicit invitation and acceptance.

## Storage, privacy, and sync

- Reuse the existing Supabase Postgres project. Proposed migration: add a checked kind to groups, defaulting existing records to named groups. A quick split creates an internal one-off ledger, member rows, expense, and shares in one transaction. Show these ledgers in recent splits and reserve the group picker for named groups. This preserves composite keys, balance queries, repayments and recap joins.
- Give each guest participant a stable local ID and the device owner an explicit self ID. Keep names as display labels. In cloud ledgers, only authenticated, explicitly linked members get a user ID. Avoid matching people by name or UPI ID.
- Proposed account payment profile: one row per user, nullable UPI ID, sharing preference off by default. Owner-only writes. Resolve a recipient's current details through a scoped lookup that checks both participants belong to the same ledger and the recipient enabled sharing. Keep UPI IDs out of group membership lists, analytics, events and public profile search. A signed-out user's own optional ID stays in their local profile.
- Keep split previews and guest ledgers on-device. Cloud writes validate membership, amount bounds, share arithmetic and rounding, and save all rows atomically. Store account-scoped pending writes with stable request IDs. On reconnect retry once per operation, reconcile authoritative results, and surface conflicting edits. Use paginated feeds and private change notifications. Scope caches by account and clear private views at sign-out.
- On sign-in, offer an explicit import of selected local ledgers with a preview and self-member selection for older groups. Use a persistent import mapping and a server transaction per ledger so retries cannot double-count expenses. Retain the device copy until import succeeds. Include local-only activity exactly once in on-device summaries.
- Keep categories, medium and mood owner-only, even for shared entries. The budget equation is opening + dated income − personal purchases − own shares. Repayments change who owes whom. Compute recaps on demand and measure query time before introducing precomputed summaries.
- Ship copyable payment details first. Evaluate a UPI app handoff separately on supported devices with real person-to-person recipients. Returning from a payment app or copying an ID leaves the debt outstanding. A user may explicitly record a full or partial repayment. Reserve automatic confirmation for a supported provider integration with authenticated server-side transaction verification and duplicate protection.

## Delivery and acceptance

1. **Database.** Build an additive SQL Editor migration for ledger kind, atomic quick-split creation, private payment profiles and scoped recipient lookup. Test with two participants, an unrelated account, and sharing switched off. Preserve existing ledgers and recap totals.
2. **App data and sync.** Implement local guest saves, explicit self identity, cloud writes, retry-safe import, account isolation and targeted refresh. Exercise airplane mode, app restart, sign-in, retry after a lost response, and two-device sync. Measure first-page load, save feedback and time until the second device reflects a commit.
3. **Mockups and screens.** Walk through a signed-out lunch split, a personal purchase, a named-group edit, an opening-balance correction, and a partial repayment. A first-time user should be able to save the lunch split with only an amount, description and another person's name.
4. **Later delivery.** Test UPI handoff compatibility before release. Add optional scheduled recap delivery only after the in-app numbers and delivery preferences are verified. Keep authenticated payment verification a separate provider-dependent project.

The existing migration files cover the base ledger, personal expenses, sync, spending details, budgets, and monthly recap. The quick-split and payment-profile migration is also available in the workspace.

## Personal finances and net worth

Keep account tracking optional. Someone splitting lunch with a guest can still finish by entering only the expense and participants. A separate **Money** view shows monthly spending, balances by account, upcoming payments, and net worth as of a selected date. Label totals as covering the accounts entered, and show the last valuation date for manually valued assets. Keep account balances, credit limits, bills, loans, holdings and valuations private to the owner, including when an account funds a shared purchase.

| Activity | Spending and income | Accounts and obligations |
|---|---|---|
| Buy dinner on a card | Count the user's own share on the purchase date | Increase the card liability by the full amount charged. If the user paid for others, show the recoverable amount from the split ledger. |
| Receive a credit card statement | Show billed amount, due date and payments applied | A statement summarizes existing debt. Track billed outstanding separately from newer unbilled activity. |
| Pay the card from a bank account | Show a payment in cash flow, with zero additional spending | Reduce bank balance and card debt by the same amount. Support partial payments. |
| Take a loan and pay an EMI | Borrowed principal is financing. Count interest and fees as spending when paid under the initial cash-basis design. | Disbursement increases cash and debt. Each actual installment reduces cash by the full payment and debt by the principal component. Scheduled installments appear under upcoming dues until paid. |
| Invest from a bank account | Classify contributions and withdrawals as transfers. Record dividends separately as income. | Move value between bank and investment accounts. Dated valuations update net worth. Show market movement separately from contributions and spending. |
| Add an existing asset or liability | Opening amounts and valuation updates stay outside monthly income and spending | Support dated opening balances and manual valuations for assets such as property or gold and other outstanding debts. |

**Accounting model.** Keep existing expense and split records as the source for spending. Add owner-private accounts and dated transactions with per-account postings, linked to the original expense, income, or settlement when applicable. Enforce a unique source link and atomic writes so retrying a save cannot post it twice. Keep private account selection separate from payment medium (for example, UPI can draw on different bank accounts). Model card statements, loan schedules and dated investment or asset valuations separately from actual transactions. Derive balances as of the selected date. Use the existing split ledger once for receivables and payables. Keep monthly budget overrides independent of account opening balances.

**Delivery order.** After guest-split integration, start with manual cash, bank and card accounts, opening balances, account-linked expenses and transfers, and a statement/payment screen. Follow with loans and EMI allocations, then investments, other assets and dated net-worth reporting. Before exposing totals, check a partial card payment, an EMI with principal and interest, a shared card purchase followed by reimbursement, and an investment contribution followed by a valuation change. Start with manual entry. Bank feeds, price feeds and brokerage connections are future decisions.
