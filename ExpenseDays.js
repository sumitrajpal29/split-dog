import { hasPhoto } from './spendPhotos';
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { categoryLabel } from './categories';
import { spendingDays } from './spending';
import { Icon, money, styles } from './ui';

const tag = { backgroundColor: '#eef1f4', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8, maxWidth: '100%' };

export function ExpenseDays({ rows, onSpend }) {
  return <>
    {spendingDays(rows).map(([day, entries]) => <View key={day} style={styles.card}>
      <Text style={styles.label}>{day ? new Date(day + 'T00:00:00').toLocaleDateString('en-IN',
        { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : 'Unknown date'}</Text>
      {entries.map(row => <Pressable key={(row.group?.id ?? 'personal') + ':' + row.id}
        disabled={!row.original || row.repayment} accessibilityRole={row.original && !row.repayment ? "button" : undefined} onPress={() => onSpend(row)} style={[styles.listRow, styles.row]}>
        <View style={styles.flex}>
          <Text style={styles.label}>{row.description}</Text>
          {!!row.subtitle && <Text style={styles.small}>{row.subtitle}</Text>}
          {!row.repayment && <View style={[styles.wrap, { marginTop: 5 }]}>
            {row.shared && <Text style={[styles.small, tag, { backgroundColor: '#d9f3e8' }]}>{row.group.kind === 'one_off' ? 'Direct split' : row.group.name}</Text>}
            <Text style={[styles.small, tag]}>{categoryLabel(row.category)}</Text>
          </View>}
        </View>
        {hasPhoto(row) && <Icon name="image-outline" size={18} accessibilityLabel="Photo attached" />}
        <View style={{ alignItems: 'flex-end' }}>
          <Text style={styles.label}>{money(row.amount)}</Text>
          {row.shared && <Text style={styles.small}>{row.groupTotal ? 'Split total' : 'Your share'}</Text>}
        </View>
        {row.original && !row.repayment && <Icon name="chevron-right" size={18} />}
      </Pressable>)}
    </View>)}
  </>;
}
