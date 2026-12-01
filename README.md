# Split Dog

Split Dog tracks shared INR expenses and repayments. This first version stores groups and their activity on the device.

## Run

Use Node.js 20.19.4 or later.

```sh
npm install
npm start
```

Open the Expo project on Android or iPhone using a compatible Expo client or development build. Use `npm run android` with an Android emulator and `npm run ios` with an iOS Simulator on macOS. Use `npm run web` for a browser preview.

## Try the ledger

1. Create a group with Ananya, Ravi, and Meera.
2. Add a ₹1,200 expense paid by Ananya and split it equally.
3. Add a ₹600 expense paid by Ravi and split it equally.
4. Record ₹250 of Meera's suggested ₹600 repayment to Ananya. The remaining suggestion should be ₹350.
5. Reload the app and check that the group and remaining balance are still there.

Run `npm test` for the ledger tests.

The shared beta still needs account sign-in, invite links, and a synced backend. Repayments are records of payments made outside the app.

## Connect a Supabase project

1. Set `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` in the gitignored `.env` file. Use the Project URL and the `sb_publishable_` key from the Supabase Connect panel.
2. In that project's SQL Editor, create a new query, paste the contents of [the ledger migration](supabase/migrations/202612010001_create_ledger.sql), and run it once. It creates the ledger tables and the connection-check function in a single transaction.
3. Restart Expo after editing `.env`. On the home screen, select **Check connection**. A successful check displays **Database connected**.

The connection check reads a fixed status string from Supabase. The ledger still uses device storage. The migration enables row-level security and restricts all five tables until sign-in, group membership policies, and transactional ledger writes are added.

## Enable sign-in by email code

In Supabase Authentication, enable the Email provider and new user sign-ups. Update both the **Confirm signup** and **Magic Link** email templates to include a numeric code:

```html
<p>Your Split Dog code is <strong>{{ .Token }}</strong>.</p>
```

Restart the preview and select **Sign in → Send code**. Use a project team member’s email with Supabase’s default SMTP service. To test with outside addresses, configure custom SMTP in Supabase. Enter the code in Split Dog, then reload to verify the session persists. Signing in does not sync the local ledger.
