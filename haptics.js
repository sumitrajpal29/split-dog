import { createContext } from 'react';
import * as Haptics from 'expo-haptics';

const silent = () => {};
export const Feedback = createContext(silent);

const effects = {
  selection: () => Haptics.selectionAsync(),
  success: () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success),
  remove: () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium),
  error: () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error),
};

async function play(effect) {
  // Never delay a write or report a failed save if vibration is unavailable.
  try { await effects[effect](); } catch {}
}

export function feedbackFor(enabled) {
  return enabled ? play : silent;
}
