import MaterialIcon from '@expo/vector-icons/MaterialCommunityIcons';
import React from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
const ink = '#202824';
const muted = '#55635a';
const paper = '#fcfbf7';
const accent = '#d4ef91';
const outline = '#dce1d8';
const green = '#245543';
const wash = '#e9efe6';
export const colors = { ink, muted, paper, accent, outline, green, wash };
export const money = amount => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(amount / 100);
export const dateFor = timestamp => new Date(timestamp).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

export function Icon({ name, size = 22, color = green }) {
  return <MaterialIcon accessible={false} accessibilityElementsHidden importantForAccessibility="no"
    name={name} size={size} color={color} />;
}

export function IconButton({ icon, label, onPress, disabled = false, danger = false }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }}
    {...(Platform.OS === 'web' ? { title: label } : {})} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.iconButton, danger && styles.dangerButton,
      pressed && styles.pressed, disabled && styles.disabledIcon]}>
    <Icon name={icon} color={danger ? '#a12e2b' : green} />
  </Pressable>;
}

export function Button({ title, icon, onPress, secondary = false, disabled = false }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={({ pressed }) => [
    styles.button, icon && styles.withIcon, secondary && styles.secondary, (pressed || disabled) && styles.pressed,
  ]}>
    {icon && <Icon name={icon} size={20} color={secondary ? green : '#fff'} />}
    <Text style={[styles.buttonText, secondary && styles.secondaryText]}>{title}</Text>
  </Pressable>;
}

export function CloseButton({ onPress }) {
  return <IconButton icon="close" label="Close" onPress={onPress} />;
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
          <View style={styles.row}><Text style={styles.heading}>{title}</Text><CloseButton onPress={onClose} /></View>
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
  shellWidth: { width: '100%', maxWidth: 640, alignSelf: 'center' },
  appBar: { paddingHorizontal: 20, paddingVertical: 8, borderBottomWidth: 1, borderColor: outline, backgroundColor: paper },
  iconButton: { width: 46, height: 46, flexShrink: 0, backgroundColor: wash, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  dangerButton: { backgroundColor: '#fceae6' },
  disabledIcon: { opacity: 0.4 },
  withIcon: { flexDirection: 'row', gap: 8 },
  actions: { flexDirection: 'row', gap: 10, justifyContent: 'flex-end' },
  tabBar: { paddingVertical: 8, paddingHorizontal: 12, borderTopWidth: 1, borderColor: outline, backgroundColor: paper },
  tab: { flexDirection: 'row', gap: 7, flex: 1, minHeight: 48, borderRadius: 12, justifyContent: 'center', alignItems: 'center' },
  tabSelected: { backgroundColor: wash },
  tabLabel: { color: muted, fontWeight: '600', fontSize: 15 },
  tabLabelSelected: { color: green, fontWeight: '800' },
  menuBackdrop: { flex: 1, flexDirection: 'row', backgroundColor: '#0005' },
  menuDrawer: { width: '86%', maxWidth: 340, backgroundColor: paper },
  menuContent: { paddingHorizontal: 18, paddingVertical: 16, gap: 4 },
  summary: { backgroundColor: wash, borderRadius: 20, padding: 16, gap: 4 },
  summaryAmount: { color: ink, fontSize: 27, fontWeight: '700', letterSpacing: -0.8, fontVariant: ['tabular-nums'] },
  listRow: { minHeight: 48, paddingVertical: 10, borderBottomWidth: 1, borderColor: outline, justifyContent: 'center' },
  trailing: { alignItems: 'flex-end' },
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
  button: { minHeight: 44, backgroundColor: green, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 14, borderRadius: 12 },
  secondary: { backgroundColor: wash },
  secondaryText: { color: green },
  pressed: { opacity: 0.7 },
  buttonText: { flexShrink: 1, color: '#fff', fontSize: 14, fontWeight: '800' },
  chip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderWidth: 1, borderColor: outline, borderRadius: 12, backgroundColor: '#fff' },
  selected: { backgroundColor: accent, borderColor: '#a8c36b' },
  field: { gap: 6 },
  input: { borderWidth: 1, borderColor: outline, borderRadius: 12, minHeight: 48, paddingHorizontal: 12, backgroundColor: '#fff', fontSize: 16, color: ink },
  error: { fontSize: 14, color: '#9e2520' },
});
