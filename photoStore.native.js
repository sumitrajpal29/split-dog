import AsyncStorage from '@react-native-async-storage/async-storage';

const key = id => 'split-dog-photo:' + id;
export const readPhoto = id => AsyncStorage.getItem(key(id));
export const writePhoto = (id, jpeg) => AsyncStorage.setItem(key(id), jpeg);
export const removePhoto = id => AsyncStorage.removeItem(key(id));
