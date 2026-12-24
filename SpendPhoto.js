import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import * as Picker from 'expo-image-picker';
import { preparePhoto } from './photoProcessing';
import { readPhoto } from './photoStore';
import { readCloudPhoto } from './spendPhotos';
import { supabase } from './supabaseClient';
import { Button, styles } from './ui';

const uri = jpeg => 'data:image/jpeg;base64,' + jpeg;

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
      const pair = await preparePhoto(result.assets[0]);
      if (active.current) onChange(pair);
    } catch {
      setError('Couldn’t prepare this photo. Try a smaller JPEG or PNG.');
    } finally { setBusy(false); }
  }
  return <>
    <Text style={styles.body}>{shared
      ? userId ? 'Everyone included in this split can see the photo.' : 'Stored on this device. Importing the split will share the photo with participants.'
      : userId ? 'Only you can see this photo.' : 'This photo stays on this device until you import the spend.'}</Text>
    {!!photo && <Image accessibilityLabel="Receipt preview" resizeMode="contain"
      style={{ width: '100%', height: 210 }} source={{ uri: uri(photo.thumb) }} />}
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
  const [width, setWidth] = useState(0);
  const [ratio, setRatio] = useState(1);
  const { id, photoId } = row.original;
  const groupId = row.group?.id;
  useEffect(() => {
    let active = true;
    setPhoto(null);
    setError(false);
    if (!userId && !photoId) return;
    const variant = large ? 'full' : 'thumb';
    const request = userId ? readCloudPhoto(supabase, userId, groupId, id, variant)
      : readPhoto(photoId).then(value => typeof value === 'string' ? value : value?.[variant]);
    request.then(value => { if (active) setPhoto(value); })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [id, photoId, groupId, userId, retry, large]);
  if (error) return <Button secondary title="Retry loading photo" onPress={() => setRetry(n => n + 1)} />;
  if (!photo) return large ? <ActivityIndicator accessibilityLabel="Loading receipt" /> : null;
  const expandedWidth = Math.min(1200, Math.max(600, width * 2));
  return <View onLayout={e => setWidth(e.nativeEvent.layout.width)} style={{ gap: 8 }}>
    <ScrollView horizontal scrollEnabled={large} contentContainerStyle={{ flexGrow: 1 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={large ? 'Shrink photo' : 'Enlarge photo'}
        style={large ? { width: expandedWidth } : styles.flex} onPress={() => setLarge(!large)}>
        <Image source={{ uri: uri(photo) }} resizeMode="contain"
          onLoad={({ nativeEvent: { source } }) => {
            if (source?.width && source.height) setRatio(source.width / source.height);
          }}
          style={{ width: '100%', height: large ? Math.min(2400, expandedWidth / ratio) : 180 }} />
      </Pressable>
    </ScrollView>
    <Text style={styles.small}>{row.shared && userId ? 'Shared with split participants' : userId ? 'Private photo' : 'Photo on this device'}
      {large ? ' · Scroll to inspect, tap to shrink' : ' · Tap to enlarge'}</Text>
  </View>;
}
