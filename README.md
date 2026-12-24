# Split Dog

Split Dog tracks INR expenses, splits and personal finances. Guests can save a split on their device. Signed-in users can sync expenses, invite participants, view monthly budgets, and track accounts, debt and investments.

## Run

Use Node.js 20.19.4 or later.

```sh
npm install
npm start
```

Open the Expo project on Android or iPhone using a compatible Expo client or development build. Use `npm run android` with an Android emulator and `npm run ios` with an iOS Simulator on macOS. Use `npm run web` for a browser preview.

## Home

Home opens on the current month. Use the arrows or swipe the total to change
months. Tap the total to open that month's analytics. Spending includes personal
expenses, your share of splits and applicable loan charges. Split balances
span all months.

**Today’s spending** shows the latest 30 personal purchases and split shares
dated today on your device, independent of the month selected above. Tap
**Show all** for the full list grouped by date, newest first. **Load more**
adds up to 30 spends at a time, continuing the same date if needed. Tap a
spend to review, edit or delete it. Repayments stay in split history.

- **Splits** lists named groups and people, most recent first. Tap a person
  for their net balance across direct bills and groups. Green means they owe
  you, red means you owe them. The totals at the top keep amounts due across
  different groups and direct bills separate.
- The top-right **History** button shows shared expenses and repayments.
  Inside a group it shows only that group's activity. Inside a person's page
  it shows bills and repayments they participated in. Search by description,
  person or amount, or filter by type, date, category or payment account.
  Open **Changes** in all-split or group history to review edits and use Undo.
  Personal spending remains available through **Analytics**.
- **Finances → Payment options** lets you add an account with an opening
  balance. If you pay a split, the full bill comes out of that account.
  Your spending total still counts just your share. Select an account when
  recording a repayment to track the money entering or leaving it.
- **Finances → Monthly budget** sets an optional target for each month. It
  doesn't change account balances. Recurring suggestions open an editable
  draft and only create a spend when you save it.
- The eye icon masks amounts on Home. **Settings → Customize Home** controls
  which sections appear, their order and the label on the **+** button.
  These preferences and the budget target are stored on this device,
  separately for each account and guest mode.
- The account icon opens sign-in or account and sync settings. Without a
  Supabase configuration the app runs in guest mode.

## Haptic feedback

**Settings → Haptic feedback** is on by default and applies to guest mode and
all accounts on this device. Hold **+** or switch between **Personal** and
**Split** to try it. Saves, repayments and undo give a success pulse.
Confirmed deletions use a single tap. A failed action gives error feedback.
For queued expenses, success means saved on this device. Background sync is silent.

Feedback depends on the device, browser and system settings. Expo uses the
Vibration API where available and tries a fallback on touch devices such as
iPhones. Some browsers may give a single tap or no feedback. All actions work
without vibration. Rebuild custom native clients to include `expo-haptics`.

## Receipt photos

Tap the camera in the top right of **Add spend** to take or choose one photo.
Review it, replace it or remove it before saving. Camera availability depends on
your device and browser. Open a saved expense and tap its photo to enlarge it.

- Personal photos are private. A split photo is visible to its uploader, the
  payer and everyone included in that bill. Access follows the current split.
  Category, payment details and mood stay private.
- Guest photos stay on this device until you import the spend. A signed-in
  save queues the compressed image with its spend for offline retry.
- Quick Add never copies a receipt. Deleting a spend or converting a personal
  purchase to a split permanently removes the original photo, even after undo.

The app re-encodes each photo as a JPEG on the device to strip original
metadata, including location. It caps the long edge at 1600 pixels, targets
250 KB and allows up to 450 KB to keep text legible. A separate preview is
at most 360 pixels and 30 KB. Lists load only attachment status. Opening a
spend loads its preview, and tapping loads the larger image. Each read checks
current access before reusing the in-memory cache.

The private Supabase Storage bucket `expense-photos` holds the two files.
Postgres tracks the spend, uploader, random object key, sizes and upload status.
Signed-in saves checkpoint the spend before uploading files. Pending files
stay in account-scoped device storage until sync finishes. Only the uploader
can write a pending image. Both files must exist before participants can read it.

### Photo deployment

Apply the migrations in order. For projects that have inline receipts, pause
before `receipt_cutover`. Copy each existing JPEG and a generated thumbnail
to its reserved folder using a server-side worker, verify both files against
their source bytes, then set `full_bytes`, `thumb_bytes` and `ready_at`.
The final migration checks both object sizes, clears verified inline copies
and requires the legacy image column to stay empty. Older builds need a refresh
to display or upload photos.
Projects without existing receipts can apply all migrations together.

Deploy the cleanup worker with `supabase functions deploy receipt-cleanup --no-verify-jwt`.
The worker authenticates each request using a single-use, two-minute database
ticket. It accepts no file paths from callers. Set the project reference in
`supabase/receipt_schedule.sql` and run it once in the SQL Editor. The job
expires unfinished uploads after 24 hours. Deleting a spend revokes access
immediately. Every five minutes, the job checks for files awaiting removal.
Failed deletions remain queued until both files are gone.

Rebuild native clients with the image picker and manipulator modules.

## Add a spend

Tap **+** in the bottom-right corner and enter an amount and a description.
Hold **+** for other actions, including creating a group. Swipe across recent
personal spends or use the desktop arrows to browse up to 30 distinct purchases.
Tap one to copy its description, amount, category, payment mode, payment
account and mood into an editable draft. Choosing a different spend replaces
those details, including any blank fields. Recurring suggestions also reuse
the previous purchase’s details. The draft keeps its selected date, which
defaults to **Today**.
Tap it to choose **Yesterday** or another date. **More** holds private details
and payment accounts when available.

In **Split**, tap **Choose people or group**. Swipe through recent groups or
people and use the **+** at the end of either row to add more. Choose one
or more people for a direct bill. Only **Create group** adds a named group.
Open a group you created to rename it. Select existing people to keep their
balances together. Matching names alone never merge people.

Tap the payer or split summary to change who paid, who shares the expense
and how to divide it. **More** lets you choose a payment mode and rate your
mood with an emoji on both personal and shared expenses. These details and
the account you paid from are private.
For **Percent** or **Exact**, enter a value for every selected person, including
zero if needed. **Done** becomes available when percentages total 100% or
exact shares match the bill.

After saving, use **Undo** to remove the new expense. Pending cloud saves
stay on this device for retry and skip the Undo shortcut. Tap the
sync status to retry.

Categories are optional by default. Expenses without one appear under **Others**.
Turn on **Settings → Require a
category** to require one when adding or editing personal and split expenses.
The preference is stored separately for each account and guest mode on this
device. Existing expenses are unchanged until edited.

## Try the ledger

1. Open **Splits** and tap **+** next to **Groups** and add Ananya, Ravi, and Meera.
2. Add a ₹1,200 expense paid by Ananya and split it equally.
3. Add a ₹600 expense paid by Ravi and split it equally.
4. Record ₹250 of Meera's suggested ₹600 repayment to Ananya. The remaining suggestion should be ₹350.
5. Reload the app and check that the group and remaining balance are still there.

Run `npm test` for the ledger tests.

Repayments record payments made outside the app. To share a synced split, its creator can generate a single-use invitation code for a named participant.

## Connect a Supabase project

1. Set `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` in the gitignored `.env` file. Use the Project URL and the `sb_publishable_` key from the Supabase Connect panel.
2. In that project's SQL Editor, apply the files in [supabase/migrations](supabase/migrations) once each, in filename order. For an existing installation, start with the first unapplied migration.
3. Restart Expo after editing `.env`. Once signed in, open the account icon and select **Connection status → Check connection**. A successful check displays **Connected to Split Dog**.

The connection check tests the base status function. Each feature requires its corresponding migration.

## Enable Google sign-in

1. In Google Auth Platform, configure the consent screen and create a **Web application**
   OAuth client. Add the callback shown by the Supabase Google provider as an
   authorized redirect URI. If the Google app is in Testing, add your test Google account.
2. In Supabase **Authentication → Sign In / Providers → Google**, enter the
   Google client ID and secret and enable Google.
3. In Supabase **Authentication → URL Configuration**, allow the Split Dog return URLs.
   For local web use `http://localhost:8081/`. For production web use the deployed
   origin with a trailing slash. For mobile builds use `com.splitdog.app://auth/callback`.
4. Open Split Dog on the web or in a mobile build and select **Sign in → Continue
   with Google**. Reload to check the session, then sign out and sign in again.

## Guest data and account ownership

Guests can record personal expenses, create groups and splits, and save invitation
links or codes on the current browser or device. Sign in, choose **Settings →
Review device data**, check the destination email, and import the items you want.
For older ledgers, select the participant who represents you. Each import is
reserved for that account and removed from guest storage after the server confirms
it. Guest payment options stay on the device and retain the balance impact
of imported purchases. You can link a synced account after import.
Retrying an interrupted import uses the same identifiers. Clearing browser
site data or uninstalling the app before import can erase the only copy.

Personal expenses are private to their owner. **Splits** shows the groups
linked to the signed-in account. Google supplies the
display name stored on each linked member. Supabase's user UUID identifies the
account across devices. To invite someone, choose their existing participant in
the synced group and copy its invitation link or code. The recipient selects
**Splits → Join** and accepts while signed in. Their existing shares and
repayments stay attached to that participant. A signed-out recipient can save
the invite and accept it from the guest review after signing in.

Apply `202612110001_account_membership_names.sql` after the earlier ledger
migrations. It updates existing linked names, keeps later name changes in sync,
and records completed claims so retries are safe.

## Money accounts

Apply the SQL files under `supabase/migrations` in filename order, once each.
Sign in, open **Finances → Accounts, cards & loans**, then use **Add account** to enter cash, bank, or card
balances as of the start of tracking. Enter card debt as a positive opening
amount. Record subsequent purchases with **Add personal purchase**. Selecting
**Untracked** still includes the purchase in monthly spending.

A card statement tracks a bill and its due date. Adding it does not increase
the card balance. Start with the unpaid amount if recording a bill partway
through its cycle. For subsequent bills, exclude amounts already tracked on
an earlier statement. Use **Record payment** on the statement for full or
partial payments. The transfer reduces both bank funds and card debt.

### Loans and EMIs

After applying the loans and EMIs migration, open **Money → Loans and EMIs**.
For an existing loan, enter its remaining principal and select **Already
accounted for**. For a new disbursement, select the bank that received it to
increase that balance once. Use **Schedule EMI** to enter the due date and the
principal and interest/fee components from the lender's schedule.

Use **Record EMI payment** after paying an installment. The bank or cash
balance falls by the full installment, outstanding debt falls by its principal
component, and the monthly recap includes the interest and fees on the payment
date. The **Paid** tab shows recorded installments.

### Card payment reminders

On Android or iOS, open **Money → Card statements → Payment reminders** on
an unpaid statement. Select any combination of the due day, one day before,
and three days before, then allow notifications. Reminders are scheduled on
that phone for 9 AM local time. Selecting today after 9 AM requests an
immediate reminder. Clear all selections to turn them off.

Use **Record payment** on the statement and pick the source account. A full
payment clears pending reminders when the phone syncs. A partial payment keeps
them. A phone that is offline may still show a reminder after a payment made
on another device. For a native standalone installation, rebuild the app to
include the Expo notifications module. Web shows the due date in Money.

## Future sign-in methods

Add email, Apple, and phone through the same Supabase Auth project when ready.
Test account linking before rollout so returning users can keep their existing
ledger access when adding a sign-in method.
