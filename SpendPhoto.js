import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Platform, Pressable, Text } from 'react-native';
import * as Picker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { readPhoto } from './photoStore';
import { maxPhotoLength, readCloudPhoto } from './spendPhotos';
import { supabase } from './supabaseClient';
import { Button, styles } from './ui';

const uri = jpeg => 'data:image/jpeg;base64,' + jpeg;

function release(url) {
  if (Platform.OS === 'web' && url?.startsWith('blob:')) URL.revokeObjectURL(url);
}

// Re-encode the pixels to strip original metadata and bound offline queue size.
async function compress(asset) {
  let context, image;
  try {
    context = ImageManipulator.manipulate(asset.uri, { maxWidth: 1600, maxHeight: 1600 });
    const longest = Math.max(asset.width, asset.height);
    if (longest > 1600) context.resize(asset.width > asset.height ? { width: 1600 } : { height: 1600 });
    image = await context.renderAsync();
    for (const quality of [0.8, 0.55, 0.35]) {
      const result = await image.saveAsync({ format: SaveFormat.JPEG, compress: quality, base64: true });
      release(result.uri);
      if (result.base64 && result.base64.length <= maxPhotoLength) return result.base64;
    }
    throw new Error('Image too large');
  } finally {
    image?.release();
    context?.release();
    release(asset.uri);
  }
}

export function PhotoPicker({ photo, onChange, shared, userId }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  async function pick(camera) {
    setError('');
    try {
      if (camera && Platform.OS !== 'web' && !(await Picker.requestCameraPermissionsAsync()).granted) {
        setError('Allow camera access in Settings or choose an existing photo.');
        return;
      }
      const options = { mediaTypes: ['images'], quality: 1 };
      const result = camera
        ? await Picker.launchCameraAsync({ ...options, cameraType: Picker.CameraType.back })
        : await Picker.launchImageLibraryAsync(options);
      if (result.canceled) return;
      setBusy(true);
      const jpeg = await compress(result.assets[0]);
      if (active.current) onChange(jpeg);
    } catch {
      setError('Couldn’t prepare this photo. Try a smaller JPEG or PNG.');
    } finally { setBusy(false); }
  }
  return <>
    <Text style={styles.body}>{shared
      ? userId ? 'Everyone included in this split can see the photo.' : 'Stored on this device. Importing the split will share the photo with participants.'
      : userId ? 'Only you can see this photo.' : 'This photo stays on this device until you import the spend.'}</Text>
    {!!photo && <Image accessibilityLabel="Receipt preview" resizeMode="contain"
      style={{ width: '100%', height: 210 }} source={{ uri: uri(photo) }} />}
    {busy && <ActivityIndicator />}
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    <Button secondary disabled={busy} icon="camera-outline" title="Take photo" onPress={() => pick(true)} />
    <Button secondary disabled={busy} icon="image-outline" title="Choose photo" onPress={() => pick(false)} />
    {!!photo && <Button secondary disabled={busy} title="Remove photo" onPress={() => { setError(''); onChange(null); }} />}
  </>;
}

export function SavedPhoto({ row, userId }) {
  const [photo, setPhoto] = useState(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [large, setLarge] = useState(false);
  const { id, photoId } = row.original;
  const groupId = row.group?.id;
  useEffect(() => {
    let active = true;
    setPhoto(null);
    setError(false);
    if (!userId && !photoId) return;
    const request = userId ? readCloudPhoto(supabase, userId, groupId, id) : readPhoto(photoId);
    request.then(value => { if (active) setPhoto(value); })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [id, photoId, groupId, userId, retry]);
  if (error) return <Button secondary title="Retry loading photo" onPress={() => setRetry(n => n + 1)} />;
  if (!photo) return null;
  return <Pressable accessibilityRole="button" accessibilityLabel={large ? 'Shrink photo' : 'Enlarge photo'}
    onPress={() => setLarge(!large)}>
    <Image source={{ uri: uri(photo) }} resizeMode="contain" style={{ width: '100%', height: large ? 560 : 180 }} />
    <Text style={styles.small}>{row.shared && userId ? 'Shared with split participants' : userId ? 'Private photo' : 'Photo on this device'}
      {large ? ' · Tap to shrink' : ' · Tap to enlarge'}</Text>
  </Pressable>;
}
