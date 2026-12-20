import { UserError } from './errors.js';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

export const supportsReminders = true;
const channelId = 'card-due';
const prefix = 'split-dog-card:';
Notifications.setNotificationHandler({ handleNotification: async () => ({
  shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false,
}) });

async function pending() {
  const all = await Notifications.getAllScheduledNotificationsAsync();
  return all.filter(entry => entry.identifier.startsWith(prefix));
}

export async function selectedDays(userId, billId) {
  return (await pending()).filter(entry => entry.content.data.owner === userId && entry.content.data.bill === billId)
    .map(entry => Number(entry.content.data.days));
}

export async function saveDays(userId, bill, days) {
  const key = prefix + userId + ':' + bill.id + ':';
  const desired = new Map();
  for (const offset of days) {
    const [year, month, day] = bill.due_on.split('-').map(Number);
    const date = new Date(year, month - 1, day - offset, 9);
    if (date <= new Date()) {
      if (date.toDateString() !== new Date().toDateString()) throw new UserError('Choose a reminder day that is today or later.');
      date.setTime(Date.now() + 5000);
    }
    desired.set(key + offset, { date, offset });
  }
  if (desired.size) {
    if (Platform.OS === 'android') await Notifications.setNotificationChannelAsync(channelId, {
      name: 'Card payment reminders', importance: Notifications.AndroidImportance.DEFAULT,
    });
    let permission = await Notifications.getPermissionsAsync();
    if (!permission.granted) permission = await Notifications.requestPermissionsAsync();
    if (!permission.granted) throw new UserError('Allow Split Dog notifications in device settings to enable reminders.');
  }
  const existing = (await pending()).filter(entry => entry.identifier.startsWith(key));
  for (const [identifier, { date, offset }] of desired) {
    if (existing.some(entry => entry.identifier === identifier && entry.content.data.due === bill.due_on)) continue;
    await Notifications.scheduleNotificationAsync({
      identifier,
      content: { title: 'Card payment reminder', body: 'Check your statement in Split Dog. Due ' + bill.due_on + '.',
        data: { owner: userId, bill: bill.id, days: offset, due: bill.due_on } },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date, channelId },
    });
  }
  for (const entry of existing) {
    if (!desired.has(entry.identifier)) await Notifications.cancelScheduledNotificationAsync(entry.identifier);
  }
}

export async function reconcileReminders(client, userId) {
  const entries = await pending();
  const own = [];
  for (const entry of entries) {
    if (entry.content.data.owner === userId) own.push(entry);
    else await Notifications.cancelScheduledNotificationAsync(entry.identifier);
  }
  const ids = [...new Set(own.map(entry => entry.content.data.bill))];
  if (!ids.length) return;
  const { data, error } = await client.from('card_statement_balances').select('id,remaining_paise')
    .eq('owner_id', userId).in('id', ids);
  if (error) throw error;
  const unpaid = new Set(data.filter(bill => Number(bill.remaining_paise) > 0).map(bill => bill.id));
  for (const entry of own) {
    if (!unpaid.has(entry.content.data.bill)) await Notifications.cancelScheduledNotificationAsync(entry.identifier);
  }
}
