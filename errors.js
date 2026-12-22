// Only use this class for messages written in the app. Provider responses, including
// OAuth callback text and database details, must never be displayed verbatim.
export class UserError extends Error {}

const fallback = {
  signIn: 'Google sign-in didn’t finish. Try signing in again.',
  signOut: 'Couldn’t confirm sign-out. Check your account before leaving this device.',
  accounts: 'Couldn’t load your accounts. Try again before choosing a payment account.',
  loans: 'Couldn’t load your loans. Try again in a moment.',
  loan: 'Couldn’t confirm the loan update. Check your loan balance before trying again.',
  reminders: 'Couldn’t update reminders. Check notification permissions and try again.',
  settings: 'Couldn’t save your preferences on this device. Check available storage and try again.',
  profile: 'Couldn’t save your payment profile. Check your UPI ID and try again.',
  finances: 'Couldn’t load your finances. Try again in a moment.',
  analytics: 'Couldn’t load spending for this period. Try again in a moment.',
  spending: 'Couldn’t load your expenses. Try again in a moment.',
  groups: 'Couldn’t load your groups. Try again before creating another group.',
  group: 'Couldn’t confirm group creation. Check your groups before trying again.',
  activity: 'Couldn’t load group activity. Refresh the group and try again.',
  history: 'Couldn’t load split history. Try again in a moment.',
  open: 'Couldn’t open this expense. Refresh the list and try again.',
  undo: 'Couldn’t confirm Undo. Check the latest split history before trying again.',
  convert: 'Couldn’t confirm the split. Check Personal and Split before trying again.',
  remove: 'Couldn’t confirm deletion. Refresh your expenses before trying again.',
  payment: 'Couldn’t confirm this payment. Check the group balance before recording it again.',
  paymentDetails: 'Couldn’t load payment details. Confirm the recipient’s UPI ID before paying.',
  invite: 'Couldn’t create an invitation. Refresh the group and check the member you selected.',
  join: 'Couldn’t join this group. Check the invitation or ask the group creator for a new link.',
  import: 'Couldn’t finish importing. Check your account and retry from this device.',
  sync: 'Sync is paused. Retry sync when you’re connected.',
  save: 'Couldn’t confirm your changes. Refresh and check before trying again.',
};

const reasons = [
  [/invalid or expired invitation|invite.*expired/i, 'This invitation is invalid or expired. Ask the group creator for a new link.'],
  [/your account already has a member/i, 'You’re already in this group. Open it from Split.'],
  [/member already linked/i, 'This invitation has already been used. Ask the group creator for a new one.'],
  [/only the creator can invite/i, 'Ask the group creator to invite a member who hasn’t joined yet.'],
  [/only the original owner/i, 'Only the person who converted this purchase can undo it.'],
  [/only the payer|account only for your own payment/i, 'You can link an account only when you make the payment.'],
  [/membership required/i, 'You no longer have access to this group. Ask the group creator for an invitation.'],
  [/purchase changed/i, 'This purchase changed or was removed. Reopen it in Personal before converting it.'],
  [/expense changed|expense unavailable or changed|most recent history entry/i, 'This expense changed or was deleted. Open the latest version before trying again.'],
  [/history unavailable|no saved expense|identify the original participants/i, 'This change can’t be restored safely. Check the latest group activity.'],
  [/balance has changed/i, 'The balance has changed. Check the amount still owed before recording a payment.'],
  [/statement amount/i, 'Check the unpaid statement balance and payment date.'],
  [/principal payment exceeds/i, 'The principal payment is higher than the remaining loan balance. Enter a smaller amount.'],
  [/installment already|payment id is already|transfer id already/i, 'This payment may already be recorded. Check your activity before paying again.'],
  [/between the start of the loan/i, 'Choose a payment date between the loan start date and today.'],
  [/cash or bank account/i, 'Select a cash or bank account for this payment.'],
  [/invalid expense shares/i, 'Check the split. Shares must add up to the bill and percentages must total 100%.'],
  [/already been imported|device and synced copies/i, 'There’s already a copy in your account. Review it before importing again.'],
  [/choose your membership|select the membership/i, 'Select your original name in this group and try again.'],
  [/unknown member/i, 'The group members changed. Reopen the group and select the participants again.'],
];

export function userMessage(issue, action = 'save') {
  if (issue instanceof UserError) return issue.message;
  const code = String(issue?.code ?? '');
  const status = Number(issue?.status);
  const message = typeof issue === 'string' ? issue : String(issue?.message ?? '');
  if (action === 'undo' && /expense changed|most recent history entry|40001/i.test(message + ' ' + code))
    return 'A newer change is available. Reopen Split changes and undo the latest change.';
  if (action === 'undo' && code === '21000')
    return 'More than one person has the same name. Check the original participants before restoring this split.';
  const reason = reasons.find(([pattern]) => pattern.test(message));
  if (reason) return reason[1];
  if (status === 401 || /^(PGRST30[123]|refresh_token_not_found|session_not_found|bad_jwt)$/.test(code)
      || /jwt expired|invalid refresh token|auth session missing|sign in first/i.test(message))
    return 'Your session has expired. Sign in again with the same account.';
  if (status === 403 || code === '42501' || /row.level security/i.test(message))
    return 'You don’t have access to do that. Check which account you’re signed in to.';
  if (status === 429 || /rate.limit|too many requests/i.test(message))
    return 'Too many attempts. Wait a minute before trying again.';
  if (issue?.name === 'QuotaExceededError' || /quota exceeded|disk is full|sqlite_full|no space left/i.test(message))
    return 'This device is out of storage. Free up space and try again.';
  if (code === '23505') return 'This item may already exist. Check your list before adding it again.';
  if (code === '23503' || code === 'PGRST116') return 'This item changed or was removed. Refresh the list and reopen it.';
  if (code === '40001' || code === '40P01') return 'Another update happened at the same time. Refresh and try again.';
  if (code === '22001') return 'That text is too long. Shorten it and try again.';
  if (code === '22003') return 'The amount is too large. Check the number of digits.';
  if (code === '23514' || code === '22P02' || code === '23502') return 'Check the required fields, amounts and dates, then try again.';
  if (code === 'PGRST202' || code === '42883' || /schema cache/i.test(message))
    return 'This feature is temporarily unavailable. Try again later.';
  const timeout = issue?.name === 'AbortError' || code === '57014' || /timeout|timed out|aborted/i.test(message);
  const offline = /failed to fetch|network request failed|networkerror|fetch failed|offline|internet connection|econnreset/i.test(message);
  if (timeout || offline || status >= 500) {
    const cause = timeout ? 'The request took too long.' : offline ? 'Check your internet connection.' : 'The service is temporarily unavailable.';
    if (action === 'sync') return cause;
    if (['save','loan','convert','undo','remove','payment','group','signOut','import'].includes(action))
      return cause + ' ' + fallback[action];
    return cause + ' Try again in a moment.';
  }
  return Object.prototype.hasOwnProperty.call(fallback, action) ? fallback[action] : fallback.save;
}
