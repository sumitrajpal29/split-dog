import React from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
const ink = '#202719';
const muted = '#606956';
const paper = '#f7f8f1';
const accent = '#d4ef91';
const outline = '#dce2d2';
export const money = amount => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(amount / 100);
export const dateFor = timestamp => new Date(timestamp).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

export function Button({ title, onPress, secondary = false, disabled = false }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={({ pressed }) => [
    styles.button, secondary && styles.secondary, (pressed || disabled) && styles.pressed,
  ]}><Text style={styles.buttonText}>{title}</Text></Pressable>;
}

export function Chips({ choices, selected, onSelect }) {
  return <View style={styles.wrap}>{choices.map(({ id, label }) => (
    <Pressable key={id} accessibilityRole="button" accessibilityState={{ selected: selected.includes(id) }}
      onPress={() => onSelect(id)} style={[styles.chip, selected.includes(id) && styles.selected]}>
      <Text style={styles.label}>{label}</Text>
    </Pressable>
  ))}</View>;
}

export function Field({ label, value, onChangeText, numeric, placeholder, maxLength = 100, ...inputProps }) {
  return <View style={styles.field}>
    <Text style={styles.label}>{label}</Text>
    <TextInput accessibilityLabel={label} style={styles.input} value={value} onChangeText={onChangeText}
      placeholder={placeholder} placeholderTextColor={muted} inputMode={numeric ? 'decimal' : 'text'} maxLength={maxLength} {...inputProps} />
  </View>;
}

export function Dialog({ title, onClose, children }) {
  return <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
    <SafeAreaView style={styles.safe}>
      <KeyboardAvoidingView style={styles.safe} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
          <View style={styles.row}><Text style={styles.heading}>{title}</Text><Button title="Cancel" secondary onPress={onClose} /></View>
          {children}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  </Modal>;
}

export function moneyId() {
  // A request identifier, independent of account authorization.
  return globalThis.crypto?.randomUUID?.() ?? 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, char => {
    const n = Math.floor(Math.random() * 16);
    return (char === 'x' ? n : (n & 3) | 8).toString(16);
  });
}

export function today() {
  const date = new Date();
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

export const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: paper },
  content: { width: '100%', maxWidth: 640, alignSelf: 'center', padding: 22, gap: 16, paddingBottom: 40 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  flex: { flex: 1 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  brand: { color: ink, fontWeight: '900', fontSize: 24, letterSpacing: -1 },
  heading: { color: ink, fontSize: 30, fontWeight: '800', letterSpacing: -0.8, flexShrink: 1 },
  section: { color: ink, fontSize: 19, fontWeight: '800' },
  label: { color: ink, fontSize: 15, fontWeight: '700' },
  body: { color: ink, fontSize: 15, lineHeight: 22 },
  small: { color: muted, fontSize: 13, lineHeight: 20 },
  hero: { backgroundColor: '#e7eddb', padding: 20, borderRadius: 22, gap: 12, alignItems: 'flex-start' },
  card: { backgroundColor: '#fff', padding: 16, borderColor: outline, borderWidth: 1, borderRadius: 16, gap: 16 },
  button: { minHeight: 44, backgroundColor: accent, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 14, borderRadius: 12 },
  secondary: { backgroundColor: '#eef2e7' },
  pressed: { opacity: 0.7 },
  buttonText: { color: ink, fontSize: 14, fontWeight: '800' },
  chip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderWidth: 1, borderColor: outline, borderRadius: 12, backgroundColor: '#fff' },
  selected: { backgroundColor: accent, borderColor: '#a8c36b' },
  field: { gap: 6 },
  input: { borderWidth: 1, borderColor: outline, borderRadius: 12, minHeight: 48, paddingHorizontal: 12, backgroundColor: '#fff', fontSize: 16, color: ink },
  error: { fontSize: 14, color: '#9e2520' },
});
