import React, { useState, useMemo, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  Modal,
  Alert,
  ScrollView,
  ActivityIndicator,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { colors } from '../../theme/colors';
import { ScreenContainer } from '../../components/common/ScreenContainer';
import { Header } from '../../components/common/Header';
import { EmptyState } from '../../components/common/EmptyState';
import { PrimaryButton } from '../../components/buttons/PrimaryButton';
import { SecondaryButton } from '../../components/buttons/SecondaryButton';
import { useWallet } from '../../hooks/useWallet';
import { adminApi } from '../../services/api';
import { formatPaiseToINR, rupeesToPaise } from '../../utils/currency';
import { Expense } from '../../types';

type DateFilterType = 'all' | 'today' | 'yesterday' | 'week' | 'month';

const EXPENSE_CATEGORIES = [
  { key: 'General', icon: 'receipt-outline' as const, color: '#64748B', bg: '#F1F5F9' },
  { key: 'Office', icon: 'business-outline' as const, color: '#2563EB', bg: '#DBEAFE' },
  { key: 'Salary', icon: 'people-outline' as const, color: '#7C3AED', bg: '#EDE9FE' },
  { key: 'Utilities', icon: 'flash-outline' as const, color: '#D97706', bg: '#FEF3C7' },
  { key: 'Food/Tea', icon: 'cafe-outline' as const, color: '#EA580C', bg: '#FFEDD5' },
  { key: 'Travel', icon: 'car-outline' as const, color: '#0891B2', bg: '#CFFAFE' },
  { key: 'Marketing', icon: 'megaphone-outline' as const, color: '#DB2777', bg: '#FCE7F3' },
];

const getStartOfDay = (date: Date): number => {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

const getEndOfDay = (date: Date): number => {
  const d = new Date(date);
  d.setHours(23, 59, 59, 999);
  return d.getTime();
};

const formatTodayStr = (): string => {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

export const ExpenseScreen = () => {
  const { expenses: contextExpenses, refreshData } = useWallet();

  const [expenses, setExpenses] = useState<Expense[]>(contextExpenses || []);
  const [isLoading, setIsLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [dateFilter, setDateFilter] = useState<DateFilterType>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');

  // Add Expense Modal State
  const [modalVisible, setModalVisible] = useState(false);
  const [title, setTitle] = useState('');
  const [amountText, setAmountText] = useState('');
  const [category, setCategory] = useState('General');
  const [expenseDateStr, setExpenseDateStr] = useState(formatTodayStr());
  const [notes, setNotes] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadExpenses = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setIsLoading(true);
    try {
      const res = await adminApi.getExpenses();
      if (res.success && Array.isArray(res.expenses)) {
        setExpenses(res.expenses);
      }
    } catch (e) {
      console.warn('Could not load expenses:', e);
    } finally {
      setIsLoading(false);
      setRefreshing(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      loadExpenses();
    }, [loadExpenses])
  );

  const onRefresh = async () => {
    await Promise.all([loadExpenses(true), refreshData()]);
  };

  const now = new Date();
  const todayStart = getStartOfDay(now);
  const todayEnd = getEndOfDay(now);

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const yesterdayStart = getStartOfDay(yesterday);
  const yesterdayEnd = getEndOfDay(yesterday);

  const sevenDaysAgo = new Date(now);
  sevenDaysAgo.setDate(now.getDate() - 7);
  const sevenDaysStart = getStartOfDay(sevenDaysAgo);

  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime();

  const filteredExpenses = useMemo(() => {
    return expenses.filter((exp) => {
      if (categoryFilter !== 'all' && exp.category !== categoryFilter) {
        return false;
      }

      const expTime = new Date(exp.expenseDate || exp.createdAt).getTime();
      if (dateFilter === 'today') {
        if (expTime < todayStart || expTime > todayEnd) return false;
      } else if (dateFilter === 'yesterday') {
        if (expTime < yesterdayStart || expTime > yesterdayEnd) return false;
      } else if (dateFilter === 'week') {
        if (expTime < sevenDaysStart) return false;
      } else if (dateFilter === 'month') {
        if (expTime < startOfMonth) return false;
      }

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchTitle = exp.title.toLowerCase().includes(q);
        const matchCat = exp.category.toLowerCase().includes(q);
        const matchNotes = exp.notes?.toLowerCase().includes(q);
        const matchBy = exp.createdByName?.toLowerCase().includes(q);
        return Boolean(matchTitle || matchCat || matchNotes || matchBy);
      }

      return true;
    });
  }, [
    expenses,
    categoryFilter,
    dateFilter,
    searchQuery,
    todayStart,
    todayEnd,
    yesterdayStart,
    yesterdayEnd,
    sevenDaysStart,
    startOfMonth,
  ]);

  const filteredTotalPaise = useMemo(
    () => filteredExpenses.reduce((sum, e) => sum + (e.amountPaise || 0), 0),
    [filteredExpenses]
  );

  const allTotalPaise = useMemo(
    () => expenses.reduce((sum, e) => sum + (e.amountPaise || 0), 0),
    [expenses]
  );

  const resetModal = () => {
    setTitle('');
    setAmountText('');
    setCategory('General');
    setExpenseDateStr(formatTodayStr());
    setNotes('');
  };

  const handleAddExpense = async () => {
    if (!title.trim()) {
      Alert.alert('Title Required', 'Please enter an expense title or description.');
      return;
    }

    const numeric = parseFloat(amountText.replace(/,/g, '')) || 0;
    const amountPaise = rupeesToPaise(numeric);
    if (amountPaise <= 0) {
      Alert.alert('Invalid Amount', 'Please enter a valid expense amount in ₹.');
      return;
    }

    let isoDate: string | undefined;
    if (expenseDateStr.trim()) {
      const parsed = new Date(expenseDateStr.trim());
      if (isNaN(parsed.getTime())) {
        Alert.alert('Invalid Date', 'Please use YYYY-MM-DD format for date.');
        return;
      }
      isoDate = parsed.toISOString();
    }

    setIsSubmitting(true);
    try {
      const res = await adminApi.createExpense({
        title: title.trim(),
        category,
        amountPaise,
        notes: notes.trim() || undefined,
        expenseDate: isoDate,
      });

      if (res.success && res.expense) {
        setModalVisible(false);
        resetModal();
        await Promise.all([loadExpenses(true), refreshData()]);
        Alert.alert(
          'Expense Added ✅',
          `"${res.expense.title}" of ${formatPaiseToINR(res.expense.amountPaise)} has been recorded.`
        );
      } else {
        Alert.alert('Error', res.error || 'Could not add expense.');
      }
    } catch (e: any) {
      Alert.alert('Error', e?.message || 'Unexpected error adding expense.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDeleteExpense = (exp: Expense) => {
    Alert.alert(
      'Delete Expense?',
      `Remove "${exp.title}" (${formatPaiseToINR(exp.amountPaise)}) from expenses and dashboard summary?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            try {
              setDeletingId(exp.id);
              const res = await adminApi.deleteExpense(exp.id);
              if (res.success) {
                await Promise.all([loadExpenses(true), refreshData()]);
              } else {
                Alert.alert('Error', res.error || 'Failed to delete expense.');
              }
            } catch (e: any) {
              Alert.alert('Error', e?.message || 'Error deleting expense.');
            } finally {
              setDeletingId(null);
            }
          },
        },
      ]
    );
  };

  return (
    <ScreenContainer
      scrollable
      refreshing={refreshing}
      onRefresh={onRefresh}
      backgroundColor={colors.background}
    >
      <Header
        title="Expenses"
        subtitle="Track operational & daily expenses"
      />

      <View style={styles.content}>
        {/* Total Expenses Summary Banner */}
        <View style={styles.summaryBanner}>
          <View style={styles.summaryTopRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.summaryLabel}>
                {dateFilter === 'all' && categoryFilter === 'all'
                  ? 'Total Expenses'
                  : 'Filtered Expenses'}
              </Text>
              <Text style={styles.summaryValue}>
                {formatPaiseToINR(filteredTotalPaise)}
              </Text>
              <Text style={styles.summarySub}>
                {filteredExpenses.length} {filteredExpenses.length === 1 ? 'entry' : 'entries'}
                {dateFilter !== 'all' || categoryFilter !== 'all'
                  ? ` • Overall: ${formatPaiseToINR(allTotalPaise)}`
                  : ' • Deducted in Total Summary'}
              </Text>
            </View>
            <TouchableOpacity
              style={styles.addBtnPill}
              onPress={() => {
                resetModal();
                setModalVisible(true);
              }}
              activeOpacity={0.85}
            >
              <Ionicons name="add-circle" size={18} color={colors.white} />
              <Text style={styles.addBtnPillText}>Add Expense</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* Search Input */}
        <View style={styles.searchBar}>
          <Ionicons name="search-outline" size={18} color={colors.textMuted} />
          <TextInput
            style={styles.searchInput}
            placeholder="Search by expense title, category, or staff..."
            placeholderTextColor={colors.textLight}
            value={searchQuery}
            onChangeText={setSearchQuery}
          />
          {searchQuery ? (
            <TouchableOpacity onPress={() => setSearchQuery('')}>
              <Ionicons name="close-circle" size={18} color={colors.textMuted} />
            </TouchableOpacity>
          ) : null}
        </View>

        {/* Date Filters */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chipRow}
          style={{ marginBottom: 10 }}
        >
          {(
            [
              { key: 'all', label: 'All Dates' },
              { key: 'today', label: 'Today' },
              { key: 'yesterday', label: 'Yesterday' },
              { key: 'week', label: 'Last 7 Days' },
              { key: 'month', label: 'This Month' },
            ] as const
          ).map((item) => {
            const active = dateFilter === item.key;
            return (
              <TouchableOpacity
                key={item.key}
                style={[styles.filterChip, active && styles.filterChipActive]}
                onPress={() => setDateFilter(item.key)}
              >
                <Text style={[styles.filterChipText, active && styles.filterChipTextActive]}>
                  {item.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        {/* Category Filters */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chipRow}
          style={{ marginBottom: 14 }}
        >
          <TouchableOpacity
            style={[styles.catChip, categoryFilter === 'all' && styles.catChipActive]}
            onPress={() => setCategoryFilter('all')}
          >
            <Text style={[styles.catChipText, categoryFilter === 'all' && styles.catChipTextActive]}>
              All Categories
            </Text>
          </TouchableOpacity>
          {EXPENSE_CATEGORIES.map((c) => {
            const active = categoryFilter === c.key;
            return (
              <TouchableOpacity
                key={c.key}
                style={[styles.catChip, active && styles.catChipActive]}
                onPress={() => setCategoryFilter(c.key)}
              >
                <Ionicons
                  name={c.icon}
                  size={13}
                  color={active ? colors.white : c.color}
                />
                <Text style={[styles.catChipText, active && styles.catChipTextActive]}>
                  {c.key}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        {/* Expense List */}
        {isLoading && expenses.length === 0 ? (
          <View style={styles.loaderBox}>
            <ActivityIndicator size="large" color={colors.primary} />
            <Text style={styles.loaderText}>Loading expenses...</Text>
          </View>
        ) : filteredExpenses.length > 0 ? (
          filteredExpenses.map((exp) => {
            const catMeta =
              EXPENSE_CATEGORIES.find((c) => c.key === exp.category) || EXPENSE_CATEGORIES[0];
            const expDateObj = new Date(exp.expenseDate || exp.createdAt);
            const dateFormatted = expDateObj.toLocaleDateString('en-IN', {
              day: 'numeric',
              month: 'short',
              year: 'numeric',
            });

            return (
              <View key={exp.id} style={styles.expenseCard}>
                <View style={[styles.catIconCircle, { backgroundColor: catMeta.bg }]}>
                  <Ionicons name={catMeta.icon} size={20} color={catMeta.color} />
                </View>

                <View style={styles.expInfoCol}>
                  <Text style={styles.expTitle}>{exp.title}</Text>
                  <View style={styles.expMetaRow}>
                    <View style={[styles.expCatPill, { backgroundColor: catMeta.bg }]}>
                      <Text style={[styles.expCatPillText, { color: catMeta.color }]}>
                        {exp.category}
                      </Text>
                    </View>
                    <Text style={styles.expDateText}>
                      {dateFormatted} • By {exp.createdByName || 'Staff'}
                    </Text>
                  </View>
                  {exp.notes ? <Text style={styles.expNotes}>{exp.notes}</Text> : null}
                </View>

                <View style={styles.expRightCol}>
                  <Text style={styles.expAmount}>-{formatPaiseToINR(exp.amountPaise)}</Text>
                  <TouchableOpacity
                    style={styles.deleteBtn}
                    onPress={() => handleDeleteExpense(exp)}
                    disabled={deletingId === exp.id}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <Ionicons
                      name="trash-outline"
                      size={16}
                      color={deletingId === exp.id ? colors.textLight : colors.danger}
                    />
                  </TouchableOpacity>
                </View>
              </View>
            );
          })
        ) : (
          <EmptyState
            icon="receipt-outline"
            title="No Expenses Recorded"
            description="Tap 'Add Expense' above to record office, salary, utility, or operational expenses."
          />
        )}
      </View>

      {/* Add Expense Modal */}
      <Modal
        visible={modalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <TouchableOpacity
            style={StyleSheet.absoluteFill}
            activeOpacity={1}
            onPress={() => setModalVisible(false)}
          />
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Add New Expense</Text>
              <TouchableOpacity onPress={() => setModalVisible(false)}>
                <Ionicons name="close" size={24} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            <ScrollView showsVerticalScrollIndicator={false}>
              <Text style={styles.inputLabel}>Expense Title / Description *</Text>
              <TextInput
                style={styles.input}
                placeholder="e.g. Office Electricity Bill, Staff Chai..."
                placeholderTextColor={colors.textLight}
                value={title}
                onChangeText={setTitle}
              />

              <Text style={styles.inputLabel}>Amount (₹) *</Text>
              <TextInput
                style={styles.input}
                placeholder="e.g. 1500"
                placeholderTextColor={colors.textLight}
                keyboardType="decimal-pad"
                value={amountText}
                onChangeText={setAmountText}
              />

              <Text style={styles.inputLabel}>Category</Text>
              <View style={styles.modalCatGrid}>
                {EXPENSE_CATEGORIES.map((c) => {
                  const selected = category === c.key;
                  return (
                    <TouchableOpacity
                      key={c.key}
                      style={[
                        styles.modalCatChip,
                        selected && { backgroundColor: colors.primary, borderColor: colors.primary },
                      ]}
                      onPress={() => setCategory(c.key)}
                    >
                      <Ionicons
                        name={c.icon}
                        size={14}
                        color={selected ? colors.white : c.color}
                      />
                      <Text
                        style={[
                          styles.modalCatChipText,
                          selected && { color: colors.white },
                        ]}
                      >
                        {c.key}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              <Text style={styles.inputLabel}>Date (YYYY-MM-DD)</Text>
              <TextInput
                style={styles.input}
                placeholder="YYYY-MM-DD"
                placeholderTextColor={colors.textLight}
                value={expenseDateStr}
                onChangeText={setExpenseDateStr}
                maxLength={10}
              />

              <Text style={styles.inputLabel}>Notes (Optional)</Text>
              <TextInput
                style={[styles.input, { minHeight: 70, textAlignVertical: 'top' }]}
                placeholder="Any extra remark or bill reference..."
                placeholderTextColor={colors.textLight}
                value={notes}
                onChangeText={setNotes}
                multiline
              />

              <View style={styles.modalBtnRow}>
                <SecondaryButton
                  title="Cancel"
                  onPress={() => setModalVisible(false)}
                  style={{ flex: 1 }}
                />
                <PrimaryButton
                  title="Save Expense"
                  onPress={handleAddExpense}
                  loading={isSubmitting}
                  disabled={isSubmitting}
                  style={{ flex: 1 }}
                />
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>
    </ScreenContainer>
  );
};

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: 16,
    paddingBottom: 24,
  },
  summaryBanner: {
    backgroundColor: '#FFF7ED',
    borderRadius: 18,
    padding: 16,
    marginBottom: 14,
    borderWidth: 1.2,
    borderColor: '#FED7AA',
  },
  summaryTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  summaryLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#9A3412',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  summaryValue: {
    fontSize: 26,
    fontWeight: '800',
    color: '#C2410C',
    marginTop: 2,
  },
  summarySub: {
    fontSize: 11,
    color: '#9A3412',
    marginTop: 2,
  },
  addBtnPill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#EA580C',
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 12,
    gap: 6,
  },
  addBtnPillText: {
    color: colors.white,
    fontSize: 13,
    fontWeight: '700',
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.white,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    marginBottom: 10,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    color: colors.text,
  },
  chipRow: {
    gap: 8,
    paddingRight: 8,
  },
  filterChip: {
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 16,
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.cardBorder,
  },
  filterChipActive: {
    backgroundColor: '#1E293B',
    borderColor: '#1E293B',
  },
  filterChipText: {
    fontSize: 12,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  filterChipTextActive: {
    color: colors.white,
    fontWeight: '700',
  },
  catChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingVertical: 6,
    paddingHorizontal: 11,
    borderRadius: 14,
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.cardBorder,
  },
  catChipActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  catChipText: {
    fontSize: 11,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  catChipTextActive: {
    color: colors.white,
    fontWeight: '700',
  },
  loaderBox: {
    paddingVertical: 40,
    alignItems: 'center',
    gap: 10,
  },
  loaderText: {
    fontSize: 13,
    color: colors.textSecondary,
  },
  expenseCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.white,
    borderRadius: 16,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    gap: 12,
  },
  catIconCircle: {
    width: 42,
    height: 42,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  expInfoCol: {
    flex: 1,
  },
  expTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.text,
  },
  expMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 4,
  },
  expCatPill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  expCatPillText: {
    fontSize: 10,
    fontWeight: '700',
  },
  expDateText: {
    fontSize: 11,
    color: colors.textSecondary,
  },
  expNotes: {
    fontSize: 12,
    color: colors.textMuted,
    marginTop: 4,
  },
  expRightCol: {
    alignItems: 'flex-end',
    gap: 6,
  },
  expAmount: {
    fontSize: 15,
    fontWeight: '800',
    color: '#DC2626',
  },
  deleteBtn: {
    padding: 4,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    backgroundColor: colors.white,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 20,
    maxHeight: '85%',
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: colors.text,
  },
  inputLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.text,
    marginBottom: 6,
    marginTop: 10,
  },
  input: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: colors.text,
  },
  modalCatGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  modalCatChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    backgroundColor: '#F8FAFC',
  },
  modalCatChipText: {
    fontSize: 12,
    fontWeight: '600',
    color: colors.text,
  },
  modalBtnRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 20,
    marginBottom: 12,
  },
});

export default ExpenseScreen;
