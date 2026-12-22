import React, { useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Chips, Field } from './ui';
import { categoryKey, categoryLabel, suggestions } from './categories';

const storageKey = userId => 'splitdog.categories.' + (userId || 'guest');

async function recentCategories(userId) {
  const data = JSON.parse(await AsyncStorage.getItem(storageKey(userId)) || '[]');
  return Array.isArray(data) ? data.filter(key => typeof key === 'string') : [];
}

export async function rememberCategory(userId, value) {
  const key = categoryKey(value);
  if (!key) return;
  try {
    const recent = await recentCategories(userId);
    await AsyncStorage.setItem(storageKey(userId), JSON.stringify([...new Set([key, ...recent])].slice(0, 100)));
  } catch { /* Suggestions are optional even when device storage is unavailable. */ }
}

export const RequireCategory = React.createContext(false);

export function CategoryField({ userId, value = '', onChange, onChoose }) {
  const required = React.useContext(RequireCategory);
  const [recent, setRecent] = useState([]);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    let active = true;
    setRecent([]);
    recentCategories(userId).then(keys => { if (active) setRecent(keys); }).catch(() => {});
    return () => { active = false; };
  }, [userId]);
  const choices = suggestions(editing ? value : '', recent);
  return <>
    <Field label={required ? 'Category (required)' : 'Category (optional)'} placeholder="Choose or type a category" maxLength={40}
      value={value.replace(/_/g, ' ')} selectTextOnFocus
      onChangeText={text => { onChange(text); setEditing(true); }} />
    {choices.length > 0 && <Chips choices={choices} selected={[categoryKey(value)]}
      onSelect={id => { onChange(categoryLabel(id)); onChoose(); }} />}
  </>;
}
