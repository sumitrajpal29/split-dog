import AsyncStorage from '@react-native-async-storage/async-storage';

const key = id => 'split-dog-photo:' + id;
export async function readPhoto(id) {
  const raw = await AsyncStorage.getItem(key(id));
  return raw?.startsWith('{') ? JSON.parse(raw) : raw;
}
export const writePhoto = (id, photo) => AsyncStorage.setItem(key(id), JSON.stringify(photo));
export const removePhoto = id => AsyncStorage.removeItem(key(id));
